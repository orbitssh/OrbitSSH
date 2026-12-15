const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { configureAppProfile } = require("./appProfile.cjs");

function fakeApp(t, isPackaged) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "netcatty-profile-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const production = path.join(tmp, "netcatty");
  const paths = { userData: production, sessionData: production, appData: tmp };
  const app = {
    isPackaged,
    name: "Netcatty",
    setName(name) { this.name = name; },
    getPath(name) { return paths[name]; },
    setPath(name, value) {
      assert.ok(fs.statSync(value).isDirectory());
      paths[name] = value;
    },
  };
  return { app, paths, production };
}

test("unpackaged dist launches isolate both application and Chromium state", (t) => {
  const { app, paths } = fakeApp(t, false);
  assert.deepEqual(configureAppProfile(app, undefined), {
    isDev: false, effectiveDevServerUrl: undefined,
  });
  const dev = path.join(paths.appData, "OrbitSSH Desktop Dev");
  assert.deepEqual(paths, { userData: dev, sessionData: dev, appData: paths.appData });
  assert.equal(app.name, "OrbitSSH Dev");
});

test("Vite launches keep the development profile and URL", (t) => {
  const { app, paths } = fakeApp(t, false);
  const url = "http://localhost:5173";
  assert.deepEqual(configureAppProfile(app, url), { isDev: true, effectiveDevServerUrl: url });
  const dev = path.join(paths.appData, "OrbitSSH Desktop Dev");
  assert.deepEqual(paths, { userData: dev, sessionData: dev, appData: paths.appData });
});

test("packaged launches isolate their data paths and ignore a Vite URL", (t) => {
  const { app, paths } = fakeApp(t, true);
  assert.deepEqual(configureAppProfile(app, "http://localhost:5173"), {
    isDev: false, effectiveDevServerUrl: undefined,
  });
  const profile = path.join(paths.appData, "OrbitSSH Desktop");
  assert.deepEqual(paths, { userData: profile, sessionData: profile, appData: paths.appData });
  assert.equal(app.name, "OrbitSSH");
});
