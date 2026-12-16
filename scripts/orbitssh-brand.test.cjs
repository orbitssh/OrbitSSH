const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const upstreamPluginSourceCopy = new Set([
  "settings.plugins.author.official",
  "settings.plugins.author.officialMeaning",
  "settings.plugins.market.note",
  "settings.plugins.market.offline",
  "settings.plugins.sources.official",
  "settings.plugins.sources.short.official",
  "settings.plugins.sources.upstreamEnable",
  "settings.plugins.sources.upstreamDisable",
]);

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
      const copy = read(source);
      // Provenance copy may name the optional upstream Netcatty plugin
      // source. Keep the desktop brand assertion strict everywhere else.
      const desktopCopy = path.basename(source) === "core.ts"
        ? copy.split("\n").map(line => {
            const key = /^\s*["']([^"']+)["']\s*:/.exec(line)?.[1];
            return upstreamPluginSourceCopy.has(key) ? line.replace(/\bNetcatty\b/g, "") : line;
          }).join("\n")
        : copy;
      assert.doesNotMatch(desktopCopy, /Net[Cc]atty|\bCatty\b/, source);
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
