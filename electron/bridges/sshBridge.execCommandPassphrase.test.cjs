const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const Module = require("node:module");
const { describeHostKey, handleResponse } = require("./hostKeyVerifier.cjs");
const rawHostKey = Buffer.from("AAAAC3NzaC1lZDI1NTE5AAAAIAcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcH", "base64");
const trustedHostKey = { hostname: "example.test", port: 22, ...describeHostKey(rawHostKey) };

const passphraseHandler = require("./passphraseHandler.cjs");

function loadBridgeWithMockedSsh2(t, ClientClass) {
  const bridgePath = require.resolve("./sshBridge.cjs");
  const authHelperPath = require.resolve("./sshAuthHelper.cjs");
  const originalLoad = Module._load;
  let connectCount = 0;

  class MockSSHClient extends EventEmitter {
    connect() {
      connectCount += 1;
      this.emit("error", new Error("unexpected connect"));
    }

    end() {}

    exec() {}
  }

  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === "ssh2") {
      return {
        Client: ClientClass || MockSSHClient,
        utils: {
          parseKey: () => new Error("bad passphrase"),
        },
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  delete require.cache[bridgePath];
  delete require.cache[authHelperPath];
  const bridge = require("./sshBridge.cjs");

  t.after(() => {
    delete require.cache[bridgePath];
    delete require.cache[authHelperPath];
    Module._load = originalLoad;
  });

  return {
    bridge,
    getConnectCount: () => connectCount,
  };
}

class SuccessfulSshClient extends EventEmitter {
  constructor() {
    super();
    this.socketTimeouts = [];
    this._sock = { setTimeout: (value) => this.socketTimeouts.push(value) };
    SuccessfulSshClient.instances.push(this);
  }

  connect(options) {
    this.connectOptions = options;
    queueMicrotask(() => {
      this.emit("connect");
      assert.equal(typeof options.hostVerifier, "function");
      options.hostVerifier(rawHostKey, (ok) => {
        if (ok) this.emit("ready");
        else this.emit("error", new Error("host key rejected"));
      });
    });
  }

  exec(_command, callback) {
    this.commandExecuted = true;
    const stream = new EventEmitter();
    stream.stderr = new EventEmitter();
    callback(null, stream);
    queueMicrotask(() => stream.emit("close", 0));
  }

  end() {}
}
SuccessfulSshClient.instances = [];

function createEncryptedIdentityFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "netcatty-ssh-exec-"));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const keyPath = path.join(dir, "id_ed25519");
  fs.writeFileSync(
    keyPath,
    "-----BEGIN ENCRYPTED PRIVATE KEY-----\nabc\n-----END ENCRYPTED PRIVATE KEY-----\n",
    "utf8",
  );
  return keyPath;
}

test("execCommand stops when an identity file passphrase prompt is cancelled", async (t) => {
  const keyPath = createEncryptedIdentityFile(t);
  const originalRequestPassphrase = passphraseHandler.requestPassphrase;
  t.after(() => {
    passphraseHandler.requestPassphrase = originalRequestPassphrase;
  });
  passphraseHandler.requestPassphrase = async () => ({ cancelled: true });

  const { bridge, getConnectCount } = loadBridgeWithMockedSsh2(t);
  const ipcMain = {
    handlers: new Map(),
    handle(channel, handler) {
      this.handlers.set(channel, handler);
    },
    on() {},
  };
  bridge.registerHandlers(ipcMain);
  const execHandler = ipcMain.handlers.get("netcatty:ssh:exec");

  await assert.rejects(
    () => execHandler(
      {
        sender: {
          isDestroyed: () => false,
          send: () => {},
        },
      },
      {
        hostname: "example.test",
        username: "alice",
        command: "true",
        identityFilePaths: [keyPath],
        timeout: 100,
      },
    ),
    /Passphrase entry cancelled/,
  );
  assert.equal(getConnectCount(), 0);
});

test("execCommand applies separate host connection timeouts", async (t) => {
  SuccessfulSshClient.instances = [];
  const { bridge } = loadBridgeWithMockedSsh2(t, SuccessfulSshClient);
  const ipcMain = {
    handlers: new Map(),
    handle(channel, handler) {
      this.handlers.set(channel, handler);
    },
    on() {},
  };
  bridge.registerHandlers(ipcMain);

  const execHandler = ipcMain.handlers.get("netcatty:ssh:exec");
  const result = await execHandler(
    { sender: { isDestroyed: () => false, send: () => {} } },
    {
      hostname: "example.test",
      username: "alice",
      command: "true",
      timeout: 30_000,
      sshTcpConnectTimeoutMs: 45_000,
      sshAuthReadyTimeoutMs: 300_000,
      knownHosts: [trustedHostKey],
    },
  );

  const client = SuccessfulSshClient.instances[0];
  assert.equal(client.connectOptions.timeout, 45_000);
  assert.equal(client.connectOptions.readyTimeout, 0);
  assert.deepEqual(client.socketTimeouts, [0]);
  assert.equal(result.code, 0);
});


test("registered key-export IPC command does not execute until host key is confirmed", async (t) => {
  for (const accept of [false, true]) {
    await t.test(String(accept), async (child) => {
      SuccessfulSshClient.instances = [];
      const { bridge } = loadBridgeWithMockedSsh2(child, SuccessfulSshClient);
      const ipcMain = { handlers: new Map(), handle(name, handler) { this.handlers.set(name, handler); }, on() {} };
      bridge.registerHandlers(ipcMain);
      const requestEvents = [];
      const sender = { id: 99, isDestroyed: () => false, send(channel, payload) {
        if (channel === "netcatty:host-key:verify") {
          requestEvents.push(payload);
          assert.equal(SuccessfulSshClient.instances[0].commandExecuted, undefined);
          handleResponse({ sender }, { requestId: payload.requestId, accept });
        }
      } };
      const oldPin = { ...trustedHostKey, id: "old", publicKey: "SHA256:old", fingerprint: "old" };
      const pending = ipcMain.handlers.get("netcatty:ssh:exec")({ sender }, {
        hostname: "example.test", username: "alice", password: "fixture", command: "true",
        sessionId: "export-key:test", knownHosts: [oldPin], verifyHostKeys: false,
      });
      if (accept) assert.equal((await pending).code, 0);
      else await assert.rejects(pending, /host key rejected/);
      assert.equal(requestEvents.length, 1);
      assert.equal(requestEvents[0].status, "changed");
      assert.equal(Boolean(SuccessfulSshClient.instances[0].commandExecuted), accept);
    });
  }
});
