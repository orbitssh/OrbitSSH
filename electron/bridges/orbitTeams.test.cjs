"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomBytes, randomUUID } = require("node:crypto");
const { test } = require("node:test");
const {
  createIdentity, restoreIdentity, deriveAccountKey, seal, sealFor, openTeamKey,
  inviteSecrets, sealInvite, openInvite, inviteTag, fingerprint,
} = require("./orbitTeamCrypto.cjs");
const {
  openVault, sealVault, protectCredentials, listHosts, writeHost, removeHost, readHostCredentials,
} = require("./orbitTeamVault.cjs");
const { createTeamTrustStore } = require("./orbitTeamTrust.cjs");
const { createOrbitTeams } = require("./orbitTeams.cjs");

const token = "fixture.token";
const owner = { id: randomUUID(), email: "owner@example.test" };
const teamId = randomUUID();
const password = "test-account-password";

async function identityFixture() {
  const sync = await deriveAccountKey(password, owner.email, "sync");
  const derived = createIdentity(sync);
  return { ...derived, sync };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status });
}

test("legacy team identity and key envelopes authenticate the recipient", async () => {
  const first = await identityFixture();
  const second = createIdentity(first.sync);
  const restored = restoreIdentity(first.sync, {
    publicKey: first.identity.publicKey, encPrivateKey: first.encPrivateKey,
  });
  const key = randomBytes(32);
  const encrypted = sealFor(first.identity.publicKey, key);
  assert.deepEqual(openTeamKey(restored, encrypted), key);
  assert.throws(() => openTeamKey(second.identity, encrypted), { message: "TEAM_DECRYPT_FAILED" });
  assert.throws(() => restoreIdentity(randomBytes(32), {
    publicKey: first.identity.publicKey, encPrivateKey: first.encPrivateKey,
  }), { message: "TEAM_BAD_PASSWORD" });
});

test("an invite binds the encrypted keys to the team and role, and a viewer receives no credential key", () => {
  const code = inviteSecrets("orbitssh://join/0123-4567-89AB-CDEF");
  assert.equal(code.id, inviteSecrets("0123456789abcdef").id);
  const team = randomBytes(32);
  const cred = randomBytes(32);
  const encrypted = sealInvite(code.key, teamId, "viewer", team, cred);
  assert.deepEqual(openInvite(code.key, teamId, "viewer", encrypted), { team, credential: null });
  assert.throws(() => openInvite(code.key, teamId, "member", encrypted), { message: "TEAM_DECRYPT_FAILED" });
  assert.throws(() => openInvite(code.key, randomUUID(), "viewer", encrypted), { message: "TEAM_DECRYPT_FAILED" });
});

test("viewer projection excludes credentials and host edits preserve legacy vault data", () => {
  const team = randomBytes(32);
  const cred = randomBytes(32);
  const nextCred = randomBytes(32);
  const vault = openVault(team, null, 0);
  vault.snippets.push({ label: "legacy-snippet" });
  const fixtureKey = "-----BEGIN OPENSSH PRIVATE KEY-----\nopaque-test-data\n-----END OPENSSH PRIVATE KEY-----";
  writeHost(vault, {
    label: "Dev", address: "dev.example.test", port: 22, username: "tester",
    password: "secret", privateKey: fixtureKey,
  }, cred);
  const body = sealVault(team, vault);
  assert.equal(body.includes("secret"), false);
  const read = openVault(team, body, 1);
  const [host] = listHosts(read);
  assert.equal(host.password, undefined);
  assert.equal(host.privateKey, undefined);
  assert.notEqual(read.keys[0].privatePem, fixtureKey);
  assert.throws(() => readHostCredentials(read, host.id), { message: "TEAM_PERMISSION_DENIED" });
  writeHost(read, { ...host, label: "Renamed" }, cred);
  protectCredentials(read, nextCred, cred);
  assert.equal(readHostCredentials(read, host.id, nextCred).password, "secret");
  assert.equal(readHostCredentials(read, host.id, nextCred).privateKey, fixtureKey);
  assert.throws(() => readHostCredentials(read, host.id, cred), { message: "TEAM_DECRYPT_FAILED" });
  assert.deepEqual(read.snippets, [{ label: "legacy-snippet" }]);
  assert.equal(read.schema, 3);
});

