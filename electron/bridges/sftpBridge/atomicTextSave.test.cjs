const assert = require("node:assert/strict");
const test = require("node:test");
const { writeAtomicSftpText } = require("./atomicTextSave.cjs");
const { createFileOpsApi } = require("./fileOps.cjs");
const { createSftpHandlerApi } = require("../mcpServerBridge/sftpHandlers.cjs");
const { createHash } = require("node:crypto");

const TARGET = "/config/配置.txt";
const modeForFile = (permissions) => 0o100000 | permissions;
const err = (message, code) => Object.assign(new Error(message), { code });
const entry = (content, mode = modeForFile(0o6750), uid = 41, gid = 42) => ({
  data: Buffer.from(content), mode, uid, gid, mtime: 123,
});

function createServer(initial = entry("ORIGINAL"), options = {}) {
  const files = new Map();
  if (initial) files.set(TARGET, initial);
  const calls = [];
  const handlePaths = new Map();
  const pathOf = (value) => Buffer.isBuffer(value) ? value.toString() : value;
  const getEntry = (value) => {
    const found = files.get(pathOf(value));
    if (!found) throw err("missing", 2);
    return found;
  };
  const attrs = (node) => ({ size: node.data.length, mode: node.mode, uid: node.uid, gid: node.gid, mtime: node.mtime });
  const action = (method, fn) => (...args) => {
    const callback = args.pop();
    calls.push([method, ...args]);
    Promise.resolve().then(() => fn(...args)).then(
      (value) => callback(null, value), callback,
    );
  };
  const channel = {
    lstat: action("lstat", (path) => attrs(getEntry(path))),
    open: action("open", (path, flags, attributes) => {
      const p = pathOf(path);
      if (flags === "r") {
        const handle = { entry: getEntry(p), path: p };
        handlePaths.set(handle, p);
        return handle;
      }
      assert.equal(flags, "wx", "never truncate a pathname");
      assert.notEqual(p, TARGET, "never open the final path for writing");
      assert.equal(attributes.mode, 0o600);
      if (options.exclusiveCollision) {
        files.set(p, entry("somebody else's file"));
      }
      if (files.has(p)) throw err("already exists", 4);
      const node = entry("", modeForFile(0o600), 99, 100);
      files.set(p, node);
      const handle = { entry: node, path: p };
      handlePaths.set(handle, p);
      return handle;
    }),
    fstat: action("fstat", (handle) => attrs(handle.entry)),
    read: action("read", (handle, buffer, offset, length, position) => handle.entry.data.copy(buffer, offset, position, position + length)),
    write: action("write", (handle, content, offset, length, position) => {
      assert.notEqual(handle.path, TARGET);
      if (options.writeError) throw err("disconnected before first write", "ECONNRESET");
      const bytes = content.subarray(offset, offset + length);
      if (!options.shortWrite) handle.entry.data = Buffer.concat([handle.entry.data.subarray(0, position), bytes]);
      options.onWrite?.(files);
    }),
    fsetstat: action("fsetstat", (handle, attributes) => {
      if (options.metadataError) throw err("denied", 3);
      if (attributes.uid !== undefined) {
        handle.entry.uid = attributes.uid; handle.entry.gid = attributes.gid;
        handle.entry.mode &= ~0o6000;
      }
      if (attributes.mode !== undefined) handle.entry.mode = modeForFile(attributes.mode);
    }),
    close: action("close", (handle) => {
      if (options.closeError && handle.path !== TARGET) throw err("lost close acknowledgement", 4);
      handlePaths.delete(handle);
    }),
    unlink: action("unlink", (path) => {
      const p = pathOf(path);
      assert.notEqual(p, TARGET, "cleanup must never unlink the original");
      files.delete(p);
    }),
    ext_openssh_rename: action("ext_openssh_rename", (from, to) => {
      if (options.renameError) throw options.renameError;
      const node = getEntry(from);
      files.set(pathOf(to), node);
      files.delete(pathOf(from));
    }),
    rename: action("rename", (from, to) => {
      options.beforeOrdinaryRename?.(files);
      if (files.has(pathOf(to))) throw err("already exists", 4);
      const node = getEntry(from);
      files.set(pathOf(to), node);
      files.delete(pathOf(from));
    }),
  };
  return { channel, files, calls,
    save: (content = "replacement") => writeAtomicSftpText(channel, TARGET, (path) => Buffer.from(path), Buffer.from(content)) };
}

