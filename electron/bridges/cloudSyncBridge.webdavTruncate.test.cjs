const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { URL } = require("node:url");

const {
  handleWebdavUpload,
  handleWebdavDownload,
  handleWebdavDelete,
  parseSyncedFileJson,
} = require("./cloudSyncBridge.cjs");

// Deliberately retains old trailing bytes on shorter PUT, but implements
// standard strong HTTP preconditions. Hooks model independent device commits
// at either side of the successful write.
async function startBuggyTruncateWebdavServer({ weak = false, missingEtag = false } = {}) {
  const files = new Map();
  const state = { files, requests: [], beforeWrite: null, afterWrite: null, failGet: false };
  const target = "/netcatty-vault.json";
  const etagFor = (body) => missingEtag ? undefined :
    (weak ? "W/" : "") + '"' + require("node:crypto").createHash("sha256").update(body).digest("hex") + '"';
  const server = http.createServer(async (req, res) => {
    const path = new URL(req.url, "http://127.0.0.1").pathname;
    state.requests.push({ method: req.method, path, ifMatch: req.headers["if-match"], ifNoneMatch: req.headers["if-none-match"] });
    const existing = () => files.get(path);
    if (req.method === "GET") {
      if (state.failGet) { res.writeHead(500); return res.end("failed"); }
      if (!existing()) { res.writeHead(404); return res.end(); }
      const etag = etagFor(existing());
      res.writeHead(200, etag ? { ETag: etag } : {});
      return res.end(existing());
    }
    if (req.method === "PUT" || req.method === "DELETE") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      state.beforeWrite?.();
      if ((req.headers["if-none-match"] === "*" && existing())
        || (req.headers["if-match"] && (!existing() || req.headers["if-match"] !== etagFor(existing())))) {
        res.writeHead(412); return res.end();
      }
      if (req.method === "DELETE") files.delete(path);
      else {
        const incoming = Buffer.concat(chunks);
        files.set(path, existing() && incoming.length < existing().length
          ? Buffer.concat([incoming, existing().subarray(incoming.length)])
          : incoming);
      }
      state.afterWrite?.();
      res.writeHead(req.method === "DELETE" ? 204 : 201);
      return res.end();
    }
    res.writeHead(405); res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const config = {
    endpoint: `http://127.0.0.1:${server.address().port}`,
    authType: "basic", username: "u", password: "p",
  };
  return { state, target, config, server, etagFor };
}

async function setup(t, options = {}) {
  const h = await startBuggyTruncateWebdavServer(options);
  t.after(() => new Promise((resolve) => h.server.close(resolve)));
  return h;
}

const longSyncedFile = {
  meta: {
    version: 1,
    updatedAt: 1,
    deviceId: "dev-a",
    deviceName: "A",
    appVersion: "1.0.0",
    iv: "aaaaaaaaaaaaaaaaaaaaaa==",
    salt: "bbbbbbbbbbbbbbbbbbbbbb==",
    algorithm: "AES-256-GCM",
    kdf: "PBKDF2",
    kdfIterations: 100000,
  },
  // Long payload so a shorter follow-up upload would leave a tail on buggy servers.
  payload:
    "KgdTYoctay9qud8Tq0QdtU6p1CGK8pppQrevpTErSMXqEnKtnJjEUrthXYI+zOcM3vaJ3J/0rzqhF0IglLU9MUToId6yE3GhT5FWWmSWCLei+UIjkaXnKBVxZ4VgrbX9R/IuJ/x5Ah80Oym1elVnWICNBrfjuhv3O8PWjR6TvEUvhG6jXAlok/akJjVLaPgDtU4jARH770BBO+U/W8AKdwNjdEipS0llY=n9lPHR9rL64LuAxzCMbND55onY+j9mCvRibnNm4lUX3ybfZLeqq+9cG/od4CrcdVGcde9FKYZ8UVS9g1UtxGzwW8zMW1kTH3L950WGQqrDosKusj+wTabh6lLdMdMRF7TOiMjmgRzMvQ==",
};

const shortSyncedFile = {
  ...longSyncedFile,
  meta: { ...longSyncedFile.meta, version: 2, updatedAt: 2 },
  payload: "KgdTYoctay9qud8Tq0QdtU6p1CGK8pppQrevpTErSMXqEnKtnJjEUrthXYI+zOcM3vaJ3J/0rzqhF0IglLU9MUToId6yE3GhT5FWWmSWCLei+UIjkaXnKBVxZ4VgrbX9R/IuJ/x5Ah80Oym1elVnWICNBrfjuhv3O8PWjR6TvEUvhG6jXAlok/akJjVLaPgDtU4jARH770BBO+U/W8AKdwNjdEipS0llY=",
};

test("parseSyncedFileJson recovers trailing garbage after valid JSON (#2223)", () => {
  const good = JSON.stringify({ meta: { version: 1 }, payload: "abc" });
  const corrupt = `${good}n9lPHR9rL64LuAxzCMbND55onY+j9mCvRibnNm4lUX3ybfZLeqq+9cG/od4CrcdVGcde9FKYZ8UVS9g1UtxGzwW8zMW1kTH3L950WGQqrDosKusj+wTabh6lLdMdMRF7TOiMjmgRzMvQ=="}`;
  assert.throws(() => JSON.parse(corrupt));
  const recovered = parseSyncedFileJson(corrupt);
  assert.deepEqual(recovered, { meta: { version: 1 }, payload: "abc" });
});

test("parseSyncedFileJson rethrows genuine JSON errors", () => {
  assert.throws(() => parseSyncedFileJson("{not-json"), /JSON|Unexpected|Expected/i);
});

test("conditional padded PUT preserves valid JSON and returns a new revision", async (t) => {
  const { state, target, config } = await setup(t);
  const first = await handleWebdavUpload(config, longSyncedFile, null);
  assert.equal(state.files.get(target).toString(), JSON.stringify(longSyncedFile));
  const second = await handleWebdavUpload(config, shortSyncedFile, first.etag);
  assert.notEqual(second.etag, first.etag);
  assert.equal(state.files.get(target).length, Buffer.byteLength(JSON.stringify(longSyncedFile)));
  assert.deepEqual(JSON.parse(state.files.get(target).toString()), shortSyncedFile);
  assert.deepEqual((await handleWebdavDownload(config)).syncedFile, shortSyncedFile);
  assert.deepEqual(state.requests.filter(r => r.method === "PUT").map(r => [r.path, r.ifNoneMatch, r.ifMatch]),
    [[target, "*", undefined], [target, undefined, first.etag]]);
  assert.deepEqual([...state.files.keys()], [target]);
});

test("download preserves old trailing garbage compatibility", async (t) => {
  const { state, target, config } = await setup(t);
  const corrupt = Buffer.from(JSON.stringify(shortSyncedFile) + "trailing-garbage");
  state.files.set(target, corrupt);
  const downloaded = await handleWebdavDownload(config);
  assert.deepEqual(downloaded.syncedFile, shortSyncedFile);
  const updated = await handleWebdavUpload(config, shortSyncedFile, downloaded.etag);
  assert.ok(updated.etag);
  assert.deepEqual(JSON.parse(state.files.get(target).toString()), shortSyncedFile);
});

test("a stale known revision or unknown merge revision cannot overwrite an existing vault", async (t) => {
  const { state, target, config } = await setup(t);
  const first = await handleWebdavUpload(config, longSyncedFile, null);
  const newer = { ...shortSyncedFile, payload: "other-client-data" };
  state.files.set(target, Buffer.from(JSON.stringify(newer)));
  state.requests.length = 0;
  await assert.rejects(() => handleWebdavUpload(config, shortSyncedFile, first.etag), /conditional write conflict/i);
  await assert.rejects(() => handleWebdavUpload(config, shortSyncedFile), /strong ETag or confirmed absence/i);
  assert.equal(state.requests.filter(r => r.method === "PUT").length, 0);
  assert.deepEqual(JSON.parse(state.files.get(target).toString()), newer);
});

test("competing update in the read-to-PUT window receives 412 without retry", async (t) => {
  const { state, target, config } = await setup(t);
  const first = await handleWebdavUpload(config, longSyncedFile, null);
  const newer = { ...longSyncedFile, payload: "other-client-update-before-CAS" };
  state.requests.length = 0;
  state.beforeWrite = () => state.files.set(target, Buffer.from(JSON.stringify(newer)));
  await assert.rejects(() => handleWebdavUpload(config, shortSyncedFile, first.etag), /conditional write conflict/i);
  assert.equal(state.requests.filter(r => r.method === "PUT").length, 1);
  assert.deepEqual(JSON.parse(state.files.get(target).toString()), newer);
});

test("competing update after successful PUT is never overwritten by verification retries", async (t) => {
  const { state, target, config } = await setup(t);
  const first = await handleWebdavUpload(config, longSyncedFile, null);
  const newer = { ...longSyncedFile, payload: "other-client-update-after-CAS" };
  state.requests.length = 0;
  state.afterWrite = () => state.files.set(target, Buffer.from(JSON.stringify(newer)));
  await assert.rejects(() => handleWebdavUpload(config, shortSyncedFile, first.etag), /conditional write conflict/i);
  assert.equal(state.requests.filter(r => r.method === "PUT").length, 1);
  assert.deepEqual(JSON.parse(state.files.get(target).toString()), newer);
});

test("two first-time writers cannot overwrite the initial winner", async (t) => {
  const { state, target, config } = await setup(t);
  state.beforeWrite = () => state.files.set(target, Buffer.from(JSON.stringify(longSyncedFile)));
  await assert.rejects(() => handleWebdavUpload(config, shortSyncedFile, null), /conditional write conflict/i);
  assert.equal(state.requests.filter(r => r.method === "PUT").length, 1);
  assert.deepEqual(JSON.parse(state.files.get(target).toString()), longSyncedFile);
});

test("weak or missing WebDAV validators allow download but not replacement", async (t) => {
  for (const options of [{ weak: true }, { missingEtag: true }]) {
    const { state, target, config } = await setup(t, options);
    const initial = Buffer.from(JSON.stringify(longSyncedFile));
    state.files.set(target, initial);
    const read = await handleWebdavDownload(config);
    assert.deepEqual(read.syncedFile, longSyncedFile);
    await assert.rejects(() => handleWebdavUpload(config, shortSyncedFile, read.etag), /does not provide a strong ETag/i);
    assert.equal(state.requests.filter(r => r.method === "PUT").length, 0);
    assert.deepEqual(state.files.get(target), initial);
  }
});

test("read failure aborts with no PUT", async (t) => {
  const { state, target, config } = await setup(t);
  const before = Buffer.from(JSON.stringify(longSyncedFile));
  state.files.set(target, before);
  state.failGet = true;
  await assert.rejects(() => handleWebdavUpload(config, shortSyncedFile, '"previous"'), /WebDAV upload failed/i);
  assert.deepEqual(state.files.get(target), before);
  assert.equal(state.requests.filter(r => r.method === "PUT").length, 0);
});

test("conditional delete cannot remove a newly written remote version", async (t) => {
  const { state, target, config } = await setup(t);
  const first = await handleWebdavUpload(config, longSyncedFile, null);
  state.beforeWrite = () => state.files.set(target, Buffer.from(JSON.stringify(shortSyncedFile)));
  await assert.rejects(() => handleWebdavDelete(config, first.etag), /conditional write conflict/i);
  assert.deepEqual(JSON.parse(state.files.get(target).toString()), shortSyncedFile);
  state.beforeWrite = null;
  const current = await handleWebdavDownload(config);
  await handleWebdavDelete(config, current.etag);
  assert.equal(state.files.has(target), false);
});
