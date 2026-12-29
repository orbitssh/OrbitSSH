const https = require("https");
const { createOrbitCloudAuth } = require("./orbitCloudAuth.cjs");
const { createOrbitBackupTransport, isOrbitBackup } = require("./orbitBackupTransport.cjs");
const { createOrbitTeams } = require("./orbitTeams.cjs");
const { createTeamTrustStore } = require("./orbitTeamTrust.cjs");
const { isCredentialProtectionAvailable } = require("./credentialBridge.cjs");
const {
  resolveOutboundHttpAgent,
} = require("./httpNetworkProxyAgent.cjs");

// webdav and the AWS SDK pull in ~140 modules (~110 ms) that are only needed
// once a WebDAV/S3 sync actually runs, so load them on first use instead of at
// startup (this bridge is registered before the main window loads).
let webdavModule = null;
const loadWebdav = () => (webdavModule ??= require("webdav"));
let s3Module = null;
const loadS3 = () => (s3Module ??= require("@aws-sdk/client-s3"));
let nodeHttpHandlerModule = null;
const loadNodeHttpHandler = () => (nodeHttpHandlerModule ??= require("@smithy/node-http-handler"));

const SYNC_FILE_NAME = "netcatty-vault.json";

/**
 * Some WebDAV servers overwrite shorter files without truncating (#2223).
 * Preserve compatibility by padding against the exact observed revision, and
 * use a single conditional PUT on the canonical object. Never retry a
 * mismatch: it can be another device's valid, newly committed snapshot.
 * A temporary MOVE is not equivalent: ordinary HTTP If-Match on MOVE applies
 * to the source, and target precondition support varies across DAV servers.
 */
const serializeSyncedFileBody = (syncedFile) =>
  Buffer.from(JSON.stringify(syncedFile), "utf8");

const padBodyToAtLeast = (bodyBuffer, minLength) => {
  if (minLength <= bodyBuffer.length) return bodyBuffer;
  return Buffer.concat([bodyBuffer, Buffer.alloc(minLength - bodyBuffer.length, 0x20)]);
};

const remoteMatchesUploadedBody = (remoteText, bodyBuffer) => {
  const bodyText = bodyBuffer.toString("utf8");
  return remoteText.startsWith(bodyText) && /^\s*$/.test(remoteText.slice(bodyText.length));
};

// Only a single strong HTTP validator can serve as the compare-and-swap key.
const isStrongWebdavEtag = (etag) =>
  typeof etag === "string" && /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(etag);

const webdavConflict = (message) => new Error(`conditional write conflict: ${message}`);
const webdavStatus = (error) => error?.status ?? error?.response?.status;

const readRemoteText = async (client, path) => {
  try {
    const remote = await client.getFileContents(path, { format: "text", details: true });
    return { text: String(remote.data ?? ""), etag: remote.headers.etag || undefined };
  } catch (error) {
    if (webdavStatus(error) === 404) return null;
    throw error;
  }
};

const webdavWritePrecondition = (remote, expected) => {
  if (remote && !isStrongWebdavEtag(remote.etag)) {
    throw new Error("This WebDAV server does not provide a strong ETag; safe synchronization cannot write or delete. Download is still available.");
  }
  if (expected === null) {
    if (remote) throw webdavConflict("a remote vault already exists");
    return { "If-None-Match": "*" };
  }
  if (!isStrongWebdavEtag(expected)) {
    throw new Error("WebDAV safe synchronization requires a previously downloaded strong ETag or confirmed absence.");
  }
  if (!remote || remote.etag !== expected) {
    throw webdavConflict("the remote vault changed since it was downloaded");
  }
  return { "If-Match": expected };
};

