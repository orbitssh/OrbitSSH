const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const staging = require("./orbitStaging.cjs");
const { configureAppProfile } = require("./appProfile.cjs");

const STAGE = "https://staging.example.invalid";

function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-stage-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function marker(dist, origin) {
  fs.writeFileSync(path.join(dist, staging.STAGE_MARKER), JSON.stringify({ version: 1, origin }));
}

test("only an explicit HTTPS DNS origin is a staging origin", () => {
  assert.equal(staging.parseStagingOrigin(), null);
  assert.equal(staging.parseStagingOrigin(STAGE), STAGE);
  for (const invalid of [
    "http://staging.example.invalid", "https://staging.example.invalid/",
    "https://staging.example.invalid:444", "https://staging.example.invalid\n",
    "https://staging.example.invalid?q=outside", "https://staging.example.invalid/#outside",
    "https://user@staging.example.invalid", "https://staging.example.invalid/path",
    "https://localhost", "https://127.0.0.1", "https://orbitssh.com",
    "https://www.orbitssh.com", "https://orbitssh.com.",
  ]) {
    assert.throws(() => staging.parseStagingOrigin(invalid), /Invalid .* staging HTTPS origin/, invalid);
  }
});

test("packaged desktop refuses missing or mismatched staging markers instead of falling back", (t) => {
  const dist = directory(t);
  assert.equal(staging.resolveRuntimeStage({ dist, packaged: true }), null);
  assert.throws(() => staging.resolveRuntimeStage({ dist, packaged: true, packageOrigin: STAGE }), /mismatch/);
  marker(dist, STAGE);
  assert.throws(() => staging.resolveRuntimeStage({ dist, packaged: true }), /mismatch/);
  assert.throws(() => staging.resolveRuntimeStage({ dist, hasDevServer: true }), /mismatch/);
  assert.equal(staging.resolveRuntimeStage({ dist, packaged: true, packageOrigin: STAGE }), STAGE);
  marker(dist, null);
  assert.equal(staging.resolveRuntimeStage({ dist, packaged: true }), null);
});

test("stage creates new app and Chromium profiles and rejects a profile symlink", (t) => {
  const dir = directory(t);
  const paths = { appData: dir };
  const app = {
    isPackaged: true,
    setName(name) { this.name = name; },
    getPath(name) { return paths[name]; },
    setPath(name, value) { paths[name] = value; },
  };
  const prodProfile = path.join(dir, "OrbitSSH Desktop");
  fs.mkdirSync(prodProfile);
  fs.writeFileSync(path.join(prodProfile, "credential-test.txt"), "production profile sentinel");
  const stageProfile = path.join(dir, staging.stagingProfileName(STAGE));
  configureAppProfile(app, undefined, undefined, { stagingOrigin: STAGE });
  assert.equal(paths.userData, stageProfile);
  assert.equal(paths.sessionData, stageProfile);
  assert.equal(app.name, "OrbitSSH Emergency Stage");
  assert.deepEqual(fs.readdirSync(stageProfile), []);
  assert.notEqual(staging.stagingProfileName("https://other.example.invalid"), path.basename(stageProfile));
  fs.rmdirSync(stageProfile);
  fs.symlinkSync(prodProfile, stageProfile, "junction");
  assert.throws(() => configureAppProfile(app, undefined, undefined, { stagingOrigin: STAGE }), /Invalid OrbitSSH staging profile/);
});

