"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  classifyAskpassPrompt,
  buildFidoAskpassEnv,
  ensureFidoAskpass,
  releaseFidoAskpassLease,
  shutdownFidoAskpass,
  getTempBase,
} = require("./fidoAskpass.cjs");
const fidoPromptHandler = require("./fidoPromptHandler.cjs");
const fs = require("node:fs");
const { EventEmitter } = require("node:events");

test("buildFidoAskpassEnv creates helper artifacts", () => {
  const env = buildFidoAskpassEnv();
  assert.ok(env.SSH_ASKPASS);
  assert.equal(env.SSH_ASKPASS_REQUIRE, "force");
  assert.ok(env.NETCATTY_FIDO_ASKPASS_SOCK);
  assert.match(env.NETCATTY_FIDO_ASKPASS_TOKEN, /^[0-9a-f]{64}$/);
  assert.ok(fs.existsSync(env.SSH_ASKPASS));
  const artifacts = ensureFidoAskpass();
  assert.equal(artifacts.wrapperPath, env.SSH_ASKPASS);
  shutdownFidoAskpass();
});

test("getTempBase uses OrbitSSH managed temp dir (no os.tmpdir fallback)", () => {
  const tempDirBridge = require("./tempDirBridge.cjs");
  const managed = tempDirBridge.getTempDir();
  assert.equal(getTempBase(), managed);
  assert.match(managed, /OrbitSSH/i);
});

test("askpass socket path stays within the Unix sun_path limit", () => {
  const artifacts = ensureFidoAskpass();
  try {
    if (process.platform !== "win32") {
      assert.ok(
        Buffer.byteLength(artifacts.socketPath) <= 103,
        `socket path must fit sun_path: ${artifacts.socketPath}`,
      );
    }
  } finally {
    shutdownFidoAskpass();
  }
});

test("classifyAskpassPrompt re-export works", () => {
  assert.equal(classifyAskpassPrompt("Enter PIN for authenticator"), "pin");
  assert.equal(classifyAskpassPrompt("Confirm user presence"), "touch");
});

test("releaseFidoAskpassLease cancels outstanding FIDO prompts for that lease", async () => {
  const sent = [];
  const sender = {
    id: 77,
    isDestroyed: () => false,
    send: (channel, payload) => sent.push({ channel, payload }),
  };
  const leaseId = "lease-release-cancel-test";
  const pending = fidoPromptHandler.requestFidoPrompt(sender, {
    kind: "pin",
    message: "Enter PIN",
    leaseId,
  });
  releaseFidoAskpassLease(leaseId);
  assert.deepEqual(await pending, { cancelled: true });
  assert.equal(fidoPromptHandler.getRequests().size, 0);
  assert.ok(sent.some((entry) => entry.channel === "netcatty:fido-prompt-cancelled"));
});

test("Windows notification helpers exit immediately while hints follow PIN and lease ownership", async () => {
  class Socket extends EventEmitter {
    setEncoding() {}
    end(data) { this.reply = JSON.parse(data); this.emit("close"); }
  }
  const sender = { id: 2823, isDestroyed: () => false, send() {} };
  const env = buildFidoAskpassEnv({ resolveWebContents: () => sender });
  const leaseId = env.NETCATTY_FIDO_ASKPASS_LEASE;
  const authToken = env.NETCATTY_FIDO_ASKPASS_TOKEN;
  const { handleAskpassClient } = require("./fidoAskpass.cjs");
  try {
    const notification = new Socket();
    handleAskpassClient(notification, "win32");
    notification.emit("data", `${JSON.stringify({ type: "askpass", authToken, mode: "none", leaseId, prompt: "Touch security key" })}\n`);
    assert.equal(notification.reply.ok, true, "native helper must not block device-failure replies");
    assert.equal(fidoPromptHandler.getRequests().size, 1, "helper exit must not dismiss the independent hint");
    const pin = new Socket();
    handleAskpassClient(pin, "win32");
    pin.emit("data", `${JSON.stringify({ type: "askpass", authToken, leaseId, prompt: "Enter PIN for authenticator:" })}\n`);
    const requests = [...fidoPromptHandler.getRequests()];
    assert.equal(requests.length, 1, "a stale touch hint must not block PIN input");
    assert.equal(requests[0][1].kind, "pin");
    fidoPromptHandler.handleResponse({ sender }, { requestId: requests[0][0], response: "fixture-pin" });
    await new Promise(setImmediate);
    assert.equal(pin.reply.response, "fixture-pin");
    const hints = [...fidoPromptHandler.getRequests().values()];
    assert.equal(hints.length, 1);
    assert.equal(hints[0].kind, "touch");
    releaseFidoAskpassLease(leaseId);
    assert.equal(fidoPromptHandler.getRequests().size, 0);
  } finally { releaseFidoAskpassLease(leaseId); shutdownFidoAskpass(); }
});

