"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const source = fs.readFileSync(path.join(__dirname, "../nix/package.nix"), "utf8");
const body = source.match(/sshWrapped\s*=\s*writeShellScriptBin "ssh" ''\n([\s\S]*?)\n  '';/)?.[1];
assert.ok(body, "Nix SSH wrapper must remain readable as a script");

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-nix-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, "home");
  const cacheHome = path.join(dir, "cache");
  const cache = path.join(cacheHome, "orbitssh");
  const store = path.join(dir, "store");
  const target = path.join(store, "home-manager-config");
  const config = path.join(home, ".ssh", "config");
  const sshRoot = path.join(dir, "fake-ssh");
  const mockBins = path.join(dir, "bin");
  const launched = path.join(dir, "launched");
  for (const folder of [path.dirname(config), store, path.join(sshRoot, "bin"), mockBins, cacheHome]) {
    fs.mkdirSync(folder, { recursive: true });
  }
  fs.writeFileSync(target, "Host test-fixture\n  User fixture\n", { mode: 0o444 });
  fs.symlinkSync(target, config);
  const writeScript = (file, contents) => fs.writeFileSync(file, contents, { mode: 0o755 });
  // Emulate only bwrap's unmapped owner and use real filesystem modes otherwise.
  writeScript(path.join(mockBins, "stat"), [
    "#!/bin/bash",
    'last="${@: -1}"',
    'if [[ "$2" == "%u" && ( "$last" == "$FIXTURE_CONFIG" || "$last" == "$FIXTURE_TARGET" ) ]]; then',
    '  printf "%s\\n" "${FIXTURE_OWNER:-65534}"',
    "else", '  exec /usr/bin/stat "$@"', "fi",
  ].join("\n"));
  writeScript(path.join(mockBins, "cat"), [
    "#!/bin/bash",
    'if [[ "${FAIL_COPY:-0}" == 1 && "${@: -1}" == "$FIXTURE_TARGET" ]]; then exit 5; fi',
    'exec /usr/bin/cat "$@"',
  ].join("\n"));
  writeScript(path.join(sshRoot, "bin", "ssh"), [
    "#!/bin/bash",
    'printf "%s\\n" "$@" > "$FIXTURE_LAUNCHED"',
    'if [[ "$1" == "-F" ]]; then /usr/bin/cat "$2"; fi',
  ].join("\n"));

  // Translate Nix interpolation and scope the immutable store path to a
  // synthetic fixture. No real SSH or Nix store is accessed.
  assert.match(body, /\/nix\/store\/\*/);
  const script = body.replaceAll("''${", "${")
    .replace("${openssh}", sshRoot)
    .replace("/nix/store/*", '"' + store.replaceAll('"', '\\"') + '"/*');
  const env = {
    ...process.env, HOME: home, XDG_CACHE_HOME: cacheHome,
    PATH: mockBins + path.delimiter + process.env.PATH,
    FIXTURE_TARGET: target, FIXTURE_CONFIG: config, FIXTURE_LAUNCHED: launched,
  };
  function run(extra = {}) {
    return spawnSync("bash", ["-c", script, "orbit-fixture", "localhost"], {
      cwd: dir, env: { ...env, ...extra }, encoding: "utf8",
    });
  }
  return { dir, home, cache, target, config, launched, run };
}

test("Nix SSH wrapper only uses a fresh private snapshot of a verified immutable store config",
  { skip: process.platform !== "linux" }, (t) => {
    const f = fixture(t);
    const first = f.run();
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /Host test-fixture/);
    assert.equal(fs.statSync(f.cache).mode & 0o777, 0o700);
    const snapshot = path.join(f.cache, "ssh_config");
    assert.equal(fs.statSync(snapshot).mode & 0o777, 0o600);
    assert.deepEqual(fs.readFileSync(f.launched, "utf8").trim().split("\n"), ["-F", snapshot, "localhost"]);

    fs.unlinkSync(f.launched);
    fs.chmodSync(f.target, 0o644);
    fs.writeFileSync(f.target, "Host next-generation\n");
    fs.chmodSync(f.target, 0o444);
    const second = f.run({ FAIL_COPY: "1" });
    assert.notEqual(second.status, 0);
    assert.match(second.stderr, /cannot read Nix store config/);
    assert.equal(fs.existsSync(f.launched), false, "must never launch with the old cached generation");
    assert.match(fs.readFileSync(snapshot, "utf8"), /Host test-fixture/);
    assert.deepEqual(fs.readdirSync(f.cache), ["ssh_config"]);

    const third = f.run();
    assert.equal(third.status, 0, third.stderr);
    assert.match(third.stdout, /Host next-generation/);
  });

test("Nix SSH wrapper refuses a cache symlink, writable config, or overflow-owned config outside store",
  { skip: process.platform !== "linux" }, (t) => {
    const f = fixture(t);
    const victim = path.join(f.dir, "victim");
    fs.mkdirSync(victim);
    fs.symlinkSync(victim, f.cache);
    const symlinkResult = f.run();
    assert.notEqual(symlinkResult.status, 0);
    assert.match(symlinkResult.stderr, /symlink at the private cache/);
    assert.deepEqual(fs.readdirSync(victim), []);
    fs.unlinkSync(f.cache);
    fs.chmodSync(f.target, 0o666);
    const writable = f.run();
    assert.notEqual(writable.status, 0);
    assert.match(writable.stderr, /writable by group or others/);

    const external = path.join(f.dir, "external-config");
    fs.writeFileSync(external, "Host external\n", { mode: 0o444 });
    fs.unlinkSync(f.config);
    fs.symlinkSync(external, f.config);
    const outside = f.run();
    assert.notEqual(outside.status, 0);
    assert.match(outside.stderr, /outside the Nix store/);
    assert.equal(fs.existsSync(f.launched), false);
  });

test("Nix SSH wrapper delegates ordinary ownership checks to OpenSSH without forcing -F",
  { skip: process.platform !== "linux" }, (t) => {
    const f = fixture(t);
    const result = f.run({ FIXTURE_OWNER: "1001" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(f.launched, "utf8"), "localhost\n");
    assert.equal(fs.existsSync(f.cache), false);
  });