test("MFA, personal publish lookup and Teams requests only use the approved staging origin", async (t) => {
  const dist = directory(t);
  marker(dist, STAGE);
  staging.configureOrbitStaging({ dist, packaged: true, packageOrigin: STAGE });
  t.after(() => staging.configureOrbitStaging({ dist: path.join(dist, "no-marker") }));
  const { createOrbitCloudAuth } = require("./bridges/orbitCloudAuth.cjs");
  const { createOrbitEmergencyPersonal } = require("./bridges/orbitEmergencyPersonal.cjs");
  const { createOrbitTeams } = require("./bridges/orbitTeams.cjs");
  const routes = [];
  const safeFetch = staging.guardStagingFetch((url, options) => {
    assert.equal(new URL(url).origin, STAGE);
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    const { pathname } = new URL(url);
    routes.push(pathname);
    const payload = ({
      "/api/auth/login": { totpRequired: true, challenge: "fixture-challenge" },
      "/api/auth/login/totp": { user: { id: "fixture", email: "stage-admin@example.invalid" }, token: "fixture.token" },
      "/api/sync/mobile/v1/personal-hosts/grants": [],
      "/api/teams": [],
      "/api/teams/invites": [],
    })[pathname];
    assert.ok(payload, pathname);
    return new Response(JSON.stringify(payload), { status: 200 });
  }, STAGE);

  const auth = createOrbitCloudAuth(safeFetch);
  await assert.rejects(auth.login({ email: "stage-admin@example.com", password: "never-sent" }), /BAD_CREDENTIALS/);
  assert.deepEqual(routes, []);
  const challenge = await auth.login({ email: "stage-admin@example.invalid", password: "stage-only-test" });
  const connection = await auth.verify({ ...challenge, method: "totp", code: "000000" });
  assert.equal(connection.endpoint, STAGE + "/api/sync/desktop/v1/vault");

  const personal = createOrbitEmergencyPersonal(safeFetch);
  assert.deepEqual(await personal(connection.token, { kind: "devices" }, new AbortController().signal), { devices: [] });

  const teams = createOrbitTeams({ fetch: safeFetch });
  assert.deepEqual(await teams.run(1, connection.token, { kind: "list" }), { teams: [], invites: [], unlocked: false });
  assert.throws(() => safeFetch("https://orbitssh.com/api/auth/login", {}), /cross-origin/);
  assert.throws(() => safeFetch(STAGE + "/api/ai/quota", {}), /non-sync/);
  assert.throws(() => safeFetch(STAGE + "/api/billing/checkout", {}), /non-sync/);
  assert.deepEqual(routes.sort(), [
    "/api/auth/login", "/api/auth/login/totp", "/api/sync/mobile/v1/personal-hosts/grants", "/api/teams", "/api/teams/invites",
  ]);
});

test("desktop bridge does not dispatch staged credentials to production, AI, or external cloud providers", async (t) => {
  const dist = directory(t);
  marker(dist, STAGE);
  staging.configureOrbitStaging({ dist, packaged: true, packageOrigin: STAGE });
  t.after(() => staging.configureOrbitStaging({ dist: path.join(dist, "no-marker") }));
  const requests = [];
  const handlers = new Map();
  require("./bridges/cloudSyncBridge.cjs").registerHandlers({ handle: (name, fn) => handlers.set(name, fn) }, {
    app: { getPath: () => dist },
    safeStorage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "gnome_libsecret" },
    net: {
      async fetch(url, options) {
        requests.push([url, options.redirect, options.credentials]);
        return new Response(JSON.stringify({ user: { id: "fixture", email: "stage-admin@example.invalid" }, token: "fixture.token" }));
      },
    },
  });

  const run = (command, payload) => handlers.get("netcatty:" + command)({}, payload);
  await assert.rejects(run("cloudSync:orbit:login", { email: "real-user@example.com", password: "not-sent" }), /BAD_CREDENTIALS/);
  await assert.rejects(run("cloudSync:webdav:initialize", {
    config: { endpoint: "https://orbitssh.com/api/sync/desktop/v1/vault", authType: "token", token: "never-sent" },
  }), /cross-origin/);
  await assert.rejects(run("cloudSync:webdav:initialize", {
    config: { endpoint: "https://generic.example.invalid/", authType: "token", token: "never-sent" },
  }), /ORBIT_STAGING_ONLY/);
  await assert.rejects(run("cloudSync:s3:initialize", { config: {} }), /ORBIT_STAGING_ONLY/);
  assert.deepEqual(await run("orbit:ai", {}), { error: "unavailable" });
  assert.equal(require("./bridges/autoUpdateBridge.cjs").isAutoUpdateSupported(), false);
  assert.deepEqual(requests, []);

  await run("cloudSync:orbit:login", { email: "stage-admin@example.invalid", password: "fixture" });
  assert.deepEqual(requests, [[STAGE + "/api/auth/login", "error", "omit"]]);
});