test("authenticated askpass IPC rejects stale/forged leases and raw unauthenticated clients", async () => {
  class Socket extends EventEmitter {
    setEncoding() {}
    setTimeout() {}
    end(data) { this.reply = JSON.parse(data); this.emit("close"); }
    destroy() { this.destroyed = true; this.emit("close"); }
  }
  const api = require("./fidoAskpass.cjs");
  let prompts = 0;
  const sender = { id: 95, isDestroyed: () => false, send(channel, payload) {
    if (channel !== "netcatty:fido-prompt-request") return;
    if (payload.kind !== "pin") return;
    prompts++;
    queueMicrotask(() => fidoPromptHandler.handleResponse({ sender }, { requestId: payload.requestId, response: "synthetic-pin" }));
  } };
  const env = buildFidoAskpassEnv({ resolveWebContents: () => sender });
  const stale = buildFidoAskpassEnv({ resolveWebContents: () => sender });
  releaseFidoAskpassLease(stale.NETCATTY_FIDO_ASKPASS_LEASE);
  const valid = { type: "askpass", authToken: env.NETCATTY_FIDO_ASKPASS_TOKEN, leaseId: env.NETCATTY_FIDO_ASKPASS_LEASE, prompt: "Enter authenticator PIN" };
  const send = async (payload, platform, raw) => {
    const sock = new Socket();
    api.handleAskpassClient(sock, platform);
    sock.emit("data", raw ?? `${JSON.stringify(payload)}\n`);
    await new Promise(setImmediate);
    return sock.reply;
  };
  try {
    for (const platform of ["linux", "darwin", "win32"]) {
      for (const payload of [
        { ...valid, authToken: undefined }, { ...valid, authToken: "0".repeat(64) },
        { ...valid, leaseId: stale.NETCATTY_FIDO_ASKPASS_LEASE }, { ...valid, leaseId: "unknown" },
        { ...valid, type: "sk-helper", authToken: undefined },
      ]) assert.equal((await send(payload, platform)).ok, false);
      assert.equal((await send(null, platform, "x".repeat(17000))).error, "invalid_frame");
      const ack = await send({type: "sk-helper", authToken: valid.authToken}, platform);
      assert.equal(ack.ack, true);
    }
    assert.equal(prompts, 0);
    for (const platform of ["linux", "darwin", "win32"]) {
      assert.equal((await send(valid, platform)).response, "synthetic-pin");
    }
    assert.equal(prompts, 3);
  } finally { releaseFidoAskpassLease(env.NETCATTY_FIDO_ASKPASS_LEASE); shutdownFidoAskpass(); }
});

test("generated OpenSSH helper sends authenticated request and emits only returned PIN", () => {
  const vm = require("node:vm");
  const { FIDO_ASKPASS_SCRIPT } = require("./fidoAskpass.cjs");
  const client = new EventEmitter();
  client.setEncoding = () => {};
  client.end = () => {};
  let payload, output = "", exitCode = null;
  client.write = data => { payload = JSON.parse(data); };
  const fixtureToken = "a".repeat(64);
  const fakeProcess = {
    env: { NETCATTY_FIDO_ASKPASS_SOCK: "/fixture", NETCATTY_FIDO_ASKPASS_TOKEN: fixtureToken, NETCATTY_FIDO_ASKPASS_LEASE: "fixture-lease" },
    argv: ["node", "helper", "Enter PIN"],
    stdout: { write: value => { output += value; } },
    exit: code => { exitCode = code; },
  };
  vm.runInNewContext(FIDO_ASKPASS_SCRIPT, {
    require: name => name === "node:net" ? { createConnection: () => client } : {},
    process: fakeProcess, setTimeout() {},
  });
  client.emit("connect");
  assert.equal(payload.authToken, fixtureToken);
  assert.equal(payload.leaseId, "fixture-lease");
  assert.equal(payload.type, "askpass");
  client.emit("data", '{"ok":true,"response":"fixture-only"}\n');
  assert.equal(output, "fixture-only\n");
  assert.equal(exitCode, 0);
});
