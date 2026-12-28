const { BACKUP_PATH, ORBIT_CLOUD_ORIGIN } = require("./orbitCloudAuth.cjs");
const MAX_BYTES = 12 * 1024 * 1024;
const STRONG_ETAG = /^"[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}"$/i;

function isOrbitBackup(config) {
  try {
    return new URL(config?.endpoint).pathname.replace(/\/$/, "") === BACKUP_PATH;
  } catch {
    return false;
  }
}

function readRevision(response) {
  const etag = response.headers.get("etag");
  if (!etag || !STRONG_ETAG.test(etag)) {
    throw new Error("OrbitSSH Cloud did not return a valid backup revision");
  }
  return etag;
}

async function readBackupBody(response) {
  if (Number(response.headers.get("content-length")) > MAX_BYTES) {
    await response.body?.cancel();
    throw new Error("OrbitSSH Cloud backup exceeds the size limit");
  }
  if (!response.body) throw new Error("OrbitSSH Cloud returned an empty backup");
  const parts = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.byteLength;
    if (size > MAX_BYTES) throw new Error("OrbitSSH Cloud backup exceeds the size limit");
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

function createOrbitBackupTransport(fetch) {
  async function request(config, method, options = {}) {
    const endpoint = new URL(config.endpoint);
    const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(endpoint.hostname);
    if (
      !isOrbitBackup(config) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
      || (endpoint.protocol !== "https:" && !(endpoint.protocol === "http:" && loopback))
      || config.authType !== "token" || !config.token
    ) {
      throw new Error("OrbitSSH Cloud requires a HTTPS backup URL and an access token");
    }
    endpoint.pathname = BACKUP_PATH;
    const response = await fetch(endpoint.href, {
      method,
      headers: { Authorization: `Bearer ${config.token}`, ...options.headers },
      body: options.body,
      redirect: "error",
      credentials: "omit",
      signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(25_000)]) : AbortSignal.timeout(25_000),
    });
    if (response.status === 412) {
      await response.body?.cancel();
      throw new Error("OrbitSSH Cloud conditional write rejected because the backup changed");
    }
    if (![200, 204, 304, 404].includes(response.status)) {
      await response.body?.cancel();
      throw new Error(`OrbitSSH Cloud returned HTTP ${response.status}`);
    }
    return response;
  }

  return {
    async history(token, revision) {
      if (typeof token !== "string" || !token ||
          (revision !== undefined && (typeof revision !== "string" || !STRONG_ETAG.test(`"${revision}"`)))) {
        throw new Error("Invalid backup request");
      }
      const path = "/api/sync/versions" + (revision ? "/" + revision : "");
      const response = await fetch(ORBIT_CLOUD_ORIGIN + path, {
        method: "GET", headers: { Authorization: `Bearer ${token}` },
        redirect: "error", credentials: "omit", cache: "no-store",
        signal: AbortSignal.timeout(25000),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        throw new Error("Backup version unavailable");
      }
      const data = await readBackupBody(response);
      if (revision) {
        if (!data?.meta || typeof data.meta !== "object") throw new Error("Invalid snapshot");
        return data;
      }
      if (!Array.isArray(data) || data.length > 11 ||
          data.some(row => !STRONG_ETAG.test(`"${row?.revision}"`) ||
            !Number.isSafeInteger(row.version) || !Number.isSafeInteger(row.size) ||
            typeof row.current !== "boolean" || (row.updatedBy != null && typeof row.updatedBy !== "string") ||
            (row.updatedAt != null && !Number.isSafeInteger(row.updatedAt)))) {
        throw new Error("Invalid backup history");
      }
      return data;
    },
    async initialize(config, signal) {
      const response = await request(config, "HEAD", { signal });
      const accountId = response.headers.get("x-orbit-backup-account");
      if (!accountId) throw new Error("The server has not enabled OrbitSSH Cloud backup");
      if (response.status === 200) readRevision(response);
      else if (response.status !== 404) throw new Error("Unexpected OrbitSSH Cloud response");
      return { resourceId: BACKUP_PATH, accountId };
    },
    async download(config, etag) {
      // The public proxy can return 200 + the entire vault even for a matching
      // If-None-Match. Compare a fresh, authenticated HEAD instead. Never use
      // the probe's revision for a subsequent GET: a writer can race the probe.
      if (typeof etag === "string" && STRONG_ETAG.test(etag)) {
        const probe = await request(config, "HEAD", {
          headers: { "Cache-Control": "no-cache" },
        });
        if (probe.status === 404 && probe.headers.get("x-orbit-backup-account")) {
          return { syncedFile: null };
        }
        if (probe.status === 200 && probe.headers.get("etag") === etag) {
          return { syncedFile: null, notModified: true };
        }
      }
      const response = await request(config, "GET");
      if (response.status === 404) return { syncedFile: null };
      if (response.status !== 200) throw new Error("Unexpected OrbitSSH Cloud download response");
      return { syncedFile: await readBackupBody(response), etag: readRevision(response) };
    },
    async upload(config, file, expected) {
      const body = JSON.stringify(file);
      if (!body || Buffer.byteLength(body) > MAX_BYTES) {
        throw new Error("OrbitSSH Cloud backup exceeds the size limit");
      }
      const platform = ({ darwin: "Mac", win32: "Windows", linux: "Linux" })[process.platform] || "Desktop";
      const id = file?.meta?.deviceId;
      const device = typeof id === "string" && /^[a-f0-9]{8}/i.test(id) ? platform + " " + id.slice(0, 8) : platform;
      const response = await request(config, "PUT", {
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Orbit-Device": device,
          ...(expected ? { "If-Match": expected } : { "If-None-Match": "*" }),
        },
        body,
      });
      if (response.status !== 204) throw new Error("Unexpected OrbitSSH Cloud upload response");
      return { resourceId: BACKUP_PATH, etag: readRevision(response) };
    },
    async remove(config, expected) {
      if (!expected) {
        const probe = await request(config, "HEAD");
        if (probe.status === 404 && probe.headers.get("x-orbit-backup-account")) return { ok: true };
        if (probe.status !== 200) throw new Error("Unexpected OrbitSSH Cloud response");
        expected = readRevision(probe);
      }
      const response = await request(config, "DELETE", { headers: { "If-Match": expected } });
      if (response.status !== 204) throw new Error("Unexpected OrbitSSH Cloud delete response");
      return { ok: true };
    },
  };
}

module.exports = { isOrbitBackup, createOrbitBackupTransport };
