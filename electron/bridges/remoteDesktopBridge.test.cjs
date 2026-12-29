"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { WebSocket } = require("ws");
const rfb2 = require("rfb2");

const {
  VNC_S2C,
  VNC_C2S,
  attachVncSessionToWebSocket,
  buildPreferredVncSecurity,
  describeVncTransport,
  isAllowedLoopbackOrigin,
  createRemoteDesktopService,
  buildDefaultRdpFileContent,
  rewriteRdpFullAddress,
  setRdpPromptForCredentials,
  buildTermsRVTarget,
  buildSystemVncUrl,
  registerMainOsHandlers,
} = require("./remoteDesktopBridge.cjs");

function connectWsExpectReject(url, origin) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, origin !== undefined ? { headers: { Origin: origin } } : {});
    ws.once("open", () => {
      ws.close();
      reject(new Error("Expected WebSocket upgrade to be rejected, but it opened"));
    });
    ws.once("unexpected-response", (_req, res) => {
      resolve(res.statusCode);
    });
    ws.once("error", (err) => {
      if (err && /401|403|404/.test(String(err.message))) {
        const match = String(err.message).match(/(401|403|404)/);
        resolve(Number(match[1]));
      }
    });
  });
}

describe("remoteDesktopBridge loopback WS security (Origin + one-time 256-bit token)", () => {
  it("validates allowed Origin rules strictly", () => {
    assert.equal(isAllowedLoopbackOrigin("app://netcatty"), true);
    assert.equal(isAllowedLoopbackOrigin("http://localhost:5173"), true);
    assert.equal(isAllowedLoopbackOrigin("http://127.0.0.1:5173"), true);
    assert.equal(isAllowedLoopbackOrigin(""), false);
    assert.equal(isAllowedLoopbackOrigin(undefined), false);
    assert.equal(isAllowedLoopbackOrigin("null"), false);
    assert.equal(isAllowedLoopbackOrigin("https://evil.example.com"), false);
    assert.equal(isAllowedLoopbackOrigin("http://localhost.evil.com"), false);
    assert.equal(isAllowedLoopbackOrigin("http://localhost:5173", { allowDevOrigins: false }), false);
  });

  it("rejects missing Origin, untrusted Origin, invalid token, and token reuse", async () => {
    const service = createRemoteDesktopService({
      dial: async () => {
        throw new Error("should not dial during auth rejection test");
      },
    });
    try {
      const fakeEvent = { sender: { id: 101, isDestroyed: () => false, send: () => {} } };
      const started = await service.startSession(fakeEvent, {
        protocol: "vnc", allowInsecureVnc: true,
        hostname: "127.0.0.1",
        port: 5900,
      });

      assert.match(started.wsUrl, /^ws:\/\/127\.0\.0\.1:\d+\/rd\?sessionId=/);
      const parsed = new URL(started.wsUrl);
      const token = parsed.searchParams.get("token");
      assert.equal(token.length, 64); // 256-bit hex

      // 1. Missing Origin -> 403
      assert.equal(await connectWsExpectReject(started.wsUrl, undefined), 403);
      // 2. Evil Origin -> 403
      assert.equal(await connectWsExpectReject(started.wsUrl, "https://attacker.invalid"), 403);
      // 3. Valid Origin + wrong token -> 401 (also consumes token to prevent brute-force)
      const badTokenUrl = `ws://127.0.0.1:${started.port}/rd?sessionId=${encodeURIComponent(started.sessionId)}&token=${"0".repeat(64)}`;
      assert.equal(await connectWsExpectReject(badTokenUrl, "app://netcatty"), 401);
      // 4. Original token was burned after failed attempt -> 401
      assert.equal(await connectWsExpectReject(started.wsUrl, "app://netcatty"), 401);

      // 5. Start fresh session, open once with valid Origin + valid token, then verify reuse is 401
      const started2 = await service.startSession(fakeEvent, {
        protocol: "vnc", allowInsecureVnc: true,
        hostname: "127.0.0.1",
        port: 5900,
      });
      const ws = new WebSocket(started2.wsUrl, { headers: { Origin: "app://netcatty" } });
      await new Promise((resolve) => ws.once("open", resolve));
      // Replay of same one-time token must fail with 401
      assert.equal(await connectWsExpectReject(started2.wsUrl, "app://netcatty"), 401);
      ws.close();
    } finally {
      await service.stopAll();
    }
  });
});

