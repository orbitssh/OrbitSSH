"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PluginDatabase } = require("./database.cjs");
const { PluginManager } = require("./pluginManager.cjs");
const { MarketSourcesService } = require("./marketSourcesService.cjs");
const { realFiles } = require("./fixtures/staticDistributionFixture.cjs");

test("source removal retains installed plugins, optional disabling is serialized, and no source silently takes over", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "market-sources-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const database = new PluginDatabase(path.join(root, "db.sqlite"));
  t.after(() => database.close());
  const stopped = [];
  const manager = new PluginManager({ database, packageStore: { async initialize() {} }, runtimeSupervisor: {
    async startEnabled() {}, async stop(id) { stopped.push(id); },
  } });
  const requests = [];
  const service = new MarketSourcesService({ database, manager, createSourceFetch: (origin) => async (url) => {
    assert.equal(new URL(url).origin, origin); requests.push(url);
    return new Response(realFiles().get(new URL(url).pathname));
  }, fetch: async () => { assert.fail("third-party browsing must not fetch official upstream"); } });
  const source = await service.addSource({ name: "Community", address: "https://community.example.com" });
  const entry = (await service.list(source.id)).entries[0];
  database.installVersion({ pluginId: entry.id, version: entry.version, manifest: entry.manifest, source, archiveSha256: "a".repeat(64), packageRelativePath: "test" }, { enable: true });
  await assert.rejects(async () => service.install(entry.id, entry.selectionToken, source.id), /confirm/);
  await service.updateSource({ id: source.id, name: "Renamed", enabled: false });
  const count = requests.length;
  assert.throws(() => service.list(source.id), /disabled/);
  assert.equal(database.getActivePlugin(entry.id).enabled, true);
  await service.removeSource({ id: source.id, disablePlugins: true });
  assert.equal(database.getActivePlugin(entry.id).enabled, false);
  assert.equal(database.getActivePlugin(entry.id).source.id, source.id);
  assert.deepEqual(stopped, [entry.id]);
  assert.throws(() => service.readme(entry.id, entry.selectionToken, source.id), /removed/);
  assert.equal(requests.length, count);
});

test("Netcatty market requires opt-in and aborts an old refresh on revocation", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "netcatty-market-consent-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const database = new PluginDatabase(path.join(root, "db.sqlite"));
  t.after(() => database.close());
  const files = realFiles();
  const requests = [];
  let resolvePointer;
  let hold = true;
  const service = new MarketSourcesService({ database, fetch: async (url, options) => {
    requests.push({ url, signal: options.signal });
    const body = files.get(new URL(url).pathname);
    if (hold) {
      hold = false;
      await new Promise((resolve) => { resolvePointer = resolve; });
    }
    return new Response(body);
  } });
  const pluginId = "com.binaricat.netcatty-monitor";
  const token = "untrusted-stale-token";
  for (const operation of [
    () => service.list(), () => service.readme(pluginId, token), () => service.readmeImages(pluginId, token),
    () => service.brandIcon(pluginId, token), () => service.install(pluginId, token),
  ]) assert.throws(operation, /disabled/);
  await assert.rejects(service.author({ kind: "catalog", pluginId, selectionToken: token }), /disabled/);
  assert.equal(requests.length, 0);

  const enable = (enabled) => service.updateSource({ id: "official", enabled });
  await enable(true);
  const refresh = service.list();
  const rejected = assert.rejects(refresh, /changed|disabled/);
  assert.equal(requests.length, 1);
  await enable(false);
  assert.equal(requests[0].signal.aborted, true);
  await enable(true);
  resolvePointer();
  await rejected;
  assert.equal(requests.length, 1, "the revoked generation never fetches child documents");
  const snapshot = await service.list();
  assert.equal(snapshot.source, "registry");
  assert.equal(requests.length, 5);
  const [entry] = snapshot.entries;
  await enable(false);
  assert.throws(() => service.readme(entry.id, entry.selectionToken), /disabled/);
  assert.throws(() => service.install(entry.id, entry.selectionToken), /disabled/);
  assert.equal(requests.length, 5);
});
