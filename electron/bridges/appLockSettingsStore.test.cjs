const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createAppLockPasswordVerifier,
  createAppLockSettingsStore,
  canLockFromSettings,
  shouldLockOnBackgroundHide,
  verifyAppLockPassword,
} = require("./appLockSettingsStore.cjs");
const fs = require("node:fs");
const path = require("node:path");

const settingsStoreSource = fs.readFileSync(path.join(__dirname, "appLockSettingsStore.cjs"), "utf8");

test("password hashing uses the asynchronous crypto API", () => {
  assert.doesNotMatch(settingsStoreSource, /pbkdf2Sync/);
  assert.match(settingsStoreSource, /\bpbkdf2\b/);
});

const VALID_VERIFIER = {
  version: 1,
  algorithm: "PBKDF2-SHA256",
  iterations: 210000,
  salt: Buffer.alloc(16, 1).toString("base64"),
  hash: Buffer.alloc(32, 2).toString("base64"),
};

test("settings store loads disabled config when no persisted file exists", async () => {
  const store = createAppLockSettingsStore({
    filePath: "/tmp/app-lock-settings.json",
    readFile: async () => {
      const err = new Error("ENOENT");
      err.code = "ENOENT";
      throw err;
    },
    writeFile: async () => {},
  });

  const settings = await store.load();
  assert.deepEqual(settings, {
    enabled: false,
    timeoutMinutes: 15,
    systemUnlockEnabled: false,
    systemUnlockAutoPromptEnabled: false,
    passwordVerifier: null,
  });
  assert.deepEqual(store.getSnapshot(), settings);
});

test("malformed enabled records stay unavailable and cannot be overwritten", async () => {
  const store = createAppLockSettingsStore({
    filePath: "/tmp/app-lock-settings.json",
    readFile: async () =>
      JSON.stringify({
        enabled: true,
        timeoutMinutes: 999,
        passwordVerifier: { hash: "invalid" },
      }),
    writeFile: async () => {},
  });

  await assert.rejects(store.load(), { code: "APP_LOCK_SETTINGS_UNAVAILABLE" });
  assert.throws(() => store.getSnapshot(), { code: "APP_LOCK_SETTINGS_UNAVAILABLE" });
  await assert.rejects(store.save({ enabled: false }), { code: "APP_LOCK_SETTINGS_UNAVAILABLE" });
});

test("settings store saves normalized settings and updates snapshot", async () => {
  let writeCall = null;
  const store = createAppLockSettingsStore({
    filePath: "/tmp/app-lock-settings.json",
    readFile: async () => {
      const err = new Error("ENOENT");
      err.code = "ENOENT";
      throw err;
    },
    writeFile: async (filePath, content, options) => {
      writeCall = { filePath, content, options };
    },
  });

  const saved = await store.save({
    enabled: true,
    timeoutMinutes: 0,
    systemUnlockEnabled: true,
    systemUnlockAutoPromptEnabled: true,
    passwordVerifier: VALID_VERIFIER,
  });

  const { slots, ...publicFields } = saved;
  assert.equal(slots.length, 2);
  assert.equal(slots[0].c.length, slots[1].c.length);
  assert.deepEqual(publicFields, {
    enabled: true,
    timeoutMinutes: 0,
    systemUnlockEnabled: true,
    systemUnlockAutoPromptEnabled: true,
    passwordVerifier: VALID_VERIFIER,
  });
  assert.deepEqual(store.getSnapshot(), saved);
  assert.deepEqual(JSON.parse(writeCall.content), saved);
  assert.deepEqual(writeCall, {
    filePath: "/tmp/app-lock-settings.json",
    content: writeCall.content,
    options: { mode: 0o600 },
  });
});

test("a missing verifier in an enabled lock does not fall back to system unlock or an unlocked workspace", async () => {
  const store = createAppLockSettingsStore({
    filePath: "/tmp/app-lock-settings.json",
    readFile: async () =>
      JSON.stringify({
        enabled: true,
        timeoutMinutes: 5,
        systemUnlockEnabled: true,
        systemUnlockAutoPromptEnabled: true,
        passwordVerifier: null,
      }),
    writeFile: async () => {},
  });

  await assert.rejects(store.load(), { code: "APP_LOCK_SETTINGS_UNAVAILABLE" });
});

test("explicitly disabled settings and a valid legacy lock remain supported", async () => {
  let raw = JSON.stringify({ enabled: false, passwordVerifier: null, timeoutMinutes: 5 });
  const store = createAppLockSettingsStore({
    filePath: "/tmp/app-lock-settings.json",
    readFile: async () => raw,
    writeFile: async () => assert.fail("load should not write"),
  });
  assert.equal((await store.load()).enabled, false);
  raw = JSON.stringify({ enabled: true, passwordVerifier: VALID_VERIFIER, timeoutMinutes: 5 });
  assert.equal(canLockFromSettings(await store.load()), true);
});