const putWebdavFileReplacing = async (client, path, bodyBuffer, expected) => {
  // This read obtains the exact byte length for non-truncating servers, NOT
  // a new expected revision: only the caller's merge snapshot authorizes a write.
  const current = await readRemoteText(client, path);
  const headers = webdavWritePrecondition(current, expected);
  const payload = padBodyToAtLeast(bodyBuffer, Buffer.byteLength(current?.text ?? "", "utf8"));
  try {
    const written = await client.putFileContents(path, payload, { overwrite: true, headers });
    if (written === false) throw webdavConflict("the remote vault changed before the write");
  } catch (error) {
    if ([404, 409, 412, 423].includes(webdavStatus(error))) {
      throw webdavConflict("the remote vault changed before the write");
    }
    throw error;
  }

  const remote = await readRemoteText(client, path);
  if (!remote || !remoteMatchesUploadedBody(remote.text, bodyBuffer)) {
    throw webdavConflict("the remote vault differs after the write; no overwrite was retried");
  }
  if (!isStrongWebdavEtag(remote.etag)) {
    throw new Error("WebDAV write returned no strong ETag; safe synchronization cannot confirm the new revision.");
  }
  return remote.etag;
};

/**
 * Recover from trailing garbage left by non-truncating WebDAV PUT overwrites.
 * Node/V8 reports: "Unexpected non-whitespace character after JSON at position N".
 */
const parseSyncedFileJson = (raw) => {
  const text = String(raw ?? "");
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const match = /Unexpected non-whitespace character after JSON at position (\d+)/i.exec(
      message
    );
    if (match) {
      const pos = Number(match[1]);
      if (Number.isFinite(pos) && pos > 0 && pos <= text.length) {
        return JSON.parse(text.slice(0, pos));
      }
    }
    throw error;
  }
};

let electronModuleRef = null;
let beforeOrbitBackupRef = null;

const isHttpsEndpoint = (endpoint) => {
  try {
    return new URL(endpoint).protocol === "https:";
  } catch {
    return true;
  }
};

const resolveCloudSyncTransportAgent = async (targetUrl, allowInsecure = false) => {
  const session = electronModuleRef?.session?.defaultSession || null;
  const agent = await resolveOutboundHttpAgent(targetUrl, {
    session,
    rejectUnauthorized: allowInsecure ? false : undefined,
  });
  if (agent) return agent;
  if (allowInsecure && isHttpsEndpoint(targetUrl)) {
    return new https.Agent({ rejectUnauthorized: false });
  }
  return undefined;
};

const assignTransportAgent = (extraOpts, endpoint, agent) => {
  if (!agent) return;
  if (isHttpsEndpoint(endpoint)) {
    extraOpts.httpsAgent = agent;
  } else {
    extraOpts.httpAgent = agent;
  }
};

