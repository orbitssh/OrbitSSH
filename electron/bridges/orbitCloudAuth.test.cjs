const assert = require("node:assert/strict");
const { pbkdf2Sync } = require("node:crypto");
const { test } = require("node:test");
const { createOrbitCloudAuth } = require("./orbitCloudAuth.cjs");

const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
const account = { token: "test-token", user: { id: "test-id", email: "dev@example.test" } };

test("Orbit login and MFA recheck secure storage before any provider call", async () => {
  const handlers = new Map();
  let ready = true;
  let backend = "gnome_libsecret";
  let calls = 0;
  require("./cloudSyncBridge.cjs").registerHandlers({ handle: (name, fn) => handlers.set(name, fn) }, {
    safeStorage: { isEncryptionAvailable: () => ready, getSelectedStorageBackend: () => backend },
    net: { fetch: async (url) => {
      calls++;
      return new URL(url).pathname === "/api/auth/login"
        ? json({ totpRequired: true, challenge: "test-challenge", mfaMethods: ["totp"] })
        : json(account);
    } },
  });
  const login = handlers.get("netcatty:cloudSync:orbit:login");
  const verify = handlers.get("netcatty:cloudSync:orbit:verify");
  const input = { email: "dev@example.test", password: "fixture" };
  const challenge = await login({}, input);
  ready = false;
  assert.throws(() => login({}, input), /ORBIT_STORAGE_UNAVAILABLE/);
  assert.throws(() => verify({}, { ...challenge, method: "totp", code: "123456" }), /ORBIT_STORAGE_UNAVAILABLE/);
  ready = true;
  if (process.platform === "linux") {
    for (backend of ["unknown", "basic_text", "unrecognized"]) {
      assert.throws(() => login({}, input), /ORBIT_STORAGE_UNAVAILABLE/);
      assert.throws(() => verify({}, { ...challenge, method: "totp", code: "123456" }), /ORBIT_STORAGE_UNAVAILABLE/);
    }
    backend = "gnome_libsecret";
  }
  assert.equal(calls, 1);
  assert.equal((await verify({}, {...challenge, method:"totp", code:"123456"})).token,"test-token");
  assert.equal(calls, 2);
});

test("login derives the Orbit auth key and only sends it to the configured origin", async () => {
  const auth = createOrbitCloudAuth(async (url, request) => {
    assert.equal(url, "https://orbitssh.com/api/auth/login");
    assert.equal(request.redirect, "error");
    assert.equal(request.credentials, "omit");
    const body = JSON.parse(request.body);
    assert.equal(body.email, "dev@example.test");
    assert.equal(body.authKey, pbkdf2Sync("fixture-password", "auth:dev@example.test", 210000, 32, "sha256").toString("base64"));
    assert.equal(Object.hasOwn(body, "password"), false);
    return json(account);
  });
  assert.deepEqual(await auth.login({ email: " DEV@example.test ", password: "fixture-password" }), {
    type: "connected",
    token: "test-token",
    endpoint: "https://orbitssh.com/api/sync/desktop/v1/vault",
    email: "dev@example.test",
  });
});

test("the password phase issues a challenge and both second factors use their correct endpoints", async () => {
  const seen = [];
  const auth = createOrbitCloudAuth(async (url, request) => {
    const path = new URL(url).pathname;
    seen.push([path, JSON.parse(request.body)]);
    if (path === "/api/auth/login") {
      return json({ totpRequired: true, challenge: "test-challenge", mfaMethods: ["totp", "yubiotp", "unknown"] });
    }
    return json(account);
  });
  const challenge = await auth.login({ email: "dev@example.test", password: "fixture" });
  assert.deepEqual(challenge, { type: "challenge", challenge: "test-challenge", methods: ["totp", "yubiotp"] });
  assert.equal((await auth.verify({ ...challenge, method: "totp", code: " 123456 " })).token, "test-token");
  assert.equal((await auth.verify({ ...challenge, method: "yubiotp", code: "test-otp" })).token, "test-token");
  assert.deepEqual(seen.slice(1), [
    ["/api/auth/login/totp", { challenge: "test-challenge", code: "123456" }],
    ["/api/auth/login/yubiotp", { challenge: "test-challenge", otp: "test-otp" }],
  ]);
});

test("API and network errors expose a safe stable code and logout revokes only the session token", async () => {
  const denied = createOrbitCloudAuth(async () => json({ code: "BAD_CREDENTIALS", error: "raw server body" }, 401));
  await assert.rejects(denied.login({ email: "dev@example.test", password: "fixture" }), { message: "BAD_CREDENTIALS" });
  const offline = createOrbitCloudAuth(async () => { throw new Error("transport details"); });
  await assert.rejects(offline.login({ email: "dev@example.test", password: "fixture" }), { message: "ORBIT_NETWORK_ERROR" });
  const logout = createOrbitCloudAuth(async (url, request) => {
    assert.equal(url, "https://orbitssh.com/api/auth/logout");
    assert.equal(request.headers.Authorization, "Bearer test-token");
    assert.equal(request.body, undefined);
    return new Response(null, { status: 204 });
  });
  await logout.logout("test-token");
});

test("loads backup entitlement from the existing OrbitSSH account endpoint", async () => {
  const auth = createOrbitCloudAuth(async (url, request) => {
    assert.equal(url, "https://orbitssh.com/api/auth/me");
    assert.equal(request.method, "GET");
    assert.equal(request.headers.Authorization, "Bearer test-token");
    assert.equal(request.body, undefined);
    return json({ plan: "pro", planExpiresAt: 1780000000000, email: "dev@example.test" });
  });
  assert.deepEqual(await auth.account("test-token"), { plan: "pro", planExpiresAt: 1780000000000 });
});

test("distinguishes revoked sessions from unverified subscription data", async () => {
  const revoked = createOrbitCloudAuth(async () => json({ code: "SESSION_REVOKED" }, 401));
  const partial = createOrbitCloudAuth(async () => json({ plan: "pro" }));
  await assert.rejects(revoked.account("test-token"), { message: "SESSION_EXPIRED" });
  await assert.rejects(partial.account("test-token"), { message: "ORBIT_ACCOUNT_STATUS_UNAVAILABLE" });
});

test("device summary excludes web sessions and does not expose session IDs", async () => {
  const auth = createOrbitCloudAuth(async (url, request) => {
    assert.equal(url, "https://orbitssh.com/api/auth/sessions");
    assert.equal(request.headers.Authorization, "Bearer fixture");
    return json({sessions: [
      { kind: "desktop", deviceName: "Mac", id: "hidden", current: true, lastSeenAt: 123 },
      { kind: "web", deviceName: "browser", id: "also hidden" },
    ]});
  });
  assert.deepEqual(await auth.devices("fixture"), [{ name: "Mac", current: true, lastSeenAt: 123 }]);
});
