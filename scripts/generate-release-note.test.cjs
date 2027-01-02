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
  assert.match(notes, /Arch Linux .*\[x64\].*\[ARM64\]/);
  assert.match(notes, /Ubuntu \/ Debian/);
  assert.doesNotMatch(notes, /shields\.io|SHA256SUMS|\p{Script=Han}/u);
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
  assert.ok(notes.startsWith(`${highlights}\n\n## Downloads`));
  assert.match(notes, /orbitssh\/OrbitSSH\/releases\/download\/v0\.0\.9\/OrbitSSH-0\.0\.9-win-x64\.exe/);
  assert.equal(notes.match(/## Release highlights/g).length, 1);
});

test("desktop previews link only the published installers and checksums", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orbitssh-preview-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const script = path.join(__dirname, "..", ".github", "scripts", "generate-release-note.js");
  const tag = "v1.2.3-beta.1";
  const prefix = "OrbitSSH-1.2.3-beta.1";
  const files = [
    `${prefix}-win-x64.exe`,
    `${prefix}-mac-arm64.dmg`,
    `${prefix}-mac-x64.dmg`,
    "SHA256SUMS.txt",
  ];
  const generate = (...flags) => execFileSync(process.execPath, [script, "--preview", ...flags], {
    cwd: tmp,
    env: {
      ...process.env, VERSION: "", GITHUB_REF_NAME: tag,
      GITHUB_REPOSITORY: "orbitssh/OrbitSSH", ARTIFACTS_DIR: ".",
    },
    stdio: "pipe",
  });
  for (const file of files) fs.writeFileSync(path.join(tmp, file), "test");
  generate();
  const notes = fs.readFileSync(path.join(tmp, "release_notes.md"), "utf8");
  assert.deepEqual(
    Array.from(notes.matchAll(/\]\((https:\/\/[^)]+)\)/g), (match) => match[1]),
    files.map((file) => `https://github.com/orbitssh/OrbitSSH/releases/download/${tag}/${file}`),
  );
  assert.doesNotMatch(notes, /\p{Script=Han}|Linux|shields\.io/u);
  assert.match(notes, /unsigned/);
  assert.match(notes, /not been notarized/);
  assert.match(notes, /updates manually/);
  assert.throws(() => generate("--ubuntu"), /missing advertised artifact/);
  for (const arch of ["amd64", "arm64"]) {
    const file = `${prefix}-linux-${arch}.deb`;
    fs.writeFileSync(path.join(tmp, file), "test");
  }
  generate("--ubuntu");
  const ubuntuNotes = fs.readFileSync(path.join(tmp, "release_notes.md"), "utf8");
  assert.match(ubuntuNotes, /Ubuntu .*linux-amd64\.deb.*linux-arm64\.deb/);
  assert.doesNotMatch(ubuntuNotes, /\.rpm|\.AppImage|\.pacman|\p{Script=Han}/u);
  fs.truncateSync(path.join(tmp, files[0]));
  assert.throws(generate, /missing advertised artifact/);
});