describe("remoteDesktopBridge rfb2 binary framing against in-memory mock RFB server", () => {
  it("streams READY, RAW_RGBA, COPY_RECT, Tight JPEG passthrough, CURSOR, DESKTOP_SIZE, CLIPBOARD, BELL and handles client input", async () => {
    const serverEvents = {
      pointer: [],
      key: [],
      clipboard: [],
      updateRequests: 0,
    };

    // Minimal valid JPEG with SOI + SOF0 (4x4) + EOI so rfb2's jpegSize() validation passes
    const syntheticJpeg = Buffer.from([
      0xff, 0xd8,
      0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x04, 0x00, 0x04, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xd9,
    ]);
    // Tight JPEG encoding body: control byte 0x90 (JPEG) + compact length + raw JPEG bytes
    const tightJpegBody = Buffer.concat([
      Buffer.from([0x90, syntheticJpeg.length]),
      syntheticJpeg,
    ]);

    let serverConnRef = null;
    const mockRfbServer = rfb2.createServer(
      {
        width: 320,
        height: 240,
        name: "MockVncDesktop",
        password: "secret",
      },
      (conn) => {
        serverConnRef = conn;
        conn.on("pointer", (ev) => serverEvents.pointer.push(ev));
        conn.on("key", (ev) => serverEvents.key.push(ev));
        conn.on("clipboard", (text) => serverEvents.clipboard.push(text));
        conn.on("updateRequest", () => {
          serverEvents.updateRequests += 1;
          if (serverEvents.updateRequests === 1) {
            // Send 2x2 raw red pixels (BGRX: B=0, G=0, R=255, X=0)
            const rawPixels = Buffer.alloc(2 * 2 * 4);
            for (let i = 0; i < 4; i += 1) {
              rawPixels[i * 4 + 0] = 0;
              rawPixels[i * 4 + 1] = 0;
              rawPixels[i * 4 + 2] = 255;
              rawPixels[i * 4 + 3] = 0;
            }
            const cursorPixels = Buffer.alloc(2 * 2 * 4, 0xff);
            const cursorMask = Buffer.from([0xc0, 0xc0]);
            conn.sendUpdate([
              { type: "pixels", x: 10, y: 20, width: 2, height: 2, data: rawPixels },
              { type: "copy", x: 30, y: 40, width: 8, height: 8, src: { x: 1, y: 2 } },
              {
                type: "encoded",
                x: 50,
                y: 60,
                width: 4,
                height: 4,
                encoding: rfb2.encodings.tight,
                body: tightJpegBody,
              },
              { type: "cursor", x: 1, y: 1, width: 2, height: 2, data: cursorPixels, mask: cursorMask },
              { type: "desktopSize", width: 640, height: 480 },
            ]);
            conn.cutText("hello-from-vnc-server");
            conn.bell();
          }
        });
      },
    );

    await new Promise((resolve) => mockRfbServer.listen(0, "127.0.0.1", resolve));
    const rfbPort = mockRfbServer.address().port;

    const service = createRemoteDesktopService();
    try {
      const fakeEvent = { sender: { id: 202, isDestroyed: () => false, send: () => {} } };
      const started = await service.startSession(fakeEvent, {
        protocol: "vnc", allowInsecureVnc: true,
        hostname: "127.0.0.1",
        port: rfbPort,
        password: "secret",
      });

      const received = [];
      const ws = new WebSocket(started.wsUrl, { headers: { Origin: "app://netcatty" } });

      const allFramesPromise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for VNC frames; got opcodes: ${received.map((f) => f[0])}`)), 5000);
        ws.on("message", (data) => {
          const buf = Buffer.from(data);
          received.push(buf);
          const opcodes = new Set(received.map((b) => b[0]));
          if (
            opcodes.has(VNC_S2C.READY)
            && opcodes.has(VNC_S2C.RAW_RGBA)
            && opcodes.has(VNC_S2C.COPY_RECT)
            && opcodes.has(VNC_S2C.JPEG)
            && opcodes.has(VNC_S2C.CURSOR)
            && opcodes.has(VNC_S2C.DESKTOP_SIZE)
            && opcodes.has(VNC_S2C.CLIPBOARD)
            && opcodes.has(VNC_S2C.BELL)
          ) {
            clearTimeout(timer);
            resolve();
          }
        });
        ws.once("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });

      await allFramesPromise;

      const readyFrame = received.find((f) => f[0] === VNC_S2C.READY);
      const ready = JSON.parse(readyFrame.subarray(1).toString("utf8"));
      assert.equal(ready.width, 320);
      assert.equal(ready.height, 240);
      assert.equal(ready.name, "MockVncDesktop");

      const rawFrame = received.find((f) => f[0] === VNC_S2C.RAW_RGBA);
      assert.equal(rawFrame.readUInt16BE(1), 10);
      assert.equal(rawFrame.readUInt16BE(3), 20);
      assert.equal(rawFrame.readUInt16BE(5), 2);
      assert.equal(rawFrame.readUInt16BE(7), 2);
      // RGBA pixel 0 should be R=255, G=0, B=0, A=255
      assert.deepEqual([...rawFrame.subarray(9, 13)], [255, 0, 0, 255]);

      const copyFrame = received.find((f) => f[0] === VNC_S2C.COPY_RECT);
      assert.equal(copyFrame.readUInt16BE(1), 30);
      assert.equal(copyFrame.readUInt16BE(3), 40);
      assert.equal(copyFrame.readUInt16BE(5), 8);
      assert.equal(copyFrame.readUInt16BE(7), 8);
      assert.equal(copyFrame.readUInt16BE(9), 1);
      assert.equal(copyFrame.readUInt16BE(11), 2);

      const jpegFrame = received.find((f) => f[0] === VNC_S2C.JPEG);
      assert.equal(jpegFrame.readUInt16BE(1), 50);
      assert.equal(jpegFrame.readUInt16BE(3), 60);
      assert.deepEqual(jpegFrame.subarray(9), syntheticJpeg);

      const cursorFrame = received.find((f) => f[0] === VNC_S2C.CURSOR);
      assert.equal(cursorFrame.readUInt16BE(1), 1);
      assert.equal(cursorFrame.readUInt16BE(3), 1);
      assert.equal(cursorFrame.readUInt16BE(5), 2);
      assert.equal(cursorFrame.readUInt16BE(7), 2);
      assert.equal(cursorFrame.length, 9 + 2 * 2 * 4);

      const sizeFrame = received.find((f) => f[0] === VNC_S2C.DESKTOP_SIZE);
      assert.equal(sizeFrame.readUInt16BE(1), 640);
      assert.equal(sizeFrame.readUInt16BE(3), 480);

      const clipFrame = received.find((f) => f[0] === VNC_S2C.CLIPBOARD);
      assert.equal(clipFrame.subarray(1).toString("utf8"), "hello-from-vnc-server");

      // Send client -> server binary frames (pointer, key, clipboard)
      const ptrBuf = Buffer.alloc(6);
      ptrBuf[0] = VNC_C2S.POINTER;
      ptrBuf.writeUInt16BE(123, 1);
      ptrBuf.writeUInt16BE(234, 3);
      ptrBuf[5] = 1;
      ws.send(ptrBuf, { binary: true });

      const keyBuf = Buffer.alloc(6);
      keyBuf[0] = VNC_C2S.KEY;
      keyBuf.writeUInt32BE(0x0041, 1); // 'A'
      keyBuf[5] = 1;
      ws.send(keyBuf, { binary: true });

      ws.send(Buffer.concat([Buffer.from([VNC_C2S.CLIPBOARD]), Buffer.from("from-client")]), { binary: true });

      await new Promise((resolve, reject) => {
        const start = Date.now();
        const check = () => {
          if (serverEvents.pointer.length > 0 && serverEvents.key.length > 0 && serverEvents.clipboard.length > 0) {
            resolve();
            return;
          }
          if (Date.now() - start > 3000) {
            reject(new Error("Timed out waiting for client->server VNC input events"));
            return;
          }
          setTimeout(check, 20);
        };
        check();
      });

      assert.deepEqual(serverEvents.pointer[0], { x: 123, y: 234, buttons: 1 });
      assert.deepEqual(serverEvents.key[0], { keysym: 0x0041, down: true });
      assert.equal(serverEvents.clipboard[0], "from-client");

      ws.close();
      serverConnRef?.end?.();
    } finally {
      await service.stopAll();
      mockRfbServer.close();
    }
  });
});

describe("remoteDesktopBridge system client helpers", () => {
  it("generates .rdp content without plaintext passwords and rewrites full address for tunnels", () => {
    const content = buildDefaultRdpFileContent({
      host: "10.1.2.3",
      port: 33890,
      username: "alice|token-uuid",
      domain: "CORP",
      loadBalanceInfo: "tsv://MS Terminal Services Plugin.1.Desktop",
    });
    assert.match(content, /^full address:s:10\.1\.2\.3:33890/m);
    assert.ok(content.includes("\r\nuse redirection server name:i:1\r\n"));
    assert.match(content, /^username:s:alice\|token-uuid/m);
    assert.match(content, /^domain:s:CORP/m);
    assert.match(content, /^loadbalanceinfo:s:tsv:\/\//m);
    assert.doesNotMatch(content, /password/i);

    const rewritten = rewriteRdpFullAddress(content, "127.0.0.1", 54321);
    assert.match(rewritten, /^full address:s:127\.0\.0\.1:54321/m);
    assert.equal(rewritten, content.replace("full address:s:10.1.2.3:33890", "full address:s:127.0.0.1:54321"));
  });

  it("builds vnc:// URL safely without embedding passwords", () => {
    assert.equal(buildSystemVncUrl("10.0.0.5", 5901, "bob"), "vnc://bob@10.0.0.5:5901");
    assert.equal(buildSystemVncUrl("10.0.0.5", 5900, ""), "vnc://10.0.0.5:5900");
    assert.equal(buildSystemVncUrl("::1", 5900, ""), "vnc://[::1]:5900");
  });

  it("rewrites prompt for credentials in .rdp files without embedding passwords", () => {
    const content = buildDefaultRdpFileContent({
      host: "10.1.2.3",
      port: 3389,
      username: "admin",
    });
    assert.match(content, /^prompt for credentials:i:1\r?$/m);
    const autoLogin = setRdpPromptForCredentials(content, false);
    assert.match(autoLogin, /^prompt for credentials:i:0\r?$/m);
    assert.ok(autoLogin.includes("\r\nprompt for credentials:i:0\r\n"));
    const backToPrompt = setRdpPromptForCredentials(autoLogin, true);
    assert.match(backToPrompt, /^prompt for credentials:i:1\r?$/m);
  });

  it("builds TERMSRV targets for default, non-default, and tunneled ports", () => {
    assert.equal(buildTermsRVTarget("10.1.2.3", 3389), "TERMSRV/10.1.2.3");
    assert.equal(buildTermsRVTarget("10.1.2.3", 3390), "TERMSRV/10.1.2.3:3390");
    assert.equal(buildTermsRVTarget("127.0.0.1", 54321), "TERMSRV/127.0.0.1:54321");
  });
});

describe("remoteDesktopBridge Windows mstsc Credential Manager lifecycle", () => {
  function setupSystemClientHarness(overrides = {}) {
    const handlers = new Map();
    const writtenFiles = [];
    const openPathCalls = [];
    const openExternalCalls = [];
    const spawnCalls = [];
    const credCalls = { read: [], write: [], delete: [] };

    const fakeIpcMain = {
      handle: (channel, fn) => handlers.set(channel, fn),
    };
    const fakeFs = {
      statSync: (candidate) => {
        if (!overrides.linuxExecutables?.includes(candidate)) throw Object.assign(new Error("missing"),{code:"ENOENT"});
        return { isFile:()=>true, mode:0o100755 };
      },
      accessSync: (candidate) => {
        if (!overrides.linuxExecutables?.includes(candidate)) throw Object.assign(new Error("missing"),{code:"EACCES"});
      },
      promises: {
        writeFile: async (filePath, content, opts) => {
          writtenFiles.push({ filePath, content: String(content), opts });
        },
        open: async () => ({ write: async () => {}, close: async () => {} }),
        unlink: async () => {},
      },
    };
    const fakeTempDirBridge = {
      getTempFilePath: (name) => `C:\\Temp\\netcatty\\${name}`,
    };
    const fakeElectron = {
      shell: {
        openPath: async (filePath) => {
          openPathCalls.push(filePath);
          return "";
        },
        openExternal: async (url) => {
          openExternalCalls.push(url);
        },
      },
      screen: {
        getAllDisplays: () => [],
        getPrimaryDisplay: () => null,
      },
    };

    const defaultCredManager = {
      read: async (target) => {
        credCalls.read.push(target);
        return { ok: true, exists: false, existsDomain: false, existsGeneric: false };
      },
      write: async (entry) => {
        credCalls.write.push(entry);
        return { ok: true };
      },
      delete: async (target) => {
        credCalls.delete.push(target);
        return { ok: true, deleted: true };
      },
    };

    const spawnedChildren = [];
    const defaultSpawn = (cmd, args, opts) => {
      const child = new EventEmitter();
      child.pid = 4242 + spawnedChildren.length;
      child.unrefCalled = false;
      child.killCalled = false;
      child.unref = () => {
        child.unrefCalled = true;
      };
      child.kill = () => {
        child.killCalled = true;
      };
      spawnCalls.push({ cmd, args, opts, child });
      spawnedChildren.push(child);
      return child;
    };

    const registered = registerMainOsHandlers(fakeIpcMain, {
      electronModule: fakeElectron,
      tempDirBridge: fakeTempDirBridge,
      fsImpl: fakeFs,
      processImpl: { platform: "win32", env: { SystemRoot: "C:\\Windows" } },
      spawnImpl: overrides.spawnImpl ?? defaultSpawn,
      windowsCredentialManager: "windowsCredentialManager" in overrides
        ? overrides.windowsCredentialManager
        : defaultCredManager,
      ...overrides,
    });

    return {
      openSystemClient: handlers.get("netcatty:remote-desktop:open-system-client"),
      stopSystemTunnel: handlers.get("netcatty:remote-desktop:stop-system-tunnel"),
      cleanupMainOsResources: registered.cleanupMainOsResources,
      writtenFiles,
      openPathCalls,
      openExternalCalls,
      spawnCalls,
      spawnedChildren,
      credCalls,
    };
  }

  it("writes temporary TERMSRV credential, sets prompt i:0, spawns mstsc with only rdp path, and deletes on exit", async () => {
    const secret = "Vaulted!Rdp#Pass99";
    const h = setupSystemClientHarness();

    const rdpFromRenderer = "full address:s:10.0.0.5\r\nprompt for credentials:i:1\r\nusername:s:CORP\\alice\r\ndomain:s:CORP\r\n";
    const result = await h.openSystemClient({}, {
      protocol: "rdp",
      hostname: "10.0.0.5",
      port: 3389,
      username: "alice",
      domain: "CORP",
      password: secret,
      label: "WinServer",
      rdpContent: rdpFromRenderer,
    });

    assert.equal(result.ok, true);
    assert.deepEqual(h.credCalls.read, ["TERMSRV/10.0.0.5"]);
    assert.deepEqual(h.credCalls.write, [{
      target: "TERMSRV/10.0.0.5",
      username: "CORP\\alice",
      password: secret,
    }]);
    assert.deepEqual(h.credCalls.delete, []);
    assert.equal(h.openPathCalls.length, 0);

    // .rdp file has prompt i:0 and never contains the password
    assert.equal(h.writtenFiles.length, 1);
    assert.match(h.writtenFiles[0].content, /^prompt for credentials:i:0\r?$/m);
    assert.equal(h.writtenFiles[0].content.includes(secret), false);
    assert.equal(h.writtenFiles[0].opts.mode, 0o600);

    // mstsc spawned with SystemRoot path and ONLY the .rdp path; password not in args/env
    assert.equal(h.spawnCalls.length, 1);
    assert.equal(h.spawnCalls[0].cmd, "C:\\Windows\\System32\\mstsc.exe");
    assert.deepEqual(h.spawnCalls[0].args, [result.filePath]);
    assert.equal(h.spawnCalls[0].args.join(" ").includes(secret), false);
    assert.equal(JSON.stringify(h.spawnCalls[0].opts).includes(secret), false);
    assert.equal(h.spawnedChildren[0].unrefCalled, true);

    // After mstsc exits, delete only the target we created
    h.spawnedChildren[0].emit("exit", 0, null);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(h.credCalls.delete, ["TERMSRV/10.0.0.5"]);

    // Subsequent shutdown cleanup does not double-delete
    await h.cleanupMainOsResources();
    assert.deepEqual(h.credCalls.delete, ["TERMSRV/10.0.0.5"]);
  });

  it("refuses external proxy-only connections without silently dialing the original target", async () => {
    const h = setupSystemClientHarness();
    for (const protocol of ["rdp", "vnc"]) {
      const result = await h.openSystemClient({}, {
        protocol, hostname: "192.0.2.10",
        proxy: { type: "socks5", host: "127.0.0.1", port: 1080 },
      });
      assert.equal(result.ok, false);
      assert.match(result.error, /cannot use this proxy/);
    }
    assert.deepEqual(h.openExternalCalls, []);
    assert.deepEqual(h.openPathCalls, []);
    assert.deepEqual(h.spawnCalls, []);
    assert.deepEqual(h.writtenFiles, []);
    await h.cleanupMainOsResources();
  });

  it("stops a newly created SSH tunnel on launch failure and makes stop idempotent", async () => {
    const starts = [], stops = [];
    const h = setupSystemClientHarness({
      tempDirBridge: null,
      portForwardingBridge: {
        startPortForward: async (_event, payload) => {
          starts.push(payload.tunnelId);
          return { success: true, localPort: 54321 };
        },
        stopPortForward: async (_event, payload) => {
          stops.push(payload.tunnelId);
          return { success: true };
        },
      },
    });
    const result = await h.openSystemClient({}, {
      protocol: "rdp", hostname: "192.0.2.10",
      jumpHosts: [{ hostname: "jump.example", port: 22, username: "ops" }],
    });
    assert.equal(result.ok, false);
    assert.equal(result.tunnelId, null);
    assert.equal(starts.length, 1);
    assert.deepEqual(stops, starts);
    await h.cleanupMainOsResources();
    assert.deepEqual(stops, starts);
  });

  it("cleans up rejected external VNC launch and retains a retry handle when SSH stop fails", async () => {
    const starts = [], stops = [];
    let failStop = true;
    const h = setupSystemClientHarness({
      electronModule: { shell: { openExternal: async () => { throw new Error("launch denied"); } } },
      portForwardingBridge: {
        startPortForward: async (_event, payload) => {
          starts.push(payload.tunnelId);
          return { success: true, localPort: 54321 };
        },
        stopPortForward: async (_event, payload) => {
          stops.push(payload.tunnelId);
          return failStop ? { success: false, error: "temporary failure" } : { success: true };
        },
      },
    });
    const result = await h.openSystemClient({}, {
      protocol: "vnc", allowInsecureVnc: true, hostname: "192.0.2.10",
      jumpHosts: [{ hostname: "jump.example", port: 22, username: "ops" }],
    });
    assert.equal(result.ok, false);
    assert.equal(result.tunnelId, starts[0]);
    assert.deepEqual(stops, starts);
    failStop = false;
    assert.equal((await h.stopSystemTunnel({}, result.tunnelId)).ok, true);
    assert.deepEqual(stops, [starts[0], starts[0]]);
    assert.equal((await h.stopSystemTunnel({}, result.tunnelId)).ok, true);
    assert.equal(stops.length, 2);
    await h.cleanupMainOsResources();
  });

  it("uses unique TERMSRV/127.0.0.1:<ephemeralPort> target for tunneled RDP launches", async () => {
    const h = setupSystemClientHarness({
      portForwardingBridge: {
        startPortForward: async () => ({ success: true, localPort: 54321 }),
        stopPortForward: async () => ({ ok: true }),
      },
    });

    const result = await h.openSystemClient({}, {
      protocol: "rdp",
      hostname: "10.0.0.5",
      port: 3389,
      username: "alice",
      password: "tunnel-secret",
      jumpHosts: [{ hostname: "bastion.example.com", port: 22, username: "ops" }],
    });

    assert.equal(result.ok, true);
    assert.deepEqual(h.credCalls.read, ["TERMSRV/127.0.0.1:54321"]);
    assert.equal(h.credCalls.write[0].target, "TERMSRV/127.0.0.1:54321");
    assert.notEqual(h.credCalls.write[0].target, "TERMSRV/127.0.0.1");
    assert.match(h.writtenFiles[0].content, /^full address:s:127\.0\.0\.1:54321\r?$/m);
    assert.match(h.writtenFiles[0].content, /^prompt for credentials:i:0\r?$/m);

    await h.cleanupMainOsResources();
    assert.deepEqual(h.credCalls.delete, ["TERMSRV/127.0.0.1:54321"]);
  });

  it("does not overwrite or delete an existing DOMAIN TERMSRV credential, sets prompt i:0, and spawns mstsc", async () => {
    const credCalls = { read: [], write: [], delete: [] };
    const h = setupSystemClientHarness({
      windowsCredentialManager: {
        read: async (target) => {
          credCalls.read.push(target);
          return { ok: true, exists: true, existsDomain: true, existsGeneric: false };
        },
        write: async (entry) => {
          credCalls.write.push(entry);
          return { ok: true };
        },
        delete: async (target) => {
          credCalls.delete.push(target);
          return { ok: true, deleted: true };
        },
      },
    });

    const result = await h.openSystemClient({}, {
      protocol: "rdp",
      hostname: "10.0.0.5",
      port: 3389,
      username: "admin",
      password: "do-not-overwrite",
    });

    assert.equal(result.ok, true);
    assert.deepEqual(credCalls.read, ["TERMSRV/10.0.0.5"]);
    assert.deepEqual(credCalls.write, []);
    assert.deepEqual(credCalls.delete, []);
    assert.equal(h.spawnCalls.length, 1);
    assert.equal(h.spawnCalls[0].cmd, "C:\\Windows\\System32\\mstsc.exe");
    assert.deepEqual(h.spawnCalls[0].args, [result.filePath]);
    assert.equal(h.spawnCalls[0].args.join(" ").includes("do-not-overwrite"), false);
    assert.equal(JSON.stringify(h.spawnCalls[0].opts).includes("do-not-overwrite"), false);
    assert.equal(h.spawnedChildren[0].unrefCalled, true);
    assert.equal(h.openPathCalls.length, 0);
    assert.equal(h.writtenFiles.length, 1);
    assert.match(h.writtenFiles[0].content, /^prompt for credentials:i:0\r?$/m);
    assert.equal(h.writtenFiles[0].content.includes("do-not-overwrite"), false);

    // Exiting mstsc or shutting down must never delete the user's pre-existing DOMAIN credential.
    h.spawnedChildren[0].emit("exit", 0, null);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(credCalls.delete, []);

    await h.cleanupMainOsResources();
    assert.deepEqual(credCalls.delete, []);
  });

  it("falls back to shell.openPath with prompt i:0 without deleting an existing DOMAIN TERMSRV credential when mstsc spawn fails", async () => {
    const credCalls = { read: [], write: [], delete: [] };
    const h = setupSystemClientHarness({
      spawnImpl: () => {
        const child = new EventEmitter();
        child.pid = undefined;
        setImmediate(() => child.emit("error", Object.assign(new Error("ENOENT"), { code: "ENOENT" })));
        return child;
      },
      windowsCredentialManager: {
        read: async (target) => {
          credCalls.read.push(target);
          return { ok: true, exists: true, existsDomain: true, existsGeneric: false };
        },
        write: async (entry) => {
          credCalls.write.push(entry);
          return { ok: true };
        },
        delete: async (target) => {
          credCalls.delete.push(target);
          return { ok: true, deleted: true };
        },
      },
    });

    const result = await h.openSystemClient({}, {
      protocol: "rdp",
      hostname: "10.0.0.5",
      port: 3389,
      username: "admin",
      password: "do-not-overwrite",
    });

    assert.equal(result.ok, true);
    assert.deepEqual(credCalls.read, ["TERMSRV/10.0.0.5"]);
    assert.deepEqual(credCalls.write, []);
    assert.deepEqual(credCalls.delete, []);
    assert.equal(h.openPathCalls.length, 1);
    assert.equal(h.openPathCalls[0], result.filePath);
    assert.equal(h.writtenFiles.length, 1);
    assert.match(h.writtenFiles[0].content, /^prompt for credentials:i:0\r?$/m);
    assert.equal(h.writtenFiles[0].content.includes("do-not-overwrite"), false);

    await h.cleanupMainOsResources();
    assert.deepEqual(credCalls.delete, []);
  });

  it("writes DOMAIN TERMSRV credential when only a pre-existing GENERIC entry exists and preserves the GENERIC entry on delete", async () => {
    const secret = "Vaulted!GenericLeftoverPass";
    const credCalls = { read: [], write: [], delete: [] };
    const h = setupSystemClientHarness({
      windowsCredentialManager: {
        read: async (target) => {
          credCalls.read.push(target);
          return { ok: true, exists: true, existsDomain: false, existsGeneric: true };
        },
        write: async (entry) => {
          credCalls.write.push(entry);
          return { ok: true };
        },
        delete: async (target, opts) => {
          credCalls.delete.push({ target, opts });
          return { ok: true, deleted: true };
        },
      },
    });

    const result = await h.openSystemClient({}, {
      protocol: "rdp",
      hostname: "10.0.0.5",
      port: 3389,
      username: "alice",
      domain: "CORP",
      password: secret,
    });

    assert.equal(result.ok, true);
    assert.deepEqual(credCalls.read, ["TERMSRV/10.0.0.5"]);
    assert.deepEqual(credCalls.write, [{
      target: "TERMSRV/10.0.0.5",
      username: "CORP\\alice",
      password: secret,
    }]);
    assert.deepEqual(credCalls.delete, []);
    assert.equal(h.openPathCalls.length, 0);
    assert.equal(h.spawnCalls.length, 1);
    assert.deepEqual(h.spawnCalls[0].args, [result.filePath]);
    assert.match(h.writtenFiles[0].content, /^prompt for credentials:i:0\r?$/m);
    assert.equal(h.writtenFiles[0].content.includes(secret), false);

    // On mstsc exit, delete only the DOMAIN entry we created; do not delete the pre-existing GENERIC entry.
    h.spawnedChildren[0].emit("exit", 0, null);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(credCalls.delete, [{ target: "TERMSRV/10.0.0.5", opts: { domainOnly: true } }]);

    await h.cleanupMainOsResources();
    assert.deepEqual(credCalls.delete, [{ target: "TERMSRV/10.0.0.5", opts: { domainOnly: true } }]);
  });

  it("cleanupMainOsResources deletes credentials we created even if mstsc has not exited, without killing mstsc", async () => {
    const h = setupSystemClientHarness();

    const result = await h.openSystemClient({}, {
      protocol: "rdp",
      hostname: "10.0.0.9",
      port: 3390,
      username: "admin",
      password: "still-running-secret",
    });

    assert.equal(result.ok, true);
    assert.deepEqual(h.credCalls.delete, []);

    await h.cleanupMainOsResources();
    assert.deepEqual(h.credCalls.delete, ["TERMSRV/10.0.0.9:3390"]);
    assert.equal(h.spawnedChildren[0].killCalled, false);
  });

  it("deletes created credential and falls back to shell.openPath with i:1 when mstsc spawn fails", async () => {
    const h = setupSystemClientHarness({
      spawnImpl: () => {
        const child = new EventEmitter();
        child.pid = undefined;
        setImmediate(() => child.emit("error", Object.assign(new Error("ENOENT"), { code: "ENOENT" })));
        return child;
      },
    });

    const result = await h.openSystemClient({}, {
      protocol: "rdp",
      hostname: "10.0.0.8",
      port: 3389,
      username: "admin",
      password: "spawn-fail-secret",
    });

    assert.equal(result.ok, true);
    assert.deepEqual(h.credCalls.write.map((c) => c.target), ["TERMSRV/10.0.0.8"]);
    assert.deepEqual(h.credCalls.delete, ["TERMSRV/10.0.0.8"]);
    assert.equal(h.openPathCalls.length, 1);
    assert.equal(h.writtenFiles.length, 2);
    assert.match(h.writtenFiles[0].content, /^prompt for credentials:i:0\r?$/m);
    assert.match(h.writtenFiles[1].content, /^prompt for credentials:i:1\r?$/m);
    assert.equal(h.writtenFiles[1].content.includes("spawn-fail-secret"), false);
  });

  it("falls back honestly with prompt i:1 on CredRead error, CredWrite failure, missing password, and non-Windows", async () => {
    // 1. CredRead unexpected error
    const readErrCalls = { read: 0, write: 0, delete: 0 };
    const hReadErr = setupSystemClientHarness({
      windowsCredentialManager: {
        read: async () => { readErrCalls.read += 1; return { ok: false, exists: false, errorCode: 5 }; },
        write: async () => { readErrCalls.write += 1; return { ok: true }; },
        delete: async () => { readErrCalls.delete += 1; return { ok: true }; },
      },
    });
    const resReadErr = await hReadErr.openSystemClient({}, {
      protocol: "rdp",
      hostname: "10.0.0.10",
      port: 3389,
      username: "admin",
      password: "secret",
    });
    assert.equal(resReadErr.ok, true);
    assert.deepEqual(readErrCalls, { read: 1, write: 0, delete: 0 });
    assert.match(hReadErr.writtenFiles[0].content, /^prompt for credentials:i:1\r?$/m);
    assert.equal(hReadErr.openPathCalls.length, 1);

    // 2. CredWrite failure
    const writeErrCalls = { read: 0, write: 0, delete: 0 };
    const hWriteErr = setupSystemClientHarness({
      windowsCredentialManager: {
        read: async () => { writeErrCalls.read += 1; return { ok: true, exists: false }; },
        write: async () => { writeErrCalls.write += 1; return { ok: false, errorCode: 87 }; },
        delete: async () => { writeErrCalls.delete += 1; return { ok: true }; },
      },
    });
    const resWriteErr = await hWriteErr.openSystemClient({}, {
      protocol: "rdp",
      hostname: "10.0.0.11",
      port: 3389,
      username: "admin",
      password: "secret",
    });
    assert.equal(resWriteErr.ok, true);
    assert.deepEqual(writeErrCalls, { read: 1, write: 1, delete: 0 });
    assert.match(hWriteErr.writtenFiles[0].content, /^prompt for credentials:i:1\r?$/m);
    assert.equal(hWriteErr.openPathCalls.length, 1);
    await hWriteErr.cleanupMainOsResources();
    assert.equal(writeErrCalls.delete, 0);

    // 3. No password
    const hNoPass = setupSystemClientHarness();
    const resNoPass = await hNoPass.openSystemClient({}, {
      protocol: "rdp",
      hostname: "10.0.0.12",
      port: 3389,
      username: "admin",
    });
    assert.equal(resNoPass.ok, true);
    assert.deepEqual(hNoPass.credCalls, { read: [], write: [], delete: [] });
    assert.match(hNoPass.writtenFiles[0].content, /^prompt for credentials:i:1\r?$/m);
    assert.equal(hNoPass.openPathCalls.length, 1);

    // 4. Non-Windows (darwin)
    const hMac = setupSystemClientHarness({
      processImpl: { platform: "darwin", env: {} },
    });
    const resMac = await hMac.openSystemClient({}, {
      protocol: "rdp",
      hostname: "10.0.0.13",
      port: 3389,
      username: "admin",
      password: "mac-secret-never-written",
    });
    assert.equal(resMac.ok, true);
    assert.deepEqual(hMac.credCalls, { read: [], write: [], delete: [] });
    assert.match(hMac.writtenFiles[0].content, /^prompt for credentials:i:1\r?$/m);
    assert.equal(hMac.writtenFiles[0].content.includes("mac-secret-never-written"), false);
    assert.equal(hMac.openPathCalls.length, 1);

    // 5. VNC never uses Credential Manager and never embeds password in URL
    const hVnc = setupSystemClientHarness();
    const resVnc = await hVnc.openSystemClient({}, {
      protocol: "vnc", allowInsecureVnc: true,
      hostname: "10.0.0.14",
      port: 5901,
      username: "bob",
      password: "vnc-secret-never-in-url",
    });
    assert.equal(resVnc.ok, true);
    assert.equal(resVnc.url, "vnc://bob@10.0.0.14:5901");
    assert.equal(resVnc.url.includes("vnc-secret"), false);
    assert.deepEqual(hVnc.credCalls, { read: [], write: [], delete: [] });
  });

  it("retries Credential Manager delete on shutdown if mstsc-exit delete failed", async () => {
    let deleteAttempts = 0;
    const credCalls = { read: [], write: [], delete: [] };
    const h = setupSystemClientHarness({
      windowsCredentialManager: {
        read: async (target) => {
          credCalls.read.push(target);
          return { ok: true, exists: false };
        },
        write: async (entry) => {
          credCalls.write.push(entry);
          return { ok: true };
        },
        delete: async (target) => {
          credCalls.delete.push(target);
          deleteAttempts += 1;
          if (deleteAttempts === 1) {
            return { ok: false, errorCode: 5 };
          }
          return { ok: true, deleted: true };
        },
      },
    });

    const result = await h.openSystemClient({}, {
      protocol: "rdp",
      hostname: "10.0.0.20",
      port: 3389,
      username: "admin",
      password: "retry-delete-secret",
    });
    assert.equal(result.ok, true);
    h.spawnedChildren[0].emit("exit", 0, null);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(credCalls.delete, ["TERMSRV/10.0.0.20"]);

    await h.cleanupMainOsResources();
    assert.deepEqual(credCalls.delete, ["TERMSRV/10.0.0.20", "TERMSRV/10.0.0.20"]);
  });

  it("preserves supplied .rdp prompt setting on non-Windows platforms", async () => {
    const supplied = "full address:s:10.0.0.21\r\nprompt for credentials:i:0\r\nusername:s:admin\r\n";
    const hMac = setupSystemClientHarness({
      processImpl: { platform: "darwin", env: {} },
    });
    const resMac = await hMac.openSystemClient({}, {
      protocol: "rdp",
      hostname: "10.0.0.21",
      port: 3389,
      username: "admin",
      password: "darwin-secret",
      rdpContent: supplied,
    });
    assert.equal(resMac.ok, true);
    assert.deepEqual(hMac.credCalls, { read: [], write: [], delete: [] });
    assert.equal(hMac.writtenFiles[0].content, supplied);
    assert.match(hMac.writtenFiles[0].content, /^prompt for credentials:i:0\r?$/m);
    assert.equal(hMac.writtenFiles[0].content.includes("darwin-secret"), false);
    assert.equal(hMac.openPathCalls.length, 1);

    const hLinux = setupSystemClientHarness({
      processImpl: { platform: "linux", env: {DISPLAY:":0",PATH:"/usr/bin"} },
      linuxExecutables:["/usr/bin/remmina"],
    });
    const resLinux = await hLinux.openSystemClient({}, {
      protocol: "rdp",
      hostname: "10.0.0.21",
      port: 3389,
      username: "admin",
      password: "linux-secret",
      rdpContent: supplied,
    });
    assert.equal(resLinux.ok, true);
    assert.equal(hLinux.writtenFiles[0].content, supplied);
    assert.equal(hLinux.writtenFiles[0].content.includes("linux-secret"), false);
    assert.equal(hLinux.spawnCalls[0].cmd,"/usr/bin/remmina");
    assert.deepEqual(hLinux.spawnCalls[0].args,["-c",resLinux.filePath]);
    assert.equal(hLinux.openPathCalls.length,0);
  });

  it("selects an interactive Linux FreeRDP client for X11 and Wayland without passing passwords", async()=>{
    for (const [display,clients,expected] of [
      [{DISPLAY:":0"},["/usr/bin/xfreerdp3","/usr/bin/xterm"],["/usr/bin/xterm","-e","/usr/bin/xfreerdp3"]],
      [{WAYLAND_DISPLAY:"wayland-0"},["/usr/bin/wlfreerdp3","/usr/bin/gnome-terminal"],["/usr/bin/gnome-terminal","--wait","--","/usr/bin/wlfreerdp3"]],
    ]) {
      const h=setupSystemClientHarness({processImpl:{platform:"linux",env:{...display,PATH:"/usr/bin"}},linuxExecutables:clients});
      const result=await h.openSystemClient({}, {protocol:"rdp",hostname:"server.example",port:3390,username:"alice",password:"fixture-secret"});
      assert.equal(result.ok,true);
      const {cmd,args}=h.spawnCalls[0];
      assert.deepEqual([cmd,...args.slice(0,-1)],expected);
      assert.equal(args.at(-1),result.filePath);
      assert.equal(h.writtenFiles[0].content.includes("fixture-secret"),false);
      assert.equal(JSON.stringify(h.spawnCalls[0].args).includes("fixture-secret"),false);
      assert.equal(h.openPathCalls.length,0);
    }
  });

  it("tracks native tunnel lifetimes and rewrites both RDP endpoint fields", async()=>{
    for(const platform of ["win32","linux"]) {
      const stopped=[];
      const h=setupSystemClientHarness({processImpl:{platform,env:{DISPLAY:":0",PATH:"/usr/bin",SystemRoot:"C:\\Windows"}},
        linuxExecutables:["/usr/bin/xfreerdp3","/usr/bin/xterm"],
        portForwardingBridge:{startPortForward:async()=>({success:true,localPort:44991}),
          stopPortForward:async(_event,{tunnelId})=>{stopped.push(tunnelId);return {ok:true};}}});
      const result=await h.openSystemClient({sender:{id:9}},{protocol:"rdp",hostname:"server.example",port:3390,
        jumpHosts:[{hostname:"gateway.example"}],rdpContent:"full address:s:server.example:3390\r\nserver port:i:3390\r\n"});
      assert.equal(result.ok,true);
      assert.match(h.writtenFiles[0].content,/full address:s:127\.0\.0\.1:44991/);
      assert.match(h.writtenFiles[0].content,/server port:i:44991/);
      assert.equal(h.openPathCalls.length,0);
      h.spawnedChildren[0].emit("exit",0,null);
      await new Promise(resolve=>setImmediate(resolve));
      assert.deepEqual(stopped,[result.tunnelId]);
    }
  });

  it("rejects unknown Linux clients and mismatching/unsupported RDP content without falling back to arbitrary handlers",async()=>{
    const h=setupSystemClientHarness({processImpl:{platform:"linux",env:{DISPLAY:":0",PATH:"/usr/bin"}}});
    assert.equal((await h.openSystemClient({}, {protocol:"rdp",hostname:"server.example"})).ok,false);
    assert.equal((await h.openSystemClient({}, {protocol:"vnc",hostname:"server.example"})).ok,false);
    assert.equal(h.openPathCalls.length,0);assert.equal(h.openExternalCalls.length,0);
    const supported=setupSystemClientHarness({processImpl:{platform:"linux",env:{DISPLAY:":0",PATH:"/usr/bin"}},linuxExecutables:["/usr/bin/remmina"]});
    for(const content of ["full address:s:other.example:3389\n", "full address:s:server.example:3389\nunsupported:i:1\n", "full address:s:server.example:3389\ninvalid-line\n"]) {
      assert.equal((await supported.openSystemClient({}, {protocol:"rdp",hostname:"server.example",rdpContent:content})).ok,false);
    }
    assert.equal(supported.spawnCalls.length,0);
  });

  it("Linux TigerVNC uses a real port, honors disabled clipboard and never inherits a password",async()=>{
    const h=setupSystemClientHarness({processImpl:{platform:"linux",env:{DISPLAY:":0",PATH:"/usr/bin",VNC_PASSWORD:"unrelated-secret"}},linuxExecutables:["/usr/bin/xtigervncviewer","/usr/bin/remmina"]});
    const result=await h.openSystemClient({}, {protocol:"vnc",hostname:"[::1]",port:5905,username:"alice",password:"fixture-secret",clipboardSync:false});
    assert.equal(result.ok,true);
    const {cmd,args,opts}=h.spawnCalls[0];
    assert.equal(cmd,"/usr/bin/xtigervncviewer");
    assert.deepEqual(args,["-AcceptClipboard=0","-SendClipboard=0","[::1]::5905"]);
    assert.equal(opts.env.VNC_USERNAME,"alice");
    assert.equal(opts.env.VNC_PASSWORD,undefined);
    assert.equal(h.openExternalCalls.length,0);
  });

  it("rejects malformed external destinations and explicit alternate RDP routes for every desktop OS",async()=>{
    for(const platform of ["win32","darwin","linux"]) {
      let started=0;
      const h=setupSystemClientHarness({processImpl:{platform,env:{}},portForwardingBridge:{startPortForward:async()=>{started++;return {success:true,localPort:44000};}}});
      assert.equal((await h.openSystemClient({}, {protocol:"vnc",hostname:"server.example@other.example",port:5900})).ok,false);
      assert.equal((await h.openSystemClient({}, {protocol:"rdp",hostname:"server.example",port:70000})).ok,false);
      assert.equal((await h.openSystemClient({}, {protocol:"rdp",hostname:"server.example",jumpHosts:[{hostname:"gateway.example"}],
        rdpContent:"full address:s:server.example\r\nalternate full address:s:other.example\r\n"})).ok,false);
      assert.equal(started,0);
      assert.equal(h.spawnCalls.length,0);
    }
  });

  function createStatefulCredManager(initial = {}) {
    const domainStore = new Map();
    const genericStore = new Map();
    const calls = { read: [], write: [], delete: [] };
    const norm = (target) => String(target || "").toLowerCase();

    for (const [target, entry] of Object.entries(initial.domain || {})) {
      domainStore.set(norm(target), entry);
    }
    for (const [target, entry] of Object.entries(initial.generic || {})) {
      genericStore.set(norm(target), entry);
    }

    const manager = {
      read: async (target) => {
        calls.read.push(target);
        if (typeof initial.onRead === "function") {
          await initial.onRead(target);
        }
        const key = norm(target);
        const existsDomain = domainStore.has(key);
        const existsGeneric = genericStore.has(key);
        return {
          ok: true,
          exists: existsDomain || existsGeneric,
          existsDomain,
          existsGeneric,
        };
      },
      write: async (entry) => {
        calls.write.push(entry);
        if (typeof initial.onWrite === "function") {
          await initial.onWrite(entry);
        }
        domainStore.set(norm(entry.target), {
          target: entry.target,
          username: entry.username,
          password: entry.password,
        });
        return { ok: true };
      },
      delete: async (target, opts) => {
        calls.delete.push({ target, opts });
        if (typeof initial.onDelete === "function") {
          const override = await initial.onDelete(target, opts);
          if (override) return override;
        }
        const key = norm(target);
        const deletedDomain = domainStore.delete(key);
        const deletedGeneric = opts?.domainOnly === true ? false : genericStore.delete(key);
        return { ok: true, deleted: deletedDomain || deletedGeneric };
      },
    };

    return { manager, domainStore, genericStore, calls };
  }

  it("retains a shared app-owned DOMAIN credential across overlapping same-host launches until all mstsc processes exit", async () => {
    const cred = createStatefulCredManager({
      generic: { "TERMSRV/10.0.0.30": { username: "legacy" } },
    });
    const h = setupSystemClientHarness({
      windowsCredentialManager: cred.manager,
    });

    const payload = {
      protocol: "rdp",
      hostname: "10.0.0.30",
      port: 3389,
      username: "alice",
      domain: "CORP",
      password: "shared-secret-value",
    };

    const first = await h.openSystemClient({}, payload);
    const second = await h.openSystemClient({}, payload);

    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(cred.calls.write.length, 1);
    assert.equal(h.spawnCalls.length, 2);
    assert.equal(h.openPathCalls.length, 0);
    assert.match(h.writtenFiles[0].content, /^prompt for credentials:i:0\r?$/m);
    assert.match(h.writtenFiles[1].content, /^prompt for credentials:i:0\r?$/m);
    assert.equal(cred.domainStore.has("termsrv/10.0.0.30"), true);

    // Exiting the first mstsc must NOT delete the shared credential while the second is still running.
    h.spawnedChildren[0].emit("exit", 0, null);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(cred.calls.delete.length, 0);
    assert.equal(cred.domainStore.has("termsrv/10.0.0.30"), true);

    // Exiting the second mstsc releases the last consumer lease and deletes the DOMAIN credential only.
    h.spawnedChildren[1].emit("exit", 0, null);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(cred.calls.delete, [{ target: "TERMSRV/10.0.0.30", opts: { domainOnly: true } }]);
    assert.equal(cred.domainStore.has("termsrv/10.0.0.30"), false);
    assert.equal(cred.genericStore.has("termsrv/10.0.0.30"), true);

    // Shutdown must not double-delete.
    await h.cleanupMainOsResources();
    assert.equal(cred.calls.delete.length, 1);
  });

  it("matches overlapping app-owned targets case-insensitively like Windows Credential Manager", async () => {
    const cred = createStatefulCredManager();
    const h = setupSystemClientHarness({
      windowsCredentialManager: cred.manager,
    });

    const first = await h.openSystemClient({}, {
      protocol: "rdp",
      hostname: "WIN-APP01.CORP.LOCAL",
      port: 3389,
      username: "alice",
      password: "case-secret",
    });
    const second = await h.openSystemClient({}, {
      protocol: "rdp",
      hostname: "win-app01.corp.local",
      port: 3389,
      username: "alice",
      password: "case-secret",
    });

    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(cred.calls.write.length, 1);
    assert.equal(h.spawnCalls.length, 2);

    h.spawnedChildren[0].emit("exit", 0, null);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(cred.calls.delete.length, 0);

    h.spawnedChildren[1].emit("exit", 0, null);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(cred.calls.delete.length, 1);
    assert.equal(cred.calls.delete[0].target, "TERMSRV/WIN-APP01.CORP.LOCAL");
    assert.equal(cred.domainStore.size, 0);
  });

  it("falls back to prompt i:1 without reusing or overwriting an active app-owned credential when credentials differ", async () => {
    const cred = createStatefulCredManager();
    const h = setupSystemClientHarness({
      windowsCredentialManager: cred.manager,
    });

    const first = await h.openSystemClient({}, {
      protocol: "rdp",
      hostname: "jms.corp.local",
      port: 3389,
      username: "alice|token-1",
      password: "password-one",
    });
    assert.equal(first.ok, true);
    assert.equal(cred.calls.write.length, 1);
    assert.equal(h.spawnCalls.length, 1);

    // Different user on same target while first mstsc is active.
    const secondDifferentUser = await h.openSystemClient({}, {
      protocol: "rdp",
      hostname: "jms.corp.local",
      port: 3389,
      username: "alice|token-2",
      password: "password-one",
    });
    assert.equal(secondDifferentUser.ok, true);

    // Same user, different password on same target while first mstsc is active.
    const thirdDifferentPass = await h.openSystemClient({}, {
      protocol: "rdp",
      hostname: "jms.corp.local",
      port: 3389,
      username: "alice|token-1",
      password: "password-two",
    });
    assert.equal(thirdDifferentPass.ok, true);

    // Neither launch overwrote the active credential or spawned mstsc with i:0.
    assert.equal(cred.calls.write.length, 1);
    assert.equal(cred.domainStore.get("termsrv/jms.corp.local").username, "alice|token-1");
    assert.equal(cred.domainStore.get("termsrv/jms.corp.local").password, "password-one");
    assert.equal(h.spawnCalls.length, 1);
    assert.equal(h.openPathCalls.length, 2);
    assert.match(h.writtenFiles[1].content, /^prompt for credentials:i:1\r?$/m);
    assert.match(h.writtenFiles[2].content, /^prompt for credentials:i:1\r?$/m);

    // First mstsc exits and cleans up its credential cleanly.
    h.spawnedChildren[0].emit("exit", 0, null);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(cred.calls.delete.length, 1);
    assert.equal(cred.domainStore.size, 0);
  });

  it("serializes concurrent launches and prevents an in-flight mstsc-exit delete from clobbering a new launch", async () => {
    let releaseFirstDelete;
    let deleteStarted;
    const firstDeleteStartedPromise = new Promise((resolve) => { deleteStarted = resolve; });
    let delayNextDelete = false;

    const cred = createStatefulCredManager({
      onRead: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      },
      onDelete: async () => {
        if (delayNextDelete) {
          delayNextDelete = false;
          deleteStarted();
          await new Promise((resolve) => { releaseFirstDelete = resolve; });
        }
        return null;
      },
    });
    const h = setupSystemClientHarness({
      windowsCredentialManager: cred.manager,
    });

    const payloadA = {
      protocol: "rdp",
      hostname: "10.0.0.31",
      port: 3389,
      username: "alice",
      password: "secret-a",
    };

    // Part 1: Two simultaneous launches for the same target serialize cleanly (single CredWrite).
    const [res1, res2] = await Promise.all([
      h.openSystemClient({}, payloadA),
      h.openSystemClient({}, payloadA),
    ]);
    assert.equal(res1.ok, true);
    assert.equal(res2.ok, true);
    assert.equal(cred.calls.write.length, 1);
    assert.equal(h.spawnCalls.length, 2);

    // Exit first -> still held by second.
    h.spawnedChildren[0].emit("exit", 0, null);
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(cred.calls.delete.length, 0);

    // Part 2: Exit second with a slow in-flight delete, and immediately start Launch #3 with new credentials.
    delayNextDelete = true;
    h.spawnedChildren[1].emit("exit", 0, null);
    await firstDeleteStartedPromise;

    const launch3Promise = h.openSystemClient({}, {
      protocol: "rdp",
      hostname: "10.0.0.31",
      port: 3389,
      username: "bob",
      password: "secret-b",
    });

    // Release the slow delete from Launch #2; Launch #3 must run AFTER it and keep its fresh credential.
    releaseFirstDelete();
    const res3 = await launch3Promise;
    assert.equal(res3.ok, true);
    assert.equal(cred.calls.write.length, 2);
    assert.equal(cred.domainStore.has("termsrv/10.0.0.31"), true);
    assert.equal(cred.domainStore.get("termsrv/10.0.0.31").username, "bob");
    assert.equal(cred.domainStore.get("termsrv/10.0.0.31").password, "secret-b");
    assert.match(h.writtenFiles[2].content, /^prompt for credentials:i:0\r?$/m);

    // Exiting Launch #3 deletes its credential cleanly.
    h.spawnedChildren[2].emit("exit", 0, null);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(cred.domainStore.size, 0);
  });

  it("does not delete a shared app-owned credential if a second overlapping launch fails to spawn mstsc", async () => {
    const cred = createStatefulCredManager();
    let spawnAttempt = 0;
    const children = [];
    const h = setupSystemClientHarness({
      windowsCredentialManager: cred.manager,
      spawnImpl: () => {
        spawnAttempt += 1;
        const child = new EventEmitter();
        child.unref = () => {};
        child.kill = () => {};
        children.push(child);
        if (spawnAttempt === 1) {
          child.pid = 7001;
        } else {
          child.pid = undefined;
          setImmediate(() => child.emit("error", Object.assign(new Error("ENOENT"), { code: "ENOENT" })));
        }
        return child;
      },
    });

    const payload = {
      protocol: "rdp",
      hostname: "10.0.0.32",
      port: 3389,
      username: "alice",
      password: "overlap-spawn-fail",
    };

    const first = await h.openSystemClient({}, payload);
    assert.equal(first.ok, true);
    assert.equal(cred.domainStore.has("termsrv/10.0.0.32"), true);

    const second = await h.openSystemClient({}, payload);
    assert.equal(second.ok, true);
    // Second launch fell back to shell.openPath with i:1, WITHOUT deleting first launch's credential.
    assert.equal(h.openPathCalls.length, 1);
    assert.match(h.writtenFiles[2].content, /^prompt for credentials:i:1\r?$/m);
    assert.equal(cred.calls.delete.length, 0);
    assert.equal(cred.domainStore.has("termsrv/10.0.0.32"), true);

    // First launch still cleans up on exit.
    children[0].emit("exit", 0, null);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(cred.calls.delete.length, 1);
    assert.equal(cred.domainStore.size, 0);
  });

  it("overwrites a stale failed-delete app-owned entry on new launch and re-writes if externally removed", async () => {
    let failFirstDelete = true;
    const cred = createStatefulCredManager({
      onDelete: async () => {
        if (failFirstDelete) {
          failFirstDelete = false;
          return { ok: false, errorCode: 5 };
        }
        return null;
      },
    });
    const h = setupSystemClientHarness({
      windowsCredentialManager: cred.manager,
    });

    const first = await h.openSystemClient({}, {
      protocol: "rdp",
      hostname: "10.0.0.33",
      port: 3389,
      username: "alice",
      password: "stale-password",
    });
    assert.equal(first.ok, true);

    // First mstsc exits, but delete fails -> stale app-owned entry remains with 0 consumers.
    h.spawnedChildren[0].emit("exit", 0, null);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(cred.domainStore.has("termsrv/10.0.0.33"), true);

    // Launch #2 arrives with DIFFERENT credentials; since 0 active consumers remain, overwrite succeeds.
    const second = await h.openSystemClient({}, {
      protocol: "rdp",
      hostname: "10.0.0.33",
      port: 3389,
      username: "bob",
      password: "fresh-password",
    });
    assert.equal(second.ok, true);
    assert.equal(cred.calls.write.length, 2);
    assert.equal(cred.domainStore.get("termsrv/10.0.0.33").username, "bob");
    assert.equal(cred.domainStore.get("termsrv/10.0.0.33").password, "fresh-password");
    assert.match(h.writtenFiles[1].content, /^prompt for credentials:i:0\r?$/m);

    // Simulate external deletion of the CredMan entry while mstsc #2 is running.
    cred.domainStore.delete("termsrv/10.0.0.33");
    const third = await h.openSystemClient({}, {
      protocol: "rdp",
      hostname: "10.0.0.33",
      port: 3389,
      username: "bob",
      password: "fresh-password",
    });
    assert.equal(third.ok, true);
    assert.equal(cred.calls.write.length, 3);
    assert.equal(cred.domainStore.has("termsrv/10.0.0.33"), true);

    // App shutdown deletes the shared credential once without killing running mstsc processes.
    await h.cleanupMainOsResources();
    assert.equal(cred.domainStore.size, 0);
    assert.equal(h.spawnedChildren[1].killCalled, false);
    assert.equal(h.spawnedChildren[2].killCalled, false);

    // Late exits after shutdown do not trigger extra deletes.
    const deletesAfterShutdown = cred.calls.delete.length;
    h.spawnedChildren[1].emit("exit", 0, null);
    h.spawnedChildren[2].emit("exit", 0, null);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(cred.calls.delete.length, deletesAfterShutdown);
  });
});

describe("remoteDesktopBridge VNC Fence RTT, stats IPC, and RDPDR OS handler wiring", () => {
  it("measures VNC Fence RTT and RX/TX bandwidth via netcatty:remote-desktop:stats and cleans up timers on close", async () => {
    let fenceRequestsSent = 0;
    const fakeRfb2 = {
      encodings: rfb2.encodings,
      jpegQuality: rfb2.jpegQuality,
      compressionLevel: rfb2.compressionLevel,
      defaultSecurity: rfb2.defaultSecurity,
      securityName: () => "VNCAuth",
      toRgba: (_pf, data) => data,
      createConnection: () => {
        const client = new EventEmitter();
        client.width = 640;
        client.height = 480;
        client.name = "FenceTestDesktop";
        client.securityType = 2;
        client.closed = false;
        client.autoUpdate = false;
        client.pixelFormat = {};
        client.colorMap = null;
        client.supports = {
          fence: true,
          extendedDesktopSize: false,
          unicodeClipboard: false,
          extendedClipboard: false,
          qemuExtendedKeyEvent: false,
          continuousUpdates: false,
        };
        client.fence = (_flags, payload) => {
          fenceRequestsSent += 1;
          const copy = Buffer.from(payload);
          setTimeout(() => {
            if (!client.closed) {
              client.emit("fence", { flags: 0, payload: copy });
            }
          }, 15);
        };
        client.requestUpdate = () => {
          setTimeout(() => {
            if (!client.closed) {
              client.emit("rect", {
                type: "pixels",
                x: 0,
                y: 0,
                width: 16,
                height: 16,
                data: Buffer.alloc(16 * 16 * 4, 0xaa),
              });
            }
          }, 5);
        };
        client.pointerEvent = () => {};
        client.keyEvent = () => {};
        client.destroy = () => {
          if (client.closed) return;
          client.closed = true;
          client.emit("close");
        };
        setImmediate(() => client.emit("connect"));
        return client;
      },
    };

    const statsEvents = [];
    const fakeEvent = {
      sender: {
        id: 303,
        isDestroyed: () => false,
        send: (channel, payload) => {
          if (channel === "netcatty:remote-desktop:stats") {
            statsEvents.push(payload);
          }
        },
      },
    };

    const service = createRemoteDesktopService({
      rfb2Module: fakeRfb2,
      dial: async () => ({
        stream: new EventEmitter(),
        serverAddr: "127.0.0.1:5900",
        cleanup: () => {},
      }),
      statsIntervalMs: 80,
      fenceIntervalMs: 90,
    });

    try {
      const started = await service.startSession(fakeEvent, {
        protocol: "vnc", allowInsecureVnc: true,
        hostname: "127.0.0.1",
        port: 5900,
      });

      const ws = new WebSocket(started.wsUrl, { headers: { Origin: "app://netcatty" } });
      await new Promise((resolve) => ws.once("open", resolve));

      // Send client pointer bytes to populate txBytes
      const ptrBuf = Buffer.alloc(6);
      ptrBuf[0] = VNC_C2S.POINTER;
      ptrBuf.writeUInt16BE(50, 1);
      ptrBuf.writeUInt16BE(60, 3);
      ptrBuf[5] = 1;
      ws.send(ptrBuf, { binary: true });

      await new Promise((resolve) => setTimeout(resolve, 260));

      ws.close();
      await new Promise((resolve) => setTimeout(resolve, 60));

      const countAfterClose = statsEvents.length;
      assert.ok(fenceRequestsSent >= 2, `Expected >= 2 VNC Fence probes, got ${fenceRequestsSent}`);
      assert.ok(countAfterClose >= 2, `Expected >= 2 VNC stats IPC events, got ${countAfterClose}`);

      const last = statsEvents[statsEvents.length - 1];
      assert.equal(last.sessionId, started.sessionId);
      assert.equal(last.protocol, "vnc");
      assert.equal(typeof last.rttMs, "number");
      assert.ok(last.rttMs >= 1, `Expected measured Fence RTT >= 1ms, got ${last.rttMs}`);
      assert.ok(last.totalRxBytes >= 16 * 16 * 4);
      assert.ok(last.totalTxBytes >= 6);
      assert.equal(typeof last.ts, "number");

      // Verify timers stopped after disconnect
      await new Promise((resolve) => setTimeout(resolve, 180));
      assert.equal(statsEvents.length, countAfterClose);
    } finally {
      await service.stopAll();
    }
  });

  it("registers RDPDR and get-local-displays IPC channels in registerMainOsHandlers", async () => {
    const handlers = new Map();
    const fakeIpcMain = {
      handle: (channel, fn) => handlers.set(channel, fn),
    };
    const res = registerMainOsHandlers(fakeIpcMain, {
      electronModule: {
        screen: {
          getAllDisplays: () => [],
          getPrimaryDisplay: () => null,
        },
      },
    });
    assert.ok(handlers.has("netcatty:remote-desktop:rdpdr:pick-folder"));
    assert.ok(handlers.has("netcatty:remote-desktop:rdpdr:register-drives"));
    assert.ok(handlers.has("netcatty:remote-desktop:rdpdr:op"));
    assert.ok(handlers.has("netcatty:remote-desktop:rdpdr:cleanup"));
    assert.ok(handlers.has("netcatty:remote-desktop:get-local-displays"));
    await res.cleanupMainOsResources();
  });

  it("emits VNC_S2C.CAPABILITIES on late server capability updates and handles live SET_ENCODINGS, SET_READ_ONLY, and XVP", async () => {
    const calls = {
      setEncodings: [],
      resizes: [],
      xvpOps: [],
      continuousUpdates: [],
    };
    let activeClient = null;
    const fakeRfb2 = {
      encodings: rfb2.encodings,
      jpegQuality: rfb2.jpegQuality,
      compressionLevel: rfb2.compressionLevel,
      defaultSecurity: rfb2.defaultSecurity,
      securityName: () => "VeNCrypt",
      toRgba: (_pf, data) => data,
      createConnection: () => {
        const client = new EventEmitter();
        activeClient = client;
        client.width = 800;
        client.height = 600;
        client.name = "CapTestDesktop";
        client.securityType = 19;
        client.closed = false;
        client.autoUpdate = false;
        client.pixelFormat = {};
        client.colorMap = null;
        client.supports = {
          fence: false,
          extendedDesktopSize: false,
          unicodeClipboard: false,
          extendedClipboard: false,
          qemuExtendedKeyEvent: false,
          continuousUpdates: false,
          xvp: false,
        };
        client.setEncodings = (enc) => calls.setEncodings.push(enc);
        client.setDesktopSize = async (w, h) => { calls.resizes.push([w, h]); };
        client.xvp = (action) => calls.xvpOps.push(action);
        client.enableContinuousUpdates = (enable) => calls.continuousUpdates.push(enable);
        client.requestUpdate = () => {};
        client.pointerEvent = () => {};
        client.keyEvent = () => {};
        client.destroy = () => {
          if (client.closed) return;
          client.closed = true;
          client.emit("close");
        };
        setImmediate(() => {
          client.emit("connect");
          // Simulate server announcing capabilities AFTER initial connect
          setTimeout(() => {
            if (client.closed) return;
            client.supports.extendedDesktopSize = true;
            client.supports.qemuExtendedKeyEvent = true;
            client.supports.continuousUpdates = true;
            client.supports.xvp = true;
            client.emit("update", []);
          }, 25);
        });
        return client;
      },
    };

    const fakeEvent = { sender: { id: 404, isDestroyed: () => false, send: () => {} } };
    const service = createRemoteDesktopService({
      rfb2Module: fakeRfb2,
      dial: async () => ({
        stream: new EventEmitter(),
        serverAddr: "127.0.0.1:5900",
        cleanup: () => {},
      }),
    });

    try {
      const started = await service.startSession(fakeEvent, {
        protocol: "vnc", allowInsecureVnc: true,
        hostname: "127.0.0.1",
        port: 5900,
      });

      const ws = new WebSocket(started.wsUrl, { headers: { Origin: "app://netcatty" } });
      const capPayload = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for VNC_S2C.CAPABILITIES")), 3000);
        ws.on("message", (data) => {
          const buf = Buffer.from(data);
          if (buf[0] === VNC_S2C.CAPABILITIES) {
            clearTimeout(timer);
            resolve(JSON.parse(buf.subarray(1).toString("utf8")));
          }
        });
      });

      assert.equal(capPayload.supports.extendedDesktopSize, true);
      assert.equal(capPayload.supports.qemuExtendedKeyEvent, true);
      assert.equal(capPayload.supports.xvp, true);
      assert.deepEqual(calls.continuousUpdates, [true]);

      // Live quality switch via SET_ENCODINGS ("lossless")
      ws.send(Buffer.concat([Buffer.from([VNC_C2S.SET_ENCODINGS]), Buffer.from("lossless")]), { binary: true });

      // Toggle read-only ON, then attempt RESIZE (must be blocked)
      ws.send(Buffer.from([VNC_C2S.SET_READ_ONLY, 1]), { binary: true });
      const blockedResize = Buffer.alloc(5);
      blockedResize[0] = VNC_C2S.RESIZE;
      blockedResize.writeUInt16BE(1280, 1);
      blockedResize.writeUInt16BE(720, 3);
      ws.send(blockedResize, { binary: true });

      // Toggle read-only OFF, then send RESIZE and XVP reboot
      ws.send(Buffer.from([VNC_C2S.SET_READ_ONLY, 0]), { binary: true });
      const allowedResize = Buffer.alloc(5);
      allowedResize[0] = VNC_C2S.RESIZE;
      allowedResize.writeUInt16BE(1440, 1);
      allowedResize.writeUInt16BE(900, 3);
      ws.send(allowedResize, { binary: true });
      ws.send(Buffer.concat([Buffer.from([VNC_C2S.XVP]), Buffer.from("reboot")]), { binary: true });

      await new Promise((resolve) => setTimeout(resolve, 60));

      assert.equal(calls.setEncodings.length, 1);
      assert.deepEqual(calls.resizes, [[1440, 900]]);
      assert.deepEqual(calls.xvpOps, ["reboot"]);

      ws.close();
      activeClient?.destroy();
    } finally {
      await service.stopAll();
    }
  });

  it("buildPreferredVncSecurity filters anonymous-DH VeNCrypt subtypes when BoringSSL disallows aNULL while preferring X509/RA2 over plaintext", () => {
    const boringOrder = buildPreferredVncSecurity(rfb2, false, { allowAnonymousDh: false, allowInsecureVnc: true });
    const S = rfb2.security;
    assert.equal(boringOrder.includes(S.TLSNone), false);
    assert.equal(boringOrder.includes(S.TLSVnc), false);
    assert.equal(boringOrder.includes(S.TLSPlain), false);
    assert.equal(boringOrder.includes(S.X509Vnc), true);
    assert.ok(boringOrder.indexOf(S.X509Vnc) < boringOrder.indexOf(S.VNC));

    const opensslOrder = buildPreferredVncSecurity(rfb2, false, { allowAnonymousDh: true, allowInsecureVnc: true });
    assert.equal(opensslOrder.includes(S.TLSVnc), true);
    assert.ok(opensslOrder.indexOf(S.TLSVnc) < opensslOrder.indexOf(S.VNC));
  });
});

describe("remoteDesktopBridge VNC ContinuousUpdates autoUpdate guard (#4740)", () => {
  function createFakeVncRfb2(overrides = {}) {
    const state = {
      client: null,
      updateRequests: [],
      continuousUpdatesCalls: [],
      setEncodingsCalls: [],
    };
    const fakeRfb2 = {
      encodings: rfb2.encodings,
      jpegQuality: rfb2.jpegQuality,
      compressionLevel: rfb2.compressionLevel,
      defaultSecurity: rfb2.defaultSecurity,
      securityName: () => "VNCAuth",
      toRgba: (_pf, data) => data,
      createConnection: () => {
        const client = new EventEmitter();
        state.client = client;
        client.width = 800;
        client.height = 600;
        client.name = "ContinuousUpdatesTestDesktop";
        client.securityType = 2;
        client.closed = false;
        client.autoUpdate = false;
        client.pixelFormat = {};
        client.colorMap = null;
        client.supports = {
          fence: false,
          extendedDesktopSize: false,
          unicodeClipboard: false,
          extendedClipboard: false,
          qemuExtendedKeyEvent: false,
          continuousUpdates: false,
          xvp: false,
          ...(overrides.supports || {}),
        };
        client.enableContinuousUpdates = (enable, x, y, w, h) => {
          state.continuousUpdatesCalls.push({ enable, x, y, w, h });
          if (typeof overrides.onEnableContinuousUpdates === "function") {
            overrides.onEnableContinuousUpdates(enable, x, y, w, h);
          }
        };
        client.requestUpdate = (incremental) => {
          state.updateRequests.push(incremental);
        };
        client.setEncodings = (enc) => {
          state.setEncodingsCalls.push(enc);
        };
        client.pointerEvent = () => {};
        client.keyEvent = () => {};
        client.destroy = () => {
          if (client.closed) return;
          client.closed = true;
          client.emit("close");
        };
        setImmediate(() => {
          if (!client.closed) client.emit("connect");
        });
        return client;
      },
    };
    return { fakeRfb2, state };
  }

  function createFakeWs() {
    const ws = new EventEmitter();
    ws.readyState = 1;
    ws.bufferedAmount = 0;
    ws.sent = [];
    ws.send = (buf) => {
      ws.sent.push(Buffer.from(buf));
    };
    ws.close = () => {
      if (ws.readyState === 3) return;
      ws.readyState = 3;
      ws.emit("close");
    };
    return ws;
  }

  it("disables autoUpdate when ContinuousUpdates is enabled and blocks incremental FBURs while allowing full refreshes", async () => {
    const { fakeRfb2, state } = createFakeVncRfb2();
    const fakeEvent = { sender: { id: 501, isDestroyed: () => false, send: () => {} } };
    const service = createRemoteDesktopService({
      rfb2Module: fakeRfb2,
      dial: async () => ({
        stream: new EventEmitter(),
        serverAddr: "127.0.0.1:5900",
        cleanup: () => {},
      }),
    });

    try {
      const started = await service.startSession(fakeEvent, {
        protocol: "vnc", allowInsecureVnc: true,
        hostname: "127.0.0.1",
        port: 5900,
      });

      const ws = new WebSocket(started.wsUrl, { headers: { Origin: "app://netcatty" } });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for READY")), 3000);
        ws.on("message", (data) => {
          const buf = Buffer.from(data);
          if (buf[0] === VNC_S2C.READY) {
            clearTimeout(timer);
            resolve();
          }
        });
      });

      assert.equal(state.client.autoUpdate, true);
      assert.deepEqual(state.updateRequests, [false]);

      // Server advertises ContinuousUpdates via initial EndOfContinuousUpdates
      state.client.supports.continuousUpdates = true;
      state.client.emit("endOfContinuousUpdates");

      assert.equal(state.continuousUpdatesCalls.length, 1);
      assert.deepEqual(state.continuousUpdatesCalls[0], { enable: true, x: 0, y: 0, w: 800, h: 600 });
      assert.equal(state.client.autoUpdate, false);
      assert.deepEqual(state.updateRequests, [false]);

      // Subsequent updates must keep autoUpdate off and not emit incremental FBURs
      state.client.emit("update", []);
      assert.equal(state.client.autoUpdate, false);
      assert.deepEqual(state.updateRequests, [false]);

      // Pause and resume (binary and JSON) must not re-enable autoUpdate or send incremental FBURs
      ws.send(Buffer.from([VNC_C2S.PAUSE, 1]), { binary: true });
      ws.send(Buffer.from([VNC_C2S.PAUSE, 0]), { binary: true });
      ws.send(JSON.stringify({ type: "pause", paused: true }));
      ws.send(JSON.stringify({ type: "pause", paused: false }));

      // Incremental refresh requests must be ignored while CU is on
      ws.send(Buffer.from([VNC_C2S.REFRESH, 1]), { binary: true });
      ws.send(JSON.stringify({ type: "refresh", incremental: true }));

      // Full refreshes (incremental=0) and SET_ENCODINGS remain allowed
      ws.send(Buffer.from([VNC_C2S.REFRESH, 0]), { binary: true });
      ws.send(Buffer.concat([Buffer.from([VNC_C2S.SET_ENCODINGS]), Buffer.from("high")]), { binary: true });

      await new Promise((resolve) => setTimeout(resolve, 60));

      assert.equal(state.client.autoUpdate, false);
      assert.equal(state.updateRequests.includes(true), false);
      assert.deepEqual(state.updateRequests, [false, false, false]);
      assert.equal(state.setEncodingsCalls.length, 1);

      ws.close();
      state.client.destroy();
    } finally {
      await service.stopAll();
    }
  });

  it("does not re-enable autoUpdate or send incremental FBUR on backpressure resume while ContinuousUpdates is on", async () => {
    const { fakeRfb2, state } = createFakeVncRfb2();
    const ws = createFakeWs();
    const sessionPromise = attachVncSessionToWebSocket({
      ws,
      config: { hostname: "127.0.0.1", port: 5900, allowInsecureVnc: true },
      dial: async () => ({
        stream: new EventEmitter(),
        serverAddr: "127.0.0.1:5900",
        cleanup: () => {},
      }),
      rfb2Module: fakeRfb2,
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(state.client.autoUpdate, true);
    assert.deepEqual(state.updateRequests, [false]);

    // Enable CU
    state.client.supports.continuousUpdates = true;
    state.client.emit("update", []);
    assert.equal(state.continuousUpdatesCalls.length, 1);
    assert.equal(state.client.autoUpdate, false);

    // Trigger WebSocket backpressure above 8 MiB high-water mark, then drain
    ws.bufferedAmount = 9 * 1024 * 1024;
    state.client.emit("rect", {
      type: "jpeg",
      x: 0,
      y: 0,
      width: 4,
      height: 4,
      jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
    });
    ws.bufferedAmount = 0;

    await new Promise((resolve) => setTimeout(resolve, 130));

    assert.equal(state.client.autoUpdate, false);
    assert.deepEqual(state.updateRequests, [false]);

    ws.close();
    await sessionPromise;
  });

  it("keeps existing autoUpdate and backpressure resume behavior when server never advertises ContinuousUpdates", async () => {
    const { fakeRfb2, state } = createFakeVncRfb2();
    const ws = createFakeWs();
    const sessionPromise = attachVncSessionToWebSocket({
      ws,
      config: { hostname: "127.0.0.1", port: 5900, allowInsecureVnc: true },
      dial: async () => ({
        stream: new EventEmitter(),
        serverAddr: "127.0.0.1:5900",
        cleanup: () => {},
      }),
      rfb2Module: fakeRfb2,
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(state.client.autoUpdate, true);
    assert.deepEqual(state.updateRequests, [false]);
    assert.equal(state.continuousUpdatesCalls.length, 0);

    // Backpressure pause -> drain -> resumes autoUpdate + incremental FBUR
    ws.bufferedAmount = 9 * 1024 * 1024;
    state.client.emit("rect", {
      type: "jpeg",
      x: 0,
      y: 0,
      width: 4,
      height: 4,
      jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
    });
    assert.equal(state.client.autoUpdate, false);

    ws.bufferedAmount = 0;
    await new Promise((resolve) => setTimeout(resolve, 130));
    assert.equal(state.client.autoUpdate, true);
    assert.deepEqual(state.updateRequests, [false, true]);

    // Pause / resume without CU still toggles autoUpdate and issues incremental FBUR on resume
    ws.emit("message", Buffer.from([VNC_C2S.PAUSE, 1]), true);
    assert.equal(state.client.autoUpdate, false);
    ws.emit("message", Buffer.from([VNC_C2S.PAUSE, 0]), true);
    assert.equal(state.client.autoUpdate, true);
    assert.deepEqual(state.updateRequests, [false, true, true]);

    ws.close();
    await sessionPromise;
  });

  it("restores autoUpdate on endOfContinuousUpdates unless paused, and leaves autoUpdate unchanged if enableContinuousUpdates throws", async () => {
    // 1. Throwing enableContinuousUpdates leaves autoUpdate true
    const throwing = createFakeVncRfb2({
      onEnableContinuousUpdates: () => {
        throw new Error("CU rejected");
      },
    });
    const ws1 = createFakeWs();
    const session1 = attachVncSessionToWebSocket({
      ws: ws1,
      config: { hostname: "127.0.0.1", port: 5900, allowInsecureVnc: true },
      dial: async () => ({
        stream: new EventEmitter(),
        serverAddr: "127.0.0.1:5900",
        cleanup: () => {},
      }),
      rfb2Module: throwing.fakeRfb2,
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    throwing.state.client.supports.continuousUpdates = true;
    throwing.state.client.emit("update", []);
    assert.equal(throwing.state.client.autoUpdate, true);
    assert.deepEqual(throwing.state.updateRequests, [false]);
    ws1.close();
    await session1;

    // 2. endOfContinuousUpdates restores autoUpdate + requestUpdate(true) when not paused,
    //    and respects user pause when paused
    const { fakeRfb2, state } = createFakeVncRfb2();
    const ws2 = createFakeWs();
    const session2 = attachVncSessionToWebSocket({
      ws: ws2,
      config: { hostname: "127.0.0.1", port: 5900, allowInsecureVnc: true },
      dial: async () => ({
        stream: new EventEmitter(),
        serverAddr: "127.0.0.1:5900",
        cleanup: () => {},
      }),
      rfb2Module: fakeRfb2,
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    state.client.supports.continuousUpdates = true;
    state.client.emit("update", []);
    assert.equal(state.client.autoUpdate, false);
    assert.deepEqual(state.updateRequests, [false]);

    // Server ends CU while active and unpaused -> restores autoUpdate=true + requestUpdate(true)
    state.client.emit("endOfContinuousUpdates");
    assert.equal(state.client.autoUpdate, true);
    assert.deepEqual(state.updateRequests, [false, true]);

    // Re-enable CU on next update, then user pauses before server ends CU
    state.client.emit("update", []);
    assert.equal(state.client.autoUpdate, false);

    ws2.emit("message", Buffer.from([VNC_C2S.PAUSE, 1]), true);
    state.client.emit("endOfContinuousUpdates");
    assert.equal(state.client.autoUpdate, false);
    assert.deepEqual(state.updateRequests, [false, true]);

    // User resumes after CU ended -> restores autoUpdate=true + requestUpdate(true)
    ws2.emit("message", Buffer.from([VNC_C2S.PAUSE, 0]), true);
    assert.equal(state.client.autoUpdate, true);
    assert.deepEqual(state.updateRequests, [false, true, true]);

    ws2.close();
    await session2;
  });
});

describe('remote clipboard file atomic saves', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');

  for (const scenario of ['abort', 'mismatch', 'rename-failure', 'shutdown', 'success', 'empty']) {
    it(scenario + ' leaves an intact destination and no partial file', async () => {
      const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'orbit-rdp-save-'));
      const target = path.join(dir, 'existing.txt');
      await fs.promises.writeFile(target, 'original');
      const handlers = new Map();
      const fsImpl = scenario === 'rename-failure'
        ? { ...fs, promises: { ...fs.promises, rename: async () => { throw new Error('rename denied'); } } }
        : fs;
      const bridge = registerMainOsHandlers({ handle: (key, handler) => handlers.set(key, handler) }, {
        electronModule: { dialog: { showSaveDialog: async () => ({ canceled: false, filePath: target }) } },
        fsImpl,
      });
      const save = handlers.get('netcatty:remote-desktop:save-clipboard-file');
      try {
        const start = await save({}, { action: 'begin', fileName: 'existing.txt' });
        assert.equal(start.ok, true);
        const streamId = start.streamId;
        assert.equal(await fs.promises.readFile(target, 'utf8'), 'original');
        if (scenario !== 'empty') {
          assert.equal((await save({}, { action: 'chunk', streamId, data: Uint8Array.from([97]) })).bytesWritten, 1);
          assert.equal((await save({}, { action: 'chunk', streamId, data: Uint8Array.from([98, 99]) })).bytesWritten, 3);
        }
        assert.equal(await fs.promises.readFile(target, 'utf8'), 'original');
        if (scenario === 'abort') {
          assert.equal((await save({}, { action: 'abort', streamId })).ok, true);
        } else if (scenario === 'shutdown') {
          await bridge.cleanupMainOsResources();
        } else {
          const expectedBytes = scenario === 'empty' ? 0 : scenario === 'mismatch' ? 4 : 3;
          const result = await save({}, { action: 'finish', streamId, expectedBytes });
          assert.equal(result.ok, ['success', 'empty'].includes(scenario));
        }
        assert.equal(await fs.promises.readFile(target, 'utf8'), scenario === 'success' ? 'abc' : scenario === 'empty' ? '' : 'original');
        assert.deepEqual(await fs.promises.readdir(dir), ['existing.txt']);
      } finally {
        await bridge.cleanupMainOsResources();
        await fs.promises.rm(dir, { recursive: true, force: true });
      }
    });
  }
});

describe('remote screenshot one-shot atomic saves', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  for (const scenario of ['success', 'write-failure', 'rename-failure']) {
    it(scenario + ' preserves the old destination unless replacement completes', async () => {
      const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'orbit-rdp-shot-'));
      const target = path.join(dir, 'existing.png');
      await fs.promises.writeFile(target, 'original');
      const fsImpl = {
        ...fs,
        promises: {
          ...fs.promises,
          open: async (...args) => {
            const handle = await fs.promises.open(...args);
            if (scenario === 'write-failure') {
              return {
                close: () => handle.close(),
                writeFile: async () => {
                  await handle.writeFile('partial');
                  throw new Error('disk full');
                },
              };
            }
            return handle;
          },
          rename: async (...args) => {
            assert.equal(await fs.promises.readFile(target, 'utf8'), 'original');
            if (scenario === 'rename-failure') throw new Error('rename denied');
            return fs.promises.rename(...args);
          },
        },
      };
      const handlers = new Map();
      const bridge = registerMainOsHandlers({ handle: (key, handler) => handlers.set(key, handler) }, {
        electronModule: { dialog: { showSaveDialog: async () => ({ canceled: false, filePath: target }) } },
        fsImpl,
      });
      try {
        const save = handlers.get('netcatty:remote-desktop:save-clipboard-file');
        const result = await save({}, { action: 'oneshot', fileName: 'existing.png', data: Uint8Array.from([97,98,99]) });
        assert.equal(result.ok, scenario === 'success');
        if (result.ok) assert.equal(result.bytesWritten, 3);
        assert.equal(await fs.promises.readFile(target, 'utf8'), scenario === 'success' ? 'abc' : 'original');
        assert.deepEqual(await fs.promises.readdir(dir), ['existing.png']);
      } finally {
        await bridge.cleanupMainOsResources();
        await fs.promises.rm(dir, { recursive: true, force: true });
      }
    });
  }
});

describe("remote VNC handshake cancellation", () => {
  for (const via of ["close", "abort", "timeout"]) {
    it(via + " settles the handshake and cleans the upstream once", { timeout: 1000 }, async () => {
      const ws = new EventEmitter();
      ws.readyState = 1;
      ws.send = () => {};
      ws.close = () => {
        if (ws.readyState === 3) return;
        ws.readyState = 3;
        ws.emit("close");
      };
      const client = new EventEmitter();
      let destroyed = 0, cleaned = 0;
      client.destroy = () => { destroyed++; client.emit("close"); };
      const controller = new AbortController();
      let handshakeStarted;
      const ready = new Promise(resolve => { handshakeStarted = resolve; });
      const session = attachVncSessionToWebSocket({
        ws,
        config: { hostname: "example.invalid", handshakeTimeoutMs: via === "timeout" ? 15 : 1000 },
        dial: async () => ({ stream: new EventEmitter(), cleanup: () => { cleaned++; } }),
        rfb2Module: {
          defaultSecurity: () => [], encodings: {}, jpegQuality: () => 0, compressionLevel: () => 0,
          createConnection: () => { handshakeStarted(); return client; },
        },
        signal: controller.signal,
      });
      await ready;
      if (via === "close") ws.close();
      if (via === "abort") controller.abort();
      if (via === "timeout") {
        const keepAlive = setTimeout(() => {}, 100);
        try { await assert.rejects(session, /handshake timed out/); }
        finally { clearTimeout(keepAlive); }
      } else await session;
      assert.equal(destroyed, 1);
      assert.equal(cleaned, 1);
    });
  }
});

it("a late VNC dial from an old session generation cannot stop its replacement", { timeout: 3000 }, async () => {
  const dialResolvers = [];
  const event = { sender: { id: 102, isDestroyed: () => false, send: () => {} } };
  const service = createRemoteDesktopService({
    dial: () => new Promise((resolve) => { dialResolvers.push(resolve); }),
    rfb2Module: {
      defaultSecurity: () => [], encodings: {}, jpegQuality: () => 0, compressionLevel: () => 0,
      createConnection: () => {
        const client = new EventEmitter();
        client.destroy = () => client.emit("close");
        return client;
      },
    },
  });
  const waitForDial = async (count) => {
    const deadline = Date.now() + 1000;
    while (dialResolvers.length < count && Date.now() < deadline) await new Promise(resolve => setImmediate(resolve));
    assert.ok(dialResolvers.length >= count, "expected dial did not start");
  };
  const upstream = () => ({ stream: new EventEmitter(), cleanup: () => {} });
  let firstWs, secondWs;
  try {
    const opts = { sessionId: "replacement-test", protocol: "vnc", allowInsecureVnc: true, hostname: "example.invalid" };
    const first = await service.startSession(event, opts);
    firstWs = new WebSocket(first.wsUrl, { headers: { Origin: "app://netcatty" } });
    await new Promise((resolve, reject) => { firstWs.once("open", resolve); firstWs.once("error", reject); });
    await waitForDial(1);
    const second = await service.startSession(event, opts);
    secondWs = new WebSocket(second.wsUrl, { headers: { Origin: "app://netcatty" } });
    await new Promise((resolve, reject) => { secondWs.once("open", resolve); secondWs.once("error", reject); });
    await waitForDial(2);
    dialResolvers[0](upstream());
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(secondWs.readyState, WebSocket.OPEN);
  } finally {
    firstWs?.close();
    secondWs?.close();
    for (const resolve of dialResolvers) resolve(upstream());
    await service.stopAll();
  }
});


describe("remote desktop security floors", () => {
  it("only accepts X509 by default, even if encrypted unverified protocols are offered", () => {
    const S = rfb2.security;
    const defaults = buildPreferredVncSecurity(rfb2, true, { allowAnonymousDh: true });
    assert.deepEqual(new Set(defaults), new Set([S.X509None, S.X509Vnc, S.X509Plain]));
    const compatibility = buildPreferredVncSecurity(rfb2, true, { allowAnonymousDh: true, allowInsecureVnc: true });
    for (const legacy of [S.RA2, S.RA2_256, S.TLSPlain, S.Plain]) assert.ok(compatibility.includes(legacy));
    const pinned = buildPreferredVncSecurity(rfb2, true, { allowInsecureVnc: true, requireCertificate: true });
    assert.deepEqual(new Set(pinned), new Set([S.X509None, S.X509Vnc, S.X509Plain]));
    assert.equal(describeVncTransport({securityType: S.VeNCrypt}, rfb2).encrypted, false);
    assert.equal(describeVncTransport({securityType: S.Tight}, rfb2).encrypted, false);
    assert.equal(describeVncTransport({securityType: S.ARD}, rfb2).encrypted, false);
    assert.equal(describeVncTransport({securityType: S.RA2ne}, rfb2).encrypted, false);
    assert.equal(describeVncTransport({securityType: S.RA2}, rfb2).label, "RSA-AES (unverified)");
    assert.equal(describeVncTransport({securityType: S.VeNCrypt, stream: { encrypted: true, getPeerCertificate: () => ({raw: Buffer.from([1])}) }}, rfb2).label, "TLS");
    assert.equal(describeVncTransport({securityType: S.VeNCrypt, stream: { encrypted: true, getPeerCertificate: () => ({}) }}, rfb2).label, "TLS (anonymous)");
  });
  it("rejects an explicit Standard RDP request when a saved certificate exists", async () => {
    const service = createRemoteDesktopService();
    try {
      await assert.rejects(service.startSession(null, { hostname: "example.invalid", protocol: "rdp", securityMode: "rdp", expectedCertFingerprint: "AA:BB" }), /cannot verify a saved server certificate/);
    } finally { await service.stopAll(); }
  });
  it("still requires explicit trust of a presented certificate, even with RDP-only ignoreCertErrors set", async () => {
    const ws = new EventEmitter();
    ws.readyState = 1;
    ws.close = () => { ws.readyState = 3; };
    ws.send = () => {};
    let released = false;
    let prompts = 0;
    const fake = { ...rfb2, createConnection: (options) => {
      const client = new EventEmitter();
      client.securityType = rfb2.security.VeNCrypt;
      client.stream = { encrypted: true, getPeerCertificate: () => ({ raw: Buffer.from([1]) }) };
      client.destroy = () => {};
      queueMicrotask(() => { options.credentials({ securityType: rfb2.security.X509Plain, needs: ["username", "password"] }).then(() => { released = true; client.emit("connect"); }, (err) => client.emit("error", err)); });
      return client;
    }};
    await attachVncSessionToWebSocket({ ws, config: { hostname: "localhost", ignoreCertErrors: true, username: "dummy", password: "dummy" }, dial: async () => ({ stream: new EventEmitter(), cleanup: () => {} }), rfb2Module: fake,
      verifyCertificate: async () => { prompts += 1; return { accepted: false }; } });
    assert.equal(prompts, 1);
    assert.equal(released, false);
  });
  for (const kind of ["plain", "rsa-aes", "anonymous-tls"]) it(`rejects ${kind} VNC before releasing credentials, even if the library selects outside its advertised list`, async () => {
    const S = rfb2.security;
    let released = false;
    const ws = new EventEmitter();
    ws.readyState = 1;
    ws.close = () => { ws.readyState = 3; };
    ws.send = () => {};
    const fake = { ...rfb2, createConnection: (options) => {
      const client = new EventEmitter();
      client.securityType = kind === "rsa-aes" ? S.RA2 : S.VeNCrypt;
      if (kind === "anonymous-tls") client.stream = { encrypted: true, getPeerCertificate: () => ({}) };
      client.destroy = () => {};
      queueMicrotask(() => { options.credentials({ securityType: client.securityType, needs: ["username", "password"] }).then(() => { released = true; client.emit("connect"); }, (err) => client.emit("error", err)); });
      return client;
    }};
    await assert.rejects(attachVncSessionToWebSocket({ ws, config: { hostname: "localhost", username: "dummy", password: "dummy" }, dial: async () => ({ stream: new EventEmitter(), cleanup: () => {} }), rfb2Module: fake }), /not protected/);
    assert.equal(released, false);
  });
});
