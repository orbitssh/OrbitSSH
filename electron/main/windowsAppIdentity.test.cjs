"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { WINDOWS_APP_USER_MODEL_ID, configureWindowsAppIdentity } = require("./windowsAppIdentity.cjs");

const root = path.resolve(__dirname, "../..");

test("Windows startup uses the exact packaged app ID and does not change other platforms", () => {
  const builder = fs.readFileSync(path.join(root, "electron-builder.config.cjs"), "utf8");
  const appId = builder.match(/\bappId:\s*['"]([^'"]+)['"]/);
  assert.ok(appId, "electron-builder appId must be explicit");
  assert.equal(WINDOWS_APP_USER_MODEL_ID, appId[1]);
  const calls = [];
  const app = { setAppUserModelId(id) { calls.push(id); } };
  assert.equal(configureWindowsAppIdentity(app, "darwin"), false);
  assert.equal(configureWindowsAppIdentity(app, "linux"), false);
  assert.equal(configureWindowsAppIdentity(app, "win32"), true);
  assert.deepEqual(calls, [appId[1]]);
});

test("AUMID is configured at startup, before profile/window readiness", () => {
  const main = fs.readFileSync(path.join(root, "electron/main.cjs"), "utf8");
  const identity = main.indexOf('require("./main/windowsAppIdentity.cjs").configureWindowsAppIdentity(app)');
  const profile = main.indexOf("configureAppProfile(app,");
  const ready = main.indexOf("app.whenReady().then");
  assert.ok(identity >= 0 && profile > identity && ready > profile);
});
