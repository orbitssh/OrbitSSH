const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");

const { createExecCommandApi } = require("./execCommand.cjs");

function createHarness({ identitiesOnly, ...overrides }) {
  const preparedAgent = { kind: "system-agent" };
  const calls = {
    connectOptions: null,
    defaultKeyScans: 0,
    identityFileLoads: 0,
    inlineKeyLoads: 0,
    endCount: 0,
    authConfig: null,
    agentSocketChecks: 0,
  };

  class MockSSHClient extends EventEmitter {
    connect(options) {
      calls.connectOptions = options;
      queueMicrotask(() => this.emit("error", new Error("stop after options capture")));
    }

    end() {
      calls.endCount += 1;
    }

    exec() {}
  }

  const api = createExecCommandApi({
    SSHClient: MockSSHClient,
    NetcattyAgent: class {},
    randomUUID: () => "exec-test",
    console,
    setTimeout,
    clearTimeout,
    Error,
    prepareSystemSshAgentForAuth: async (payload) => {
      if (payload.useSshAgent !== true) return null;
      assert.equal(payload.useSshAgent, true);
      assert.equal(payload.identitiesOnly, identitiesOnly);
      return preparedAgent;
    },
    getAvailableAgentSocket: async () => {
      calls.agentSocketChecks += 1;
      return null;
    },
    findAllDefaultPrivateKeysFromHelper: async () => {
      calls.defaultKeyScans += 1;
      return [{ privateKey: "default-key" }];
    },
    preparePrivateKeyForAuth: async () => {
      calls.inlineKeyLoads += 1;
      return { privateKey: "inline-key" };
    },
    loadIdentityFileForAuth: async () => {
      calls.identityFileLoads += 1;
      return { privateKey: "identity-file-key" };
    },
    isPassphraseCancelledError: () => false,
    resolveSshConnectionTimeouts: () => ({
      tcpConnectTimeoutMs: 20000,
      authReadyTimeoutMs: 120000,
    }),
    buildAlgorithms: () => undefined,
    buildAuthHandler: (options) => {
      calls.authConfig = options;
      return { authHandler: ["agent"], agent: options.agent };
    },
    applyAuthToConnOpts: (connectOptions, authConfig) => {
      connectOptions.agent = authConfig.agent;
      connectOptions.authHandler = authConfig.authHandler;
    },
    createKeyboardInteractiveHandler: () => () => {},
    ...overrides,
  });

  return { api, calls, preparedAgent };
}

test("execCommand disables an unavailable optional agent before automatic fallback", async () => {
  const { api, calls } = createHarness({ identitiesOnly: false });

  await assert.rejects(
    () => api.execCommand(
      { sender: {} },
      {
        hostname: "example.test",
        username: "alice",
        command: "true",
        authMethod: "auto",
        password: "fallback-password",
        enableKeyboardInteractive: true,
        timeout: 10,
      },
    ),
    /stop after options capture/,
  );

  assert.equal(calls.agentSocketChecks, 1);
  assert.equal(calls.authConfig.sshAgentSocketOverride, null);
});

for (const identitiesOnly of [true, false]) {
  test(`execCommand uses the system agent without reading private keys (identitiesOnly=${identitiesOnly})`, async () => {
    const { api, calls, preparedAgent } = createHarness({ identitiesOnly });

    await assert.rejects(
      () => api.execCommand(
        { sender: {} },
        {
          hostname: "example.test",
          username: "alice",
          command: "true",
          privateKey: "encrypted-inline-key",
          identityFilePaths: ["/keys/encrypted-key"],
          useSshAgent: true,
          identitiesOnly,
          enableKeyboardInteractive: true,
          timeout: 10,
        },
      ),
      /stop after options capture/,
    );

    assert.equal(calls.inlineKeyLoads, 0);
    assert.equal(calls.identityFileLoads, 0);
    assert.equal(calls.defaultKeyScans, identitiesOnly ? 0 : 1);
    assert.equal(calls.authConfig.agent, preparedAgent);
    assert.deepEqual(calls.authConfig.defaultKeys, identitiesOnly ? [] : [{ privateKey: "default-key" }]);
    assert.equal(calls.connectOptions.agent, preparedAgent);
    assert.deepEqual(calls.connectOptions.authHandler, ["agent"]);
    assert.equal(calls.endCount, 1);
  });
}


for (const viaJump of [false, true]) {
  test(`key export uses only the configured ${viaJump ? "jump" : "proxy"} transport and closes it on target failure`, async () => {
    let destroyed = false;
    let hopEnded = false;
    let dial = 0;
    const socket = { destroy() { destroyed = true; } };
    const proxy = { type: "socks5", host: "proxy.test", port: 1080 };
    const { api, calls } = createHarness({
      identitiesOnly: false,
      createProxySocket: async (config, hostname, port) => {
        assert.equal(viaJump, false);
        assert.equal(config, proxy);
        assert.equal(hostname, "example.test");
        assert.equal(port, 22);
        dial += 1;
        return socket;
      },
      connectThroughChain: async (_event, options, jumpHosts, hostname, port) => {
        assert.equal(viaJump, true);
        assert.equal(options.verifyHostKeys, true);
        assert.equal(jumpHosts[0].verifyHostKeys, true);
        assert.equal(options._keyboardInteractiveScope, "external");
        assert.equal(options.proxy, proxy);
        assert.equal(hostname, "example.test");
        assert.equal(port, 22);
        dial += 1;
        const hop = { end() { hopEnded = true; } };
        options._connectionsRef.push(hop);
        return { socket, connections: options._connectionsRef };
      },
    });
    await assert.rejects(api.execCommand({ sender: {} }, {
      hostname: "example.test", username: "alice", password: "fixture", command: "true", proxy,
      ...(viaJump ? { jumpHosts: [{ hostname: "hop.test", verifyHostKeys: false }] } : {}),
    }), /stop after options capture/);
    assert.equal(dial, 1);
    assert.equal(calls.connectOptions.sock, socket);
    assert.equal(calls.connectOptions.host, undefined);
    assert.equal(calls.connectOptions.port, undefined);
    assert.equal(destroyed, true);
    assert.equal(hopEnded, viaJump);
  });
}

test("a broken configured route never falls back to a direct SSH dial", async () => {
  const { api, calls } = createHarness({ identitiesOnly: false, createProxySocket: async () => {
    throw new Error("configured proxy could not connect");
  } });
  const payload = { hostname: "example.test", username: "alice", password: "fixture", command: "true" };
  await assert.rejects(api.execCommand({ sender: {} }, { ...payload,
    proxy: { type: "socks5", host: "proxy.test", port: 1080 } }), /configured proxy could not connect/);
  await assert.rejects(api.execCommand({ sender: {} }, { ...payload,
    proxy: { type: "socks5", host: "proxy.test", port: 0 } }), /Invalid SSH proxy route/);
  assert.equal(calls.connectOptions, null);
});