test("replacement publishes only after the complete stage is closed and preserves mode/owner", async () => {
  const { save, files, calls } = createServer();
  const content = "x".repeat(100_001);
  assert.equal(await save(content), true);
  assert.deepEqual([...files.keys()], [TARGET]);
  assert.equal(files.get(TARGET).data.toString(), content);
  assert.equal(files.get(TARGET).mode, modeForFile(0o6750));
  assert.equal(files.get(TARGET).uid, 41);
  assert.equal(files.get(TARGET).gid, 42);
  const renameIndex = calls.findIndex(([name]) => name === "ext_openssh_rename");
  const lastWriteIndex = calls.findLastIndex(([name]) => name === "write");
  const stageCloseIndex = calls.findIndex(([name, handle]) => name === "close" && handle.path !== TARGET);
  assert.ok(lastWriteIndex < stageCloseIndex && stageCloseIndex < renameIndex);
  assert.equal(calls.filter(([name]) => name === "rename").length, 0);
  const opened = calls.find(([name, path, flags]) => name === "open" && flags === "wx");
  assert.match(opened[1].toString(), /^\/config\/\.orbitssh-editor-[a-z0-9-]+\.tmp$/);
});

for (const [label, options, error] of [
  ["first write failure", { writeError: true }, /disconnected/],
  ["short write", { shortWrite: true }, /size did not match/],
  ["permission/owner restore failure", { metadataError: true }, /denied/],
  ["close failure", { closeError: true }, /lost close acknowledgement/],
  ["POSIX-rename refusal", { renameError: err("unsupported", 8) }, /no unsafe fallback/],
  ["lost commit acknowledgement", { renameError: err("connection reset", "ECONNRESET") }, /Refresh the remote file/],
]) {
  test(`${label} leaves original bytes, mode and owner intact`, async () => {
    const original = entry("ORIGINAL");
    const { files, save, calls } = createServer(original, options);
    await assert.rejects(save(), error);
    assert.equal(files.get(TARGET), original);
    assert.equal(original.data.toString(), "ORIGINAL");
    assert.equal(original.mode, modeForFile(0o6750));
    assert.equal(original.uid, 41);
    assert.deepEqual([...files.keys()], [TARGET]);
    assert.ok(!calls.some(([name]) => name === "rename"));
  });
}

test("same-size same-mtime edit during staging is detected by the content digest", async () => {
  const { files, save, calls } = createServer(entry("ORIGINAL"), {
    onWrite(files) { files.get(TARGET).data = Buffer.from("NEW EDIT"); },
  });
  await assert.rejects(save(), /remote file changed/);
  assert.equal(files.get(TARGET).data.toString(), "NEW EDIT");
  assert.ok(!calls.some(([name]) => name === "ext_openssh_rename"));
  assert.deepEqual([...files.keys()], [TARGET]);
});

test("existing symlink and special files cannot be renamed or written", async () => {
  for (const type of [0o120000, 0o040000, 0o010000]) {
    const original = entry("path", type | 0o777);
    const { save, files, calls } = createServer(original);
    await assert.rejects(save(), /regular files/);
    assert.equal(files.get(TARGET), original);
    assert.equal(calls.some(([name]) => name === "open"), false);
  }
});

test("replacement of original by symlink during staging is rejected", async () => {
  const symlink = entry("link", 0o120777);
  const { save, files, calls } = createServer(entry("ORIGINAL"), {
    onWrite(files) { files.set(TARGET, symlink); },
  });
  await assert.rejects(save(), /regular files/);
  assert.equal(files.get(TARGET), symlink);
  assert.ok(!calls.some(([name]) => name === "ext_openssh_rename"));
});

test("server lacking native LSTAT or POSIX rename fails closed before stage creation", async () => {
  for (const method of ["lstat", "ext_openssh_rename"]) {
    const { channel, files, save, calls } = createServer();
    delete channel[method];
    await assert.rejects(save(), /does not support/);
    assert.equal(files.get(TARGET).data.toString(), "ORIGINAL");
    assert.equal(calls.some(([name]) => name === "open"), false);
  }
});

test("unknown inspection errors are not treated as absence", async () => {
  const { channel, files, save, calls } = createServer();
  channel.lstat = (_path, cb) => cb(err("permission denied", 3));
  await assert.rejects(save(), /permission denied/);
  assert.equal(files.get(TARGET).data.toString(), "ORIGINAL");
  assert.equal(calls.some(([name]) => name === "open"), false);
});

test("exclusive stage collision never cleans up an unrelated file", async () => {
  const { files, save, calls } = createServer(entry("ORIGINAL"), { exclusiveCollision: true });
  await assert.rejects(save(), /already exists/);
  assert.equal(files.get(TARGET).data.toString(), "ORIGINAL");
  assert.equal([...files.values()].find(node => node.data.toString() === "somebody else's file").data.toString(), "somebody else's file");
  assert.equal(calls.some(([name]) => name === "unlink"), false);
});

test("new empty file is published by no-replace rename with private permissions", async () => {
  const { files, save, calls } = createServer(null);
  await save("");
  assert.equal(files.get(TARGET).data.length, 0);
  assert.equal(files.get(TARGET).mode, modeForFile(0o600));
  assert.ok(calls.some(([name]) => name === "rename"));
  assert.ok(!calls.some(([name]) => name === "ext_openssh_rename"));
});

