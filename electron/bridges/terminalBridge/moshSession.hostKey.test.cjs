const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createMoshSessionApi } = require("./moshSession.cjs");

function makeTmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "netcatty-mosh-host-key-"));
}



test("Mosh bootstrap fails closed on a legacy unusable vault pin", async (t) => {
  const tempBase = makeTmp();
  t.after(() => fs.rmSync(tempBase, { recursive: true, force: true }));
  const api = createMoshSessionApi({ os, path, fs, process, randomUUID: () => "fixed",
    tempDirBridge: { getTempFilePath: (name) => path.join(tempBase, name) },
  });
  const raw = Buffer.from("AAAAC3NzaC1lZDI1NTE5AAAAIAcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcH", "base64");
  const key = { hostname: "host.example", port: 22, keyType: "ssh-ed25519",
    publicKey: raw.toString("utf8"), fingerprint: require("node:crypto").createHash("sha256").update(raw).digest("base64") };
  await assert.rejects(api.buildMoshSshAuthArgs({ hostname: key.hostname, knownHosts: [key],
    privateKey: "fixture-not-a-real-secret" }, "repair-test"), /no usable public-key data/);
  assert.deepEqual(fs.readdirSync(tempBase), [], "do not write auth artifacts before the pin is validated");
  const canonical = { ...key, publicKey: `ssh-ed25519 ${raw.toString("base64")}` };
  const auth = await api.buildMoshSshAuthArgs({ hostname: key.hostname, knownHosts: [canonical] }, "repaired");
  const knownHostsOption = auth.sshArgs.find((arg) => String(arg).startsWith("UserKnownHostsFile="));
  assert.ok(knownHostsOption, "the repaired pin must be used by the real SSH bootstrap");
});