const normalizeEndpoint = (endpoint) => {
  const trimmed = String(endpoint || "").trim();
  if (!trimmed) return trimmed;
  if (!/^https?:\/\//i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
};

const ensureLeadingSlash = (value) => (value.startsWith("/") ? value : `/${value}`);

const toBodyString = async (body) => {
  if (!body) return "";
  if (typeof body === "string") return body;
  if (Buffer.isBuffer(body)) return body.toString("utf8");
  if (body instanceof Uint8Array) return Buffer.from(body).toString("utf8");
  if (typeof body.transformToString === "function") {
    return await body.transformToString();
  }
  if (typeof body.on === "function") {
    return await new Promise((resolve, reject) => {
      let data = "";
      body.on("data", (chunk) => {
        data += chunk.toString();
      });
      body.on("end", () => resolve(data));
      body.on("error", reject);
    });
  }
  throw new Error("Unsupported S3 response body");
};

const buildError = (message, details) => {
  const err = new Error(message);
  err.cause = details;
  return err;
};

// Per RFC 7617, Basic Auth credentials must be UTF-8 encoded before base64.
// The upstream `webdav` package routes through `base-64`, which encodes as
// Latin1 — silently corrupting non-ASCII characters (e.g. `ö`, `ä`) and
// causing 401s against servers that follow the spec, like Hetzner Storage
// Box (#891). We build the header ourselves to avoid that path.
const buildBasicAuthHeader = (username, password) =>
  "Basic " +
  Buffer.from(`${username || ""}:${password || ""}`, "utf8").toString("base64");

const buildWebdavClient = async (config) => {
  if (!config) throw new Error("Missing WebDAV config");
  const { createClient, AuthType } = loadWebdav();
  const endpoint = normalizeEndpoint(config.endpoint);
  const extraOpts = {};
  const agent = await resolveCloudSyncTransportAgent(endpoint, Boolean(config.allowInsecure));
  assignTransportAgent(extraOpts, endpoint, agent);
  if (config.authType === "token") {
    return createClient(endpoint, {
      authType: AuthType.Token,
      token: {
        access_token: config.token || "",
        token_type: "Bearer",
      },
      ...extraOpts,
    });
  }
  if (config.authType === "digest") {
    return createClient(endpoint, {
      authType: AuthType.Digest,
      username: config.username || "",
      password: config.password || "",
      ...extraOpts,
    });
  }
  return createClient(endpoint, {
    authType: AuthType.None,
    headers: {
      Authorization: buildBasicAuthHeader(config.username, config.password),
    },
    ...extraOpts,
  });
};

const getWebdavPath = () => ensureLeadingSlash(SYNC_FILE_NAME);

const S3_CONNECT_TIMEOUT_MS = 15_000;
const S3_IDLE_TIMEOUT_MS = 120_000;

const buildS3Client = async (config) => {
  const clientOptions = {
    region: config.region,
    endpoint: normalizeEndpoint(config.endpoint),
    forcePathStyle: config.forcePathStyle ?? true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      sessionToken: config.sessionToken,
    },
  };

  const endpoint = clientOptions.endpoint || "https://s3.amazonaws.com";
  const agent = await resolveCloudSyncTransportAgent(endpoint, Boolean(config.allowInsecure));
  const handlerOpts = {
    connectionTimeout: S3_CONNECT_TIMEOUT_MS,
    socketTimeout: S3_IDLE_TIMEOUT_MS,
  };
  assignTransportAgent(handlerOpts, endpoint, agent);

  const { NodeHttpHandler } = loadNodeHttpHandler();
  class S3SyncHttpHandler extends NodeHttpHandler {
    async handle(request, options) {
      const result = await super.handle(request, options);
      // Smithy may clear the deferred socket timer as soon as headers arrive.
      // Keep an idle timeout on the body, including SDK-consumed error bodies.
      const body = result.response.body;
      body.setTimeout(S3_IDLE_TIMEOUT_MS, () => {
        body.destroy(new Error("S3 response timed out waiting for more data"));
      });
      return result;
    }
  }
  clientOptions.requestHandler = new S3SyncHttpHandler(handlerOpts);

  const { S3Client } = loadS3();
  return new S3Client(clientOptions);
};

const getS3ObjectKey = (config) => {
  const prefix = String(config.prefix || "").trim().replace(/^\/+|\/+$/g, "");
  if (!prefix) return SYNC_FILE_NAME;
  return `${prefix}/${SYNC_FILE_NAME}`;
};

const isS3NotFound = (error) => error?.$metadata?.httpStatusCode === 404;
const isS3AccessDenied = (error) => error?.$metadata?.httpStatusCode === 403;

const wrapWebdavError = (operation, error, config) => {
  const message = error instanceof Error ? error.message : String(error);
  const details = {
    operation,
    endpoint: normalizeEndpoint(config?.endpoint),
    authType: config?.authType,
    status: error?.status || error?.response?.status,
    statusText: error?.statusText || error?.response?.statusText,
    url: error?.url || error?.response?.url,
    method: error?.method,
    code: error?.code,
  };
  return buildError(`WebDAV ${operation} failed: ${message}`, details);
};

const wrapS3Error = (operation, error, config) => {
  const message = error instanceof Error ? error.message : String(error);
  const details = {
    operation,
    endpoint: normalizeEndpoint(config?.endpoint),
    region: config?.region,
    bucket: config?.bucket,
    forcePathStyle: config?.forcePathStyle ?? true,
    allowInsecure: Boolean(config?.allowInsecure),
    code: error?.code || error?.name,
    status: error?.$metadata?.httpStatusCode,
  };
  return buildError(`S3 ${operation} failed: ${message}`, details);
};

const fetchCloud = (url, options) => {
  return electronModuleRef?.net?.fetch
    ? electronModuleRef.net.fetch(url, options)
    : fetch(url, options);
};