test("host key replacement and removal prune only unreferenced editor-managed keys", () => {
  const team = randomBytes(32);
  const cred = randomBytes(32);
  const vault = openVault(team, null, 0);
  const input = { label: "Dev", address: "dev.example.test", port: 22, username: "tester" };
  const pem = value => `-----BEGIN OPENSSH PRIVATE KEY-----\n${value}\n-----END OPENSSH PRIVATE KEY-----`;
  writeHost(vault, { ...input, privateKey: pem("first-fixture") }, cred);
  const [host] = listHosts(vault);
  const firstKeyId = vault.hosts[0].keyId;
  assert.equal(vault.keys[0].orbitManagedForHostId, host.id);
  writeHost(vault, { ...input, id: host.id, privateKey: pem("second-fixture") }, cred);
  assert.equal(vault.keys.some(key => key.id === firstKeyId), false);
  const secondKeyId = vault.hosts[0].keyId;
  vault.identities.push({ id: "shared", keyId: secondKeyId });
  writeHost(vault, { ...input, id: host.id, privateKey: pem("third-fixture") }, cred);
  assert.equal(vault.keys.some(key => key.id === secondKeyId), true);
  const thirdKeyId = vault.hosts[0].keyId;
  vault.keys.push({ id: "legacy", privatePem: "legacy-opaque" });
  removeHost(vault, host.id);
  assert.equal(vault.keys.some(key => key.id === thirdKeyId), false);
  assert.equal(vault.keys.some(key => key.id === secondKeyId), true);
  assert.equal(vault.keys.some(key => key.id === "legacy"), true);
  // Unknown nested references also prevent deletion, and legacy keys are retained.
  writeHost(vault, { ...input, privateKey: pem("fourth-fixture") }, cred);
  const fourthKeyId = vault.hosts[0].keyId;
  vault.legacy = { nested: [{ id: fourthKeyId }] };
  removeHost(vault, vault.hosts[0].id);
  assert.equal(vault.keys.some(key => key.id === fourthKeyId), true);
  writeHost(vault, { ...input, privateKey: pem("mapped-fixture") }, cred);
  const mappedKeyId = vault.hosts[0].keyId;
  vault.legacyKeyMap = { [mappedKeyId]: { enabled: true } };
  removeHost(vault, vault.hosts[0].id);
  assert.equal(vault.keys.some(key => key.id === mappedKeyId), true);
  writeHost(vault, input, cred);
  vault.hosts[0].keyId = "legacy";
  removeHost(vault, vault.hosts[0].id);
  assert.equal(vault.keys.some(key => key.id === "legacy"), true);
});

test("checks an invite's membership proof and blocks changed keys until fingerprint verification", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orbitssh-team-trust-"));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const storageKey = randomBytes(32);
  const { unseal } = require("./orbitTeamCrypto.cjs");
  const trust = createTeamTrustStore({
    directory: () => dir,
    safeStorage: {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => "gnome_libsecret",
      encryptString(value) { return Buffer.from(seal(storageKey, value)); },
      decryptString(value) { return unseal(storageKey, value.toString()).toString(); },
    },
  });
  const code = inviteSecrets("0123-4567-89ab-cdef");
  trust.storeInvite(owner.id, teamId, code, Date.now() + 5000);
  const first = await identityFixture();
  const peer = {
    userId: randomUUID(), publicKey: first.identity.publicKey, joinCodeId: code.id,
  };
  peer.joinTag = inviteTag(code.key, teamId, code.id, peer.userId, peer.publicKey);
  assert.equal(trust.observe(owner.id, teamId, [peer])[0].pinState, "verified");
  const changed = { ...peer, publicKey: createIdentity(first.sync).identity.publicKey };
  const [observation] = trust.observe(owner.id, teamId, [changed]);
  assert.equal(observation.pinState, "mismatch");
  assert.equal(observation.previousFingerprint, fingerprint(peer.publicKey));
  trust.trustPeer(owner.id, changed);
  assert.equal(trust.observe(owner.id, teamId, [changed])[0].pinState, "verified");
  assert.deepEqual(trust.read(randomUUID()).pins, {});
});

test("team trust never reads or rewrites pins through an unknown or weak Linux backend", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orbitssh-team-weak-"));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  let backend = "gnome_libsecret";
  const storage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => backend,
    encryptString: value => Buffer.from(value),
    decryptString: value => value.toString(),
  };
  const account = randomUUID();
  const trust = createTeamTrustStore({ directory: () => dir, safeStorage: storage, platform: "linux" });
  trust.setRotationRequired(account, "fixture-team", true);
  const file = fs.readdirSync(dir)[0];
  const before = fs.readFileSync(path.join(dir, file));
  for (backend of ["basic_text", "unknown", "unrecognized", undefined]) {
    assert.throws(() => trust.read(account), /TEAM_KEYCHAIN_UNAVAILABLE/);
    assert.throws(() => trust.setRotationRequired(account, "fixture-team", false), /TEAM_KEYCHAIN_UNAVAILABLE/);
    assert.deepEqual(fs.readFileSync(path.join(dir, file)), before);
  }
  backend = "gnome_libsecret";
  assert.equal(trust.read(account).rotation["fixture-team"], true);
});

