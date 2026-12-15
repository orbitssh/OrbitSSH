const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

test("desktop identity is consistent from splash to packaged app", () => {
  const manifest = require("../package.json");
  const builder = require("../electron-builder.config.cjs");
  assert.equal(manifest.productName, "OrbitSSH");
  assert.equal(builder.productName, manifest.productName);
  assert.equal(builder.appId, "com.orbitssh.desktop");
  assert.match(read("index.html"), /<title>OrbitSSH<\/title>/);
  assert.match(read("electron/appProfile.cjs"), /app\.setName\(unpackaged \? "OrbitSSH Dev" : "OrbitSSH"\)/);
  const installer = read("build/installer.nsh");
  assert.doesNotMatch(installer, /Netcatty\.exe|Open in Netcatty/i);
  assert.match(installer, /Open in OrbitSSH/);
});

test("translations use the desktop product name in every locale", () => {
  const locales = "application/i18n/locales";
  for (const item of fs.readdirSync(path.join(root, locales), { withFileTypes: true })) {
    const dir = path.join(locales, item.name);
    const sources = item.isDirectory()
      ? fs.readdirSync(path.join(root, dir)).map(name => path.join(dir, name))
      : [dir];
    for (const source of sources) {
      if (!source.endsWith(".ts") || source.endsWith(".test.ts")) continue;
      // The lowercase protocol, file names and preference keys remain compatible.
      assert.doesNotMatch(read(source), /Net[Cc]atty|\bCatty\b/, source);
    }
  }
});

test("the desktop package and all localized READMEs use the OrbitSSH release repository", () => {
  const manifest = require("../package.json");
  const { publish } = require("../electron-builder.config.cjs");
  const repo = "https://github.com/orbitssh/OrbitSSH";
  assert.equal(manifest.homepage, repo);
  assert.equal(`https://github.com/${publish.owner}/${publish.repo}`, repo);
  const docs = ["README.md", "README.zh-CN.md", "README.zh-TW.md", "README.ja-JP.md"];
  for (const file of docs) {
    const page = read(file);
    assert.ok(page.includes(repo + "/releases"), file);
    assert.ok(page.includes(manifest.license), file);
    assert.ok(page.includes("(LICENSE)") && page.includes("(NOTICE.md)"), file);
    for (const other of docs) {
      if (other !== file) assert.ok(page.includes(`href="${other}"`), file);
    }
  }
});