const orbitBackupTransport = createOrbitBackupTransport(fetchCloud);
const orbitCloudAuth = createOrbitCloudAuth(fetchCloud);

const runBeforeOrbitBackup = async () => {
  if (typeof beforeOrbitBackupRef === "function") {
    await beforeOrbitBackupRef();
  }
};

const handleWebdavInitialize = async (config, signal) => {
  if (isOrbitBackup(config)) {
    await runBeforeOrbitBackup();
    signal?.throwIfAborted();
    return orbitBackupTransport.initialize(config, signal);
  }
  try {
    const client = await buildWebdavClient(config);
    const path = getWebdavPath();
    await client.exists(path);
    return { resourceId: path };
  } catch (error) {
    throw wrapWebdavError("initialize", error, config);
  }
};

const handleWebdavUpload = async (config, syncedFile, expected) => {
  if (isOrbitBackup(config)) {
    await runBeforeOrbitBackup();
    return orbitBackupTransport.upload(config, syncedFile, expected);
  }
  try {
    const client = await buildWebdavClient(config);
    const path = getWebdavPath();
    const body = serializeSyncedFileBody(syncedFile);
    const etag = await putWebdavFileReplacing(client, path, body, expected);
    return { resourceId: path, etag };
  } catch (error) {
    throw wrapWebdavError("upload", error, config);
  }
};

const handleWebdavDownload = async (config, etag) => {
  if (isOrbitBackup(config)) {
    await runBeforeOrbitBackup();
    return orbitBackupTransport.download(config, etag);
  }
  try {
    const client = await buildWebdavClient(config);
    const path = getWebdavPath();
    const result = await client.getFileContents(path, {
      format: "text",
      details: true,
      ...(etag ? { headers: { "If-None-Match": etag } } : {}),
    });
    if (etag && result.status === 304) return { syncedFile: null, notModified: true };
    return {
      syncedFile: parseSyncedFileJson(result.data),
      etag: result.headers.etag || undefined,
    };
  } catch (error) {
    if (error?.status === 404) return { syncedFile: null };
    throw wrapWebdavError("download", error, config);
  }
};

const handleWebdavDelete = async (config, expected) => {
  if (isOrbitBackup(config)) {
    await runBeforeOrbitBackup();
    return orbitBackupTransport.remove(config, expected);
  }
  try {
    const client = await buildWebdavClient(config);
    const path = getWebdavPath();
    const current = await readRemoteText(client, path);
    if (!current) {
      if (expected == null) return { ok: true };
      throw webdavConflict("the remote vault disappeared before deletion");
    }
    const headers = webdavWritePrecondition(current, expected);
    try {
      await client.deleteFile(path, { headers });
    } catch (error) {
      if ([404, 409, 412, 423].includes(webdavStatus(error))) {
        throw webdavConflict("the remote vault changed before deletion");
      }
      throw error;
    }
    return { ok: true };
  } catch (error) {
    throw wrapWebdavError("delete", error, config);
  }
};

const handleS3Initialize = async (config) => {
  const { HeadObjectCommand } = loadS3();
  if (!config) throw new Error("Missing S3 config");
  const client = await buildS3Client(config);
  const key = getS3ObjectKey(config);
  try {
    await client.send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }));
  } catch (error) {
    if (isS3NotFound(error)) {
      // Missing file is OK.
    } else if (isS3AccessDenied(error)) {
      throw buildError("S3 access denied", {
        operation: "initialize",
        endpoint: normalizeEndpoint(config.endpoint),
        region: config.region,
        bucket: config.bucket,
        forcePathStyle: config.forcePathStyle ?? true,
        allowInsecure: Boolean(config.allowInsecure),
        status: error?.$metadata?.httpStatusCode,
      });
    } else {
      throw wrapS3Error("initialize", error, config);
    }
  } finally {
    client.destroy?.();
  }
  return { resourceId: key };
};

