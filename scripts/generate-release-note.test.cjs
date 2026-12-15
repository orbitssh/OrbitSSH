const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

test("release notes include Arch pacman downloads for x64 and arm64", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orbitssh-release-note-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const script = path.join(__dirname, "..", ".github", "scripts", "generate-release-note.js");
  execFileSync(process.execPath, [script], {
    cwd: tmp,
    env: {
      ...process.env,
      VERSION: "1.2.3",
      GITHUB_REF_NAME: "v1.2.3",
      GITHUB_REPOSITORY: "orbitssh/OrbitSSH",
      GITHUB_SHA: "0123456789abcdef",
    },
    stdio: "pipe",
  });

  const notes = fs.readFileSync(path.join(tmp, "release_notes.md"), "utf8");
  assert.match(notes, /ArchPackage x64/);
  assert.match(notes, /ArchPackage arm64/);
  assert.match(
    notes,
    /https:\/\/github\.com\/orbitssh\/OrbitSSH\/releases\/download\/v1\.2\.3\/OrbitSSH-1\.2\.3-linux-x64\.pacman/,
  );
  assert.match(
    notes,
    /https:\/\/github\.com\/orbitssh\/OrbitSSH\/releases\/download\/v1\.2\.3\/OrbitSSH-1\.2\.3-linux-aarch64\.pacman/,
  );
  assert.doesNotMatch(notes, /Netcatty|SignPath|Release Highlights/i);
  assert.match(notes, /OrbitSSH-1\.2\.3-mac-arm64\.dmg/);
  assert.match(notes, /orbitssh\/OrbitSSH\/blob\/v1\.2\.3\/LICENSE/);
});

test("release-specific highlights precede downloads without replacing generated metadata", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orbitssh-release-note-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const script = path.join(__dirname, "..", ".github", "scripts", "generate-release-note.js");
  const localScript = path.join(tmp, "scripts", "generate-release-note.mjs");
  fs.mkdirSync(path.dirname(localScript));
  fs.copyFileSync(script, localScript);
  const highlights = "## Release highlights\n\nOrbitSSH desktop";
  fs.mkdirSync(path.join(tmp, "release-notes"));
  fs.writeFileSync(path.join(tmp, "release-notes", "v0.0.9.md"), highlights);
  execFileSync(process.execPath, [localScript], {
    cwd: tmp,
    env: { ...process.env, VERSION: "0.0.9", GITHUB_REF_NAME: "v0.0.9", GITHUB_REPOSITORY: "" },
    stdio: "pipe",
  });
  const notes = fs.readFileSync(path.join(tmp, "release_notes.md"), "utf8");
  assert.ok(notes.startsWith(`${highlights}\n\n## Download OrbitSSH`));
  assert.match(notes, /orbitssh\/OrbitSSH\/releases\/download\/v0\.0\.9\/OrbitSSH-0\.0\.9-win-x64\.exe/);
  assert.equal(notes.match(/## Release highlights/g).length, 1);
});
