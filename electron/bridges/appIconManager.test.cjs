"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const appIconManager = require("./appIconManager.cjs");

function createIconFixture(t, files = {}) {
  const appPath = fs.mkdtempSync(path.join(os.tmpdir(), "orbitssh-icon-"));
  t.after(() => fs.rmSync(appPath, { recursive: true, force: true }));
  for (const [relativePath, content] of Object.entries(files)) {
    const filePath = path.join(appPath, relativePath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
  }
  return appPath;
}

test("uses the source icon in development and the bundled icon when packaged", (t) => {
  const appPath = createIconFixture(t, {
    "public/icon.png": "public",
    "dist/icon.png": "dist",
  });

  assert.equal(appIconManager.initializeAppIconManager(appPath, { preferPublic: true }), path.join(appPath, "public/icon.png"));
  assert.equal(appIconManager.initializeAppIconManager(appPath), path.join(appPath, "dist/icon.png"));
});

test("falls back to the bundled PNG when the source icon is unavailable", (t) => {
  const appPath = createIconFixture(t, { "dist/icon.png": "dist" });

  assert.equal(appIconManager.initializeAppIconManager(appPath, { preferPublic: true }), path.join(appPath, "dist/icon.png"));
});

test("stale variants use the original OrbitSSH artwork for windows and the development Dock", (t) => {
  const appPath = createIconFixture(t, {
    "public/icon.png": "OrbitSSH",
    "public/icons/variants/macos/bright.png": "old variant",
  });
  const dockIcons = [];
  const windowIcons = [];

  assert.equal(appIconManager.applyAppIconVariant("bright", {
    app: { isPackaged: false, dock: { setIcon: (image) => dockIcons.push(image) } },
    BrowserWindow: { getAllWindows: () => [{ setIcon: (image) => windowIcons.push(image) }] },
    nativeImage: { createFromBuffer: (buffer, options) => ({ buffer: buffer.toString(), options }) },
    appPath,
    isMac: true,
  }), true);

  assert.equal(appIconManager.getAppIconPath(appPath), path.join(appPath, "public/icon.png"));
  assert.deepEqual(dockIcons, [{ buffer: "OrbitSSH", options: { scaleFactor: 2 } }]);
  assert.deepEqual(windowIcons, [{ buffer: "OrbitSSH", options: undefined }]);
});

test("keeps the packaged macOS Dock icon sourced from the app bundle", (t) => {
  const appPath = createIconFixture(t, { "dist/icon.png": "OrbitSSH" });
  const setIcon = t.mock.fn();

  assert.equal(appIconManager.applyAppIconVariant("original", {
    app: { isPackaged: true, dock: { setIcon } },
    nativeImage: { createFromBuffer: (buffer) => buffer.toString() },
    appPath,
    isMac: true,
  }), true);
  assert.equal(setIcon.mock.callCount(), 0);
});

test("reports failure when only a legacy variant is available", (t) => {
  const appPath = createIconFixture(t, { "public/icons/variants/original.png": "old variant" });

  assert.equal(appIconManager.applyAppIconVariant("original", { appPath }), false);
});
