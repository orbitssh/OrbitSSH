const fs = require("node:fs");
const path = require("node:path");

function configureAppProfile(app, devServerUrl, selectProfile = (profile) => profile) {
  const unpackaged = !app.isPackaged;
  const isDev = unpackaged && Boolean(devServerUrl);
  const profileName = unpackaged ? "OrbitSSH Desktop Dev" : "OrbitSSH Desktop";
  app.setName(unpackaged ? "OrbitSSH Dev" : "OrbitSSH");
  const profile = selectProfile(path.join(app.getPath("appData"), profileName));
  if (!profile) return { isDev, effectiveDevServerUrl: isDev ? devServerUrl : undefined };
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
  app.setPath("userData", profile);
  app.setPath("sessionData", profile);
  return { isDev, effectiveDevServerUrl: isDev ? devServerUrl : undefined };
}

module.exports = { configureAppProfile };