test("unreadable or corrupt settings cannot be treated as a missing file or overwritten", async () => {
  for (const raw of ["{", "null", "{}", JSON.stringify({ enabled: true, passwordVerifier: VALID_VERIFIER, slots: [] }), undefined]) {
    let writes = 0;
    let repaired = false;
    const store = createAppLockSettingsStore({
      filePath: "/tmp/app-lock-settings.json",
      readFile: async () => {
        if (repaired) return JSON.stringify({ enabled: true, passwordVerifier: VALID_VERIFIER });
        if (raw !== undefined) return raw;
        throw Object.assign(new Error("read denied"), { code: "EACCES" });
      },
      writeFile: async () => { writes++; },
    });
    await assert.rejects(store.load(), { code: "APP_LOCK_SETTINGS_UNAVAILABLE" });
    assert.throws(() => store.getSnapshot(), { code: "APP_LOCK_SETTINGS_UNAVAILABLE" });
    await assert.rejects(store.save({ enabled: false }), { code: "APP_LOCK_SETTINGS_UNAVAILABLE" });
    assert.equal(writes, 0);
    repaired = true;
    assert.equal(canLockFromSettings(await store.load()), true);
  }
});

test("an early window creation is gated by the completed startup security checks", () => {
  const mainSource = fs.readFileSync(path.join(__dirname, "../main.cjs"), "utf8");
  const gate = mainSource.indexOf("if (!await startupSecurityReady)");
  const creating = mainSource.indexOf("const win = await createWindow({ startHidden });");
  const loading = mainSource.indexOf("persistedAppLockSettings = await appLockSettingsStore.load()");
  const failure = mainSource.indexOf("completeStartupSecurity(false)");
  const success = mainSource.indexOf("completeStartupSecurity(true)");
  const runtime = mainSource.indexOf("appLockRuntimeBridge.initialize(", failure);
  const permissions = mainSource.indexOf("defaultSession.setPermissionCheckHandler", runtime);
  assert.ok(gate > 0 && gate < creating);
  assert.ok(loading < failure && failure < runtime && runtime < permissions && permissions < success);
  assert.match(mainSource.slice(failure, runtime), /app\.exit\(1\);[\s\S]*return;/);
});

test("canLockFromSettings requires enabled and a verifier", async () => {
  assert.equal(canLockFromSettings({ enabled: false, passwordVerifier: VALID_VERIFIER }), false);
  assert.equal(canLockFromSettings({ enabled: true, passwordVerifier: null }), false);
  assert.equal(canLockFromSettings({ enabled: true, passwordVerifier: { hash: "x" } }), false);
  assert.equal(canLockFromSettings({ enabled: true, passwordVerifier: VALID_VERIFIER }), true);
});

test("shouldLockOnBackgroundHide requires an automatic timeout", () => {
  assert.equal(shouldLockOnBackgroundHide({
    enabled: true,
    timeoutMinutes: 0,
    passwordVerifier: VALID_VERIFIER,
  }), false);
  assert.equal(shouldLockOnBackgroundHide({
    enabled: true,
    timeoutMinutes: 5,
    passwordVerifier: VALID_VERIFIER,
  }), true);
  assert.equal(shouldLockOnBackgroundHide({
    enabled: false,
    timeoutMinutes: 5,
    passwordVerifier: VALID_VERIFIER,
  }), false);
});

test("createAppLockPasswordVerifier stores a verifier that verifyAppLockPassword accepts", async () => {
  const verifier = await createAppLockPasswordVerifier("correct horse battery staple");

  assert.equal(verifier.version, 1);
  assert.equal(verifier.algorithm, "PBKDF2-SHA256");
  assert.ok(verifier.iterations >= 100000);
  assert.notEqual(verifier.salt, "");
  assert.notEqual(verifier.hash, "");

  assert.equal(await verifyAppLockPassword("correct horse battery staple", verifier), true);
  assert.equal(await verifyAppLockPassword("wrong password", verifier), false);
});

test("createAppLockPasswordVerifier preserves a whitespace-only password", async () => {
  const verifier = await createAppLockPasswordVerifier(" ");

  assert.equal(await verifyAppLockPassword(" ", verifier), true);
  assert.equal(await verifyAppLockPassword("", verifier), false);
  await assert.rejects(
    () => createAppLockPasswordVerifier(""),
    /App lock password is required/,
  );
});