test("new competing file is never replaced even if it appears at rename", async () => {
  const { files, save } = createServer(null, {
    beforeOrdinaryRename(files) { files.set(TARGET, entry("competing")); },
  });
  await assert.rejects(save(), /publication was not acknowledged/);
  assert.equal(files.get(TARGET).data.toString(), "competing");
  assert.deepEqual([...files.keys()], [TARGET]);
});

test("writeSftp IPC implementation uses atomic save and keeps CRLF normalization", async () => {
  const { channel, files, calls } = createServer();
  const client = { sftp: channel, put() { assert.fail("unsafe direct write"); } };
  const api = createFileOpsApi({
    sftpClients: new Map([["sftp", client]]),
    requireSftpChannel: async () => channel,
    resolveEncodingForRequest: () => "utf-8",
    encodePath: (path) => Buffer.from(path),
  });
  assert.equal(await api.writeSftp(null, {
    sftpId: "sftp", path: TARGET, content: "one\r\ntwo\r\n",
  }), true);
  assert.equal(files.get(TARGET).data.toString(), "one\ntwo\n");
  assert.ok(calls.some(([method]) => method === "ext_openssh_rename"));
});

test("SCP text-save IPC rejects unsupported atomic semantics without touching the old file", async () => {
  const api = createFileOpsApi({
    sftpClients: new Map([["scp", {
      __netcattyFileProtocol: "scp",
      __netcattyScpBackend: {
        writeFile() { assert.fail("unsafe SCP direct write"); },
      },
    }]]),
  });
  await assert.rejects(api.writeSftp(null, {
    sftpId: "scp", path: TARGET, content: "replacement",
  }), /not available in SCP mode/);
});

test("editor version from file opening cannot overwrite a later same-size remote edit", async () => {
  const { channel, files, calls } = createServer(entry("new edit"));
  const expectedHash = createHash("sha256").update("ORIGINAL").digest("hex");
  await assert.rejects(writeAtomicSftpText(channel, TARGET, path => Buffer.from(path), Buffer.from("replacement"), { expectedHash }), /changed since it was opened/);
  assert.equal(files.get(TARGET).data.toString(), "new edit");
  assert.ok(!calls.some(([method, _path, flags]) => method === "open" && flags === "wx"));
});

function createMcpSaveHarness(server, timeoutMs) {
  const api = createFileOpsApi({
    sftpClients: new Map([["sftp", { sftp: server.channel }]]),
    requireSftpChannel: async () => server.channel,
    resolveEncodingForRequest: () => "utf-8",
    encodePath: path => Buffer.from(path),
  });
  return createSftpHandlerApi({
    commandTimeoutMs: timeoutMs, sessions: new Map(), terminalWorkerManager: null,
    sftpBridge: {
      openSftpForSession: async () => ({ sftpId: "sftp" }),
      closeSftp: async () => ({ success: true }),
      writeSftp: api.writeSftp,
    },
    registerSftpOp: () => () => {}, setTimeout, clearTimeout, AbortController, Promise, Error,
  });
}

test("MCP SFTP timeout during staging never publishes after reporting timeout", async () => {
  const server = createServer();
  const write = server.channel.write;
  server.channel.write = (...args) => setTimeout(() => write(...args), 30);
  const mcp = createMcpSaveHarness(server, 10);
  await assert.rejects(mcp.handleSftpWrite({ sessionId: "fixture", path: TARGET, content: "replacement" }), /timed out/);
  assert.equal(server.files.get(TARGET).data.toString(), "ORIGINAL");
  assert.ok(!server.calls.some(([method]) => method === "ext_openssh_rename"));
});

test("a rename issued before cancellation and acknowledged afterwards reports success", async () => {
  const server = createServer();
  const rename = server.channel.ext_openssh_rename;
  server.channel.ext_openssh_rename = (...args) => setTimeout(() => rename(...args), 60);
  const mcp = createMcpSaveHarness(server, 30);
  const result = await mcp.handleSftpWrite({ sessionId: "fixture", path: TARGET, content: "replacement" });
  assert.equal(result.ok, true);
  assert.equal(server.files.get(TARGET).data.toString(), "replacement");
});

test("explicit abort before staged publication leaves the old file intact", async () => {
  const controller = new AbortController();
  const server = createServer(entry("ORIGINAL"), {
    onWrite: () => controller.abort(new Error("test cancel")),
  });
  await assert.rejects(writeAtomicSftpText(server.channel, TARGET, path => Buffer.from(path), Buffer.from("replacement"), { signal: controller.signal }), /test cancel/);
  assert.equal(server.files.get(TARGET).data.toString(), "ORIGINAL");
  assert.ok(!server.calls.some(([method]) => method === "ext_openssh_rename"));
});