const handleS3Upload = async (config, syncedFile) => {
  const { PutObjectCommand } = loadS3();
  if (!config) throw new Error("Missing S3 config");
  const client = await buildS3Client(config);
  const key = getS3ObjectKey(config);
  try {
    await client.send(
      new PutObjectCommand({
        Bucket: config.bucket,
        Key: key,
        Body: JSON.stringify(syncedFile),
        ContentType: "application/json",
      })
    );
  } catch (error) {
    throw wrapS3Error("upload", error, config);
  } finally {
    client.destroy?.();
  }
  return { resourceId: key };
};

const handleS3Download = async (config) => {
  const { GetObjectCommand } = loadS3();
  if (!config) throw new Error("Missing S3 config");
  const client = await buildS3Client(config);
  const key = getS3ObjectKey(config);
  try {
    const response = await client.send(
      new GetObjectCommand({ Bucket: config.bucket, Key: key })
    );
    const text = await toBodyString(response.Body);
    if (!text) return { syncedFile: null };
    return { syncedFile: JSON.parse(text) };
  } catch (error) {
    if (isS3NotFound(error)) return { syncedFile: null };
    throw wrapS3Error("download", error, config);
  } finally {
    client.destroy?.();
  }
};

const handleS3Delete = async (config) => {
  const { DeleteObjectCommand } = loadS3();
  if (!config) throw new Error("Missing S3 config");
  const client = await buildS3Client(config);
  const key = getS3ObjectKey(config);
  try {
    await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
  } catch (error) {
    if (isS3NotFound(error)) return { ok: true };
    throw wrapS3Error("delete", error, config);
  } finally {
    client.destroy?.();
  }
  return { ok: true };
};

