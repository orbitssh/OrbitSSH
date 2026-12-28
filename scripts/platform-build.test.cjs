"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const semver = require("semver");
const { Arch } = require("builder-util");
const { Platform } = require("app-builder-lib");
const { computeArchToTargetNamesMap } = require("app-builder-lib/out/targets/targetFactory");
const { LinuxTargetHelper } = require("app-builder-lib/out/targets/LinuxTargetHelper");
const { createTransformer } = require("app-builder-lib/out/fileTransformer");
const config = require("../electron-builder.config.cjs");
const pkg = require("../package.json");
const lock = require("../package-lock.json");

const root = path.resolve(__dirname, "..");

test("root Node engine matches the locked native build and test tools", () => {
  assert.equal(pkg.engines.node, lock.packages[""].engines.node);
  for (const version of ["22.0.0", "22.12.0", "23.8.0"]) {
    assert.equal(semver.satisfies(version, pkg.engines.node), false, version);
  }
  for (const version of ["22.13.0", "24.0.0"]) {
    assert.equal(semver.satisfies(version, pkg.engines.node), true, version);
    for (const dep of ["electron", "vite", "jsdom", "@electron/rebuild", "@electron/asar"]) {
      assert.equal(semver.satisfies(version, lock.packages["node_modules/" + dep].engines.node),
        true, dep + " requires " + lock.packages["node_modules/" + dep].engines.node);
    }
  }
});

test("single-architecture macOS builds do not silently build both slices", () => {
  for (const arch of [Arch.arm64, Arch.x64]) {
    const targets = computeArchToTargetNamesMap(new Map([[arch, []]]), {
      platformSpecificBuildOptions: config.mac, defaultTarget: ["dmg", "zip"],
    }, Platform.MAC);
    assert.equal(targets.size, 1);
    assert.deepEqual(targets.get(arch).slice().sort(), ["dmg", "zip"]);
  }
  const release = computeArchToTargetNamesMap(new Map([[Arch.x64, []], [Arch.arm64, []]]), {
    platformSpecificBuildOptions: config.mac, defaultTarget: ["dmg", "zip"],
  }, Platform.MAC);
  assert.deepEqual([...release.keys()].sort(), [Arch.x64, Arch.arm64].sort());
  assert.match(pkg.scripts["pack:mac"], /--mac --x64 --arm64 --publish=never/);
  assert.match(pkg.scripts["pack:mac:test"], /ORBITSSH_MAC_TEST_BUILD=1.*--mac --publish=never/);
  assert.match(pkg.scripts["pack:mac-arm64:test"], /ORBITSSH_MAC_TEST_BUILD=1.*--mac --arm64 --publish=never/);
  assert.match(pkg.scripts["pack:mac-x64:test"], /ORBITSSH_MAC_TEST_BUILD=1.*--mac --x64 --publish=never/);
});

test("ad-hoc test signing and production macOS signing remain separate", () => {
  function macFor(mode) {
    const env = { ...process.env };
    delete env.ORBITSSH_MAC_TEST_BUILD;
    delete env.ORBITSSH_MAC_RELEASE_BUILD;
    env[mode] = "1";
    const result = spawnSync(process.execPath, ["-e",
      "const m=require('./electron-builder.config.cjs').mac;process.stdout.write(JSON.stringify(m))"],
    { cwd: root, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  const testBuild = macFor("ORBITSSH_MAC_TEST_BUILD");
  assert.equal(testBuild.identity, "-");
  assert.equal(testBuild.notarize, false);
  assert.equal(testBuild.hardenedRuntime, false);
  const release = macFor("ORBITSSH_MAC_RELEASE_BUILD");
  assert.equal(release.forceCodeSigning, true);
  assert.equal(release.notarize, true);
  assert.equal(release.hardenedRuntime, true);
  assert.notEqual(release.identity, "-");
});

test("Linux installed desktop filename, WM_CLASS, packaged metadata, and Nix entry agree", async () => {
  const helper = new LinuxTargetHelper({
    info: { metadata: pkg },
    platformSpecificBuildOptions: config.linux,
    executableName: config.linux.executableName,
    appInfo: {
      sanitizedProductName: pkg.productName, productName: pkg.productName,
      description: pkg.description,
    },
    config,
    fileAssociations: [],
  });
  assert.equal(config.linux.syncDesktopName, true);
  assert.equal(pkg.desktopName, config.appId + ".desktop");
  assert.equal(helper.getDesktopFileName() + ".desktop", pkg.desktopName);
  const desktop = await helper.computeDesktopEntry(config.linux, null);
  assert.ok(desktop.split("\n").includes("StartupWMClass=" + config.appId), desktop);
  assert.ok(desktop.split("\n").includes("Exec=/opt/OrbitSSH/orbitssh %U"), desktop);
  assert.ok(desktop.split("\n").includes("Icon=orbitssh"), desktop);

  const transform = createTransformer(root, config);
  const packaged = JSON.parse(await transform(path.join(root, "package.json")));
  assert.equal(packaged.desktopName, pkg.desktopName);

  const fpm = fs.readFileSync(require.resolve("app-builder-lib/out/targets/FpmTarget"), "utf8");
  const image = fs.readFileSync(require.resolve("app-builder-lib/out/targets/appimage/AppImageTarget"), "utf8");
  assert.ok(fpm.includes("/usr/share/applications/${this.helper.getDesktopFileName()}.desktop"));
  assert.ok(image.includes("const desktopBaseName = this.helper.getDesktopFileName()"));
  const nix = fs.readFileSync(path.join(root, "nix/package.nix"), "utf8");
  assert.ok(nix.includes("applications/" + pkg.desktopName));
  assert.ok(!nix.includes("applications/orbitssh.desktop"));
});
