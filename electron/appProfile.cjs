const fs = require("node:fs");
const path = require("node:path");
const { stagingProfileName } = require("./orbitStaging.cjs");

function configureAppProfile(app, devServerUrl, selectProfile = (profile) => profile, { stagingOrigin } = {}) {
  const unpackaged = !app.isPackaged;
  const isDev = unpackaged && Boolean(devServerUrl);
  const profileName = stagingOrigin ? stagingProfileName(stagingOrigin) : unpackaged ? "OrbitSSH Desktop Dev" : "OrbitSSH Desktop";
  app.setName(stagingOrigin ? "OrbitSSH Emergency Stage" : unpackaged ? "OrbitSSH Dev" : "OrbitSSH");
  const profile = selectProfile(path.join(app.getPath("appData"), profileName));
  if (!profile) return { isDev, effectiveDevServerUrl: isDev ? devServerUrl : undefined };
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
  if (stagingOrigin) {
    const state = fs.lstatSync(profile);
    if (!state.isDirectory() || state.isSymbolicLink()) throw new Error("Invalid OrbitSSH staging profile directory");
  }
  app.setPath("userData", profile);
  app.setPath("sessionData", profile);
  return { isDev, effectiveDevServerUrl: isDev ? devServerUrl : undefined };
}

module.exports = { configureAppProfile };