test("new identity verifies the password and only revokes the additional login session", async () => {
  const fresh = { ...owner, publicKey: null, encPrivateKey: null };
  const calls = [];
  const teams = createOrbitTeams({
    fetch: async (url, options) => {
      const { pathname } = new URL(url);
      calls.push([pathname, options.method, options.headers.Authorization]);
      if (pathname === "/api/teams") return json({ code: "TEAM_OWNER_LIMIT" }, 409);
      if (pathname === "/api/auth/me") return json(owner);
      if (pathname === "/api/identity" && options.method === "GET") return json(fresh);
      if (pathname === "/api/auth/login") {
        const body = JSON.parse(options.body);
        assert.notEqual(body.authKey, password);
        return json({ token: "temporary.token", user: owner });
      }
      if (pathname === "/api/auth/logout") return json({ ok: true });
      const body = JSON.parse(options.body);
      assert.match(body.publicKey, /^[A-Za-z0-9+/]{43}=$/);
      assert.ok(body.encPrivateKey);
      return json({ ok: true });
    },
  });
  await teams.run(1, token, { kind: "unlock", password });
  assert.deepEqual(calls, [
    ["/api/auth/me", "GET", "Bearer fixture.token"],
    ["/api/identity", "GET", "Bearer fixture.token"],
    ["/api/auth/login", "POST", "Bearer fixture.token"],
    ["/api/auth/logout", "POST", "Bearer temporary.token"],
    ["/api/identity", "PUT", "Bearer fixture.token"],
  ]);
  await assert.rejects(teams.run(1, token, { kind: "create", name: "Second" }), { message: "TEAM_OWNER_LIMIT" });
  teams.lockAll();
  await assert.rejects(teams.run(1, token, { kind: "create", name: "Cloud team" }), { message: "TEAM_LOCKED" });
});

test("wrong password cannot result in an identity write", async () => {
  const paths = [];
  const teams = createOrbitTeams({
    fetch: async (url) => {
      const { pathname } = new URL(url);
      paths.push(pathname);
      if (pathname === "/api/auth/me") return json(owner);
      if (pathname === "/api/identity") return json({ publicKey: null, encPrivateKey: null });
      return json({}, 401);
    },
  });
  await assert.rejects(teams.run(1, token, { kind: "unlock", password }), { message: "TEAM_BAD_PASSWORD" });
  assert.deepEqual(paths, ["/api/auth/me", "/api/identity", "/api/auth/login"]);
});

test("team history restores only an authenticated snapshot within this epoch and preserves the base version", async () => {
  const { identity, encPrivateKey } = await identityFixture();
  const teamId = "t-" + randomBytes(16).toString("hex");
  const teamKey = randomBytes(32);
  const creds = randomBytes(32);
  const original = openVault(teamKey, null, 0);
  writeHost(original, { label: "Recovered", username: "demo", port: 22, address: "localhost", password: "fixture-secret" }, creds);
  const ciphertext = sealVault(teamKey, original);
  let role = "owner";
  let rotationRequired = false;
  let corrupt = false;
  const writes = [];
  const teams = createOrbitTeams({
    trust: { read: () => ({ rotation: {} }) },
    fetch: async (url, options) => {
      const path = new URL(url).pathname;
      if (path === "/api/auth/me") return json(owner);
      if (path === "/api/identity") return json({ publicKey: identity.publicKey, encPrivateKey });
      if (path.endsWith("/keys")) return json({
        role, keyEpoch: 2, rotationRequired, sealedTeamKey: sealFor(identity.publicKey, teamKey),
        sealedCredKey: role === "viewer" ? null : sealFor(identity.publicKey, creds),
      });
      if (path.endsWith("/versions")) return json([{ version: 3, current: true }, { version: 2 }, { version: 1 }]);
      if (path.endsWith("/versions/2")) return json({ version: 2, ciphertext: corrupt ? sealVault(randomBytes(32), original) : ciphertext });
      if (path.endsWith("/vault") && options.method === "POST") { writes.push(JSON.parse(options.body)); return json({ version: 4 }); }
      return json({}, 404);
    },
  });
  const run = command => teams.run(7, token, { teamId, ...command });
  try {
    await run({ kind: "unlock", password });
    assert.deepEqual((await run({ kind: "history" })).map(row => row.version), [3, 2]);
    const restore = { kind: "restore", version: 2, baseVersion: 3 };
    await assert.rejects(run({ ...restore, version: 1 }), { message: "TEAM_CONFLICT" });
    corrupt = true;
    await assert.rejects(run(restore), { message: "TEAM_DECRYPT_FAILED" });
    corrupt = false;
    rotationRequired = true;
    await assert.rejects(run(restore), { message: "TEAM_ROTATION_REQUIRED" });
    rotationRequired = false;
    for (role of ["member", "viewer"]) {
      await assert.rejects(run(restore), { message: "TEAM_PERMISSION_DENIED" });
    }
    role = "admin";
    await run(restore);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].baseVersion, 3);
    assert.notEqual(writes[0].ciphertext, ciphertext);
    assert.deepEqual(openVault(teamKey, writes[0].ciphertext, 4), original);
  } finally { teams.lockAll(); }
});