const registerHandlers = (ipcMain, electronModule, teamOptions = {}) => {
  electronModuleRef = electronModule || null;
  beforeOrbitBackupRef = typeof teamOptions.beforeOrbitBackup === "function"
    ? teamOptions.beforeOrbitBackup
    : null;
  const teams = createOrbitTeams({
    fetch: fetchCloud,
    trust: createTeamTrustStore({
      directory: () => electronModuleRef.app.getPath("userData"),
      safeStorage: electronModuleRef?.safeStorage,
    }),
    openHost: teamOptions.openHost,
    openExternal: url => electronModuleRef.shell.openExternal(url),
  });
  const orbitAI = require("./orbitCloudAI.cjs").registerOrbitAI(ipcMain, fetchCloud, teamOptions);
  require("./orbitLiveSync.cjs").registerLiveSync(ipcMain, teamOptions, url =>
    require("./httpNetworkProxyAgent.cjs").resolveOutboundHttpAgent(url, {
      session: electronModuleRef?.session?.defaultSession,
    }));
  const trustedLogin = ({ sender, senderFrame }) => Boolean(sender && !sender.isDestroyed() &&
    senderFrame && sender.mainFrame === senderFrame && teamOptions.isTrustedWindow?.(sender, senderFrame.url) &&
    !teamOptions.isLocked?.() && !teamOptions.isLoginBlocked?.());
  const humanLogin = require("./orbitCloudHumanLogin.cjs").createHumanLoginController({
    auth: orbitCloudAuth, allowed: trustedLogin, openExternal: (url) => electronModuleRef.shell.openExternal(url),
  });
  const teamSenders = new WeakSet();
  teamOptions.subscribeLock?.((state) => {
    if (state.locked) { teams.lockAll(); humanLogin.clear(); }
  });
  ipcMain.handle("netcatty:cloudSync:orbit:team", (event, { token, command } = {}) => {
    const { sender, senderFrame } = event;
    if (!senderFrame || senderFrame !== sender?.mainFrame || !teamOptions.isTrustedWindow?.(sender, senderFrame.url)) {
      throw new Error("TEAM_PERMISSION_DENIED");
    }
    if (teamOptions.isLocked?.() && command?.kind !== "lock") {
      throw new Error("TEAM_LOCKED");
    }
    if (!teamSenders.has(sender)) {
      teamSenders.add(sender);
      const id = sender.id;
      sender.once("destroyed", () => teams.lock(id));
      sender.on("did-navigate", () => teams.lock(id));
    }
    return teams.run(sender.id, token, command);
  });
  ipcMain.handle("netcatty:cloudSync:orbit:history", async ({ sender, senderFrame }, token, revision) => {
    const allowed = () => senderFrame && !sender.isDestroyed() && senderFrame === sender.mainFrame &&
      teamOptions.isTrustedWindow?.(sender, senderFrame.url) && !teamOptions.isLocked?.();
    if (!allowed()) throw new Error("Backup access denied");
    const result = await orbitBackupTransport.history(token, revision);
    if (!allowed()) throw new Error("Backup access denied");
    return result;
  });
  const requireOrbitKeychain = () => {
    if (!isCredentialProtectionAvailable(electronModuleRef?.safeStorage, true)) {
      throw new Error("ORBIT_STORAGE_UNAVAILABLE");
    }
  };
  ipcMain.handle("netcatty:cloudSync:orbit:login", (event, input) => {
    requireOrbitKeychain();
    return humanLogin.login(event, input);
  });
  ipcMain.on?.("netcatty:cloudSync:orbit:loginLease", (event, action, token) => {
    event.returnValue = humanLogin.lease(event, action, token);
  });
  ipcMain.handle("netcatty:cloudSync:orbit:captcha", (event, action, id) => {
    requireOrbitKeychain();
    return humanLogin.action(event, action, id);
  });
  ipcMain.handle("netcatty:cloudSync:orbit:verify", (event, input) => {
    requireOrbitKeychain();
    return humanLogin.verify(event, input);
  });
  ipcMain.handle("netcatty:cloudSync:orbit:devices", ({ sender, senderFrame }, token) => {
    if (!senderFrame || senderFrame !== sender?.mainFrame || !teamOptions.isTrustedWindow?.(sender, senderFrame.url)
      || teamOptions.isLocked?.()) throw new Error("SESSION_EXPIRED");
    return orbitCloudAuth.devices(token);
  });
  ipcMain.handle("netcatty:cloudSync:orbit:account", (_event, token) => orbitCloudAuth.account(token));
  ipcMain.handle("netcatty:cloudSync:orbit:logout", (event, token) => {
    if (!humanLogin.mayLogout(event, token)) throw new Error("SESSION_EXPIRED");
    // Persisted accounts may be open in more than one trusted window.
    // Invalidate only the exact revoked credential in those windows.
    teams.revokeToken(token);
    orbitAI.reset(token);
    return orbitCloudAuth.logout(token);
  });

  ipcMain.handle("netcatty:cloudSync:webdav:initialize", async (event, payload) => {
    const signal = payload?.requireLoginLease === true ? humanLogin.signalFor(event, payload?.config?.token) : undefined;
    return handleWebdavInitialize(payload?.config, signal);
  });
  ipcMain.handle("netcatty:cloudSync:webdav:upload", async (_event, payload) => {
    return handleWebdavUpload(payload?.config, payload?.syncedFile, payload?.expected);
  });
  ipcMain.handle("netcatty:cloudSync:webdav:download", async (_event, payload) => {
    return handleWebdavDownload(payload?.config, payload?.etag);
  });
  ipcMain.handle("netcatty:cloudSync:webdav:delete", async (_event, payload) => {
    return handleWebdavDelete(payload?.config, payload?.expected);
  });

  ipcMain.handle("netcatty:cloudSync:s3:initialize", async (_event, payload) => {
    return handleS3Initialize(payload?.config);
  });
  ipcMain.handle("netcatty:cloudSync:s3:upload", async (_event, payload) => {
    return handleS3Upload(payload?.config, payload?.syncedFile);
  });
  ipcMain.handle("netcatty:cloudSync:s3:download", async (_event, payload) => {
    return handleS3Download(payload?.config);
  });
  ipcMain.handle("netcatty:cloudSync:s3:delete", async (_event, payload) => {
    return handleS3Delete(payload?.config);
  });
};

module.exports = {
  registerHandlers,
  // Exposed for tests
  handleWebdavInitialize,
  handleWebdavUpload,
  handleWebdavDownload,
  handleWebdavDelete,
  parseSyncedFileJson,
  putWebdavFileReplacing,
  buildBasicAuthHeader,
  buildS3Client,
};
