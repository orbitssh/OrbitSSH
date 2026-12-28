const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createOrbitBackupTransport, isOrbitBackup } = require("./orbitBackupTransport.cjs");

const config = {
  endpoint: "https://backup.example.test/api/sync/desktop/v1/vault",
  authType: "token",
  token: "fake-test-token",
};
const tags = ['"0ca08f80-5d5d-4059-a22e-d0845a3eec05"', '"201ebaf7-dc71-42ad-a037-af1f341bb355"'];

test("probes the authenticated Orbit endpoint and rejects an ordinary 404", async () => {
  assert.equal(isOrbitBackup(config), true);
  const ordinary = createOrbitBackupTransport(async () => new Response(null, { status: 404 }));
  await assert.rejects(ordinary.initialize(config), /has not enabled/);
  const authenticated = createOrbitBackupTransport(async (_url, opts) => {
    assert.equal(opts.method, "HEAD");
    assert.equal(opts.headers.Authorization, "Bearer fake-test-token");
    assert.equal(opts.redirect, "error");
    return new Response(null, {
      status: 404,
      headers: { "x-orbit-backup-account": "test-account" },
    });
  });
  assert.equal((await authenticated.initialize(config)).accountId, "test-account");
});

test("backup writes are conditional and stale writes fail without replacing ciphertext", async () => {
  const file = { meta: { version: 1 }, payload: "opaque-ciphertext" };
  let stored;
  const requests = [];
  const transport = createOrbitBackupTransport(async (_url, request) => {
    requests.push(request);
    if (request.method === "GET") {
      return new Response(JSON.stringify(stored), { headers: { etag: tags[0] } });
    }
    if (request.headers["If-None-Match"] === "*" && !stored) {
      stored = JSON.parse(request.body);
      return new Response(null, { status: 204, headers: { etag: tags[0] } });
    }
    return new Response(null, { status: 412 });
  });
  assert.equal((await transport.upload(config, file)).etag, tags[0]);
  const read = await transport.download(config);
  assert.deepEqual(read, { etag: tags[0], syncedFile: file });
  await assert.rejects(transport.upload(config, { ...file, payload: "stale" }, tags[1]), /conditional write/);
  assert.equal(requests.at(-1).headers["If-Match"], tags[1]);
  assert.deepEqual(stored, file);
});

test("allows local development over loopback and rejects insecure remote endpoints before fetch", async () => {
  let requests = 0;
  const transport = createOrbitBackupTransport(async () => {
    requests++;
    return new Response(null, { status: 404 });
  });
  await assert.rejects(transport.download({ ...config, endpoint: config.endpoint.replace("https:", "http:") }), /HTTPS/);
  assert.equal(requests, 0);
  assert.deepEqual(
    await transport.download({ ...config, endpoint: config.endpoint.replace("https://backup.example.test", "http://127.0.0.1:8787") }),
    { syncedFile: null },
  );
  assert.equal(requests, 1);
});

test("matching Orbit HEAD skips the body even when conditional GET always returns 200", async () => {
  const calls = [];
  const transport = createOrbitBackupTransport(async (_url, opts) => {
    calls.push(opts.method);
    assert.equal(opts.headers.Authorization, "Bearer fake-test-token");
    assert.equal(opts.headers["Cache-Control"], "no-cache");
    return new Response(null, { headers: { etag: tags[0] } });
  });
  assert.deepEqual(await transport.download(config, tags[0]), { syncedFile: null, notModified: true });
  assert.deepEqual(calls, ["HEAD"]);
});

test("a change between HEAD and GET returns the revision of the downloaded bytes", async () => {
  for (const probe of [tags[1], null, 'W/' + tags[0]]) {
    const calls = [];
    const transport = createOrbitBackupTransport(async (_url, opts) => {
      calls.push(opts.method);
      if (opts.method === "HEAD") return new Response(null, { headers: probe ? { etag: probe } : {} });
      return new Response('{"payload":"new"}', { headers: { etag: tags[0] } });
    });
    assert.deepEqual(await transport.download(config, tags[0]), { syncedFile: { payload: "new" }, etag: tags[0] });
    assert.deepEqual(calls, ["HEAD", "GET"]);
  }
});

test("deletion and revoked sessions never look like an unchanged vault", async () => {
  const transport = createOrbitBackupTransport(async (_url, opts) => {
    assert.equal(opts.method, "HEAD");
    return new Response(null, { status: 404, headers: { "x-orbit-backup-account": "qa" } });
  });
  assert.deepEqual(await transport.download(config, tags[0]), { syncedFile: null });
  const revoked = createOrbitBackupTransport(async () => new Response(null, { status: 401 }));
  await assert.rejects(revoked.download(config, tags[0]), /401/);
});

test("deleting without a local revision probes metadata and still requires If-Match", async () => {
  const calls = [];
  const transport = createOrbitBackupTransport(async (_url, opts) => {
    calls.push(opts.method);
    if (opts.method === "HEAD") return new Response(null, { headers: { etag: tags[1] } });
    assert.equal(opts.headers["If-Match"], tags[1]);
    return new Response(null, { status: 412 });
  });
  await assert.rejects(transport.remove(config), /conditional write/);
  assert.deepEqual(calls, ["HEAD", "DELETE"]);
});

test("history is pinned to Orbit, rejects invalid revisions and never falls back to latest", async () => {
  const rev = tags[0].slice(1, -1);
  const rows = [{ revision: rev, version: 3, updatedAt: null, updatedBy: "Mac", size: 128, current: false }];
  const calls = [];
  const transport = createOrbitBackupTransport(async (url, options) => {
    calls.push(url);
    assert.equal(options.headers.Authorization, "Bearer fake-test-token");
    assert.equal(options.redirect, "error");
    return url.endsWith(rev) ? Response.json({ meta: { version: 1 } })
      : url.endsWith("/versions") ? Response.json(rows) : new Response(null, { status: 404 });
  });
  assert.deepEqual(await transport.history(config.token), rows);
  assert.deepEqual(await transport.history(config.token, rev), { meta: { version: 1 } });
  await assert.rejects(transport.history(config.token, tags[1].slice(1, -1)), /unavailable/);
  await assert.rejects(transport.history(config.token, "../vault"), /Invalid/);
  assert.equal(calls.length, 3);
  assert.equal(calls[1], "https://orbitssh.com/api/sync/versions/" + rev);
});
