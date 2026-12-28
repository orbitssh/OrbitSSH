"use strict";

// Keep aligned with electron-builder.config.cjs appId and NSIS shortcut APP_ID.
const WINDOWS_APP_USER_MODEL_ID = "com.orbitssh.desktop";

function configureWindowsAppIdentity(app, platform = process.platform) {
  if (platform !== "win32") return false;
  app.setAppUserModelId(WINDOWS_APP_USER_MODEL_ID);
  return true;
}

module.exports = { WINDOWS_APP_USER_MODEL_ID, configureWindowsAppIdentity };
