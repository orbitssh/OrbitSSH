const assert = require("node:assert/strict");
const test = require("node:test");
const { createHash } = require("node:crypto");
const { writeAtomicLocalFile } = require("./atomicLocalSave.cjs");

const target = "/safe/file.txt";
function makeNode(content, ino = 1) {
  return { bytes: Buffer.from(content), ino, mode: 0o100640, uid: 42, gid: 43, mtimeMs: 1, ctimeMs: 1 };
}
const missing = () => Object.assign(new Error("missing"), { code: "ENOENT" });
function fixture(initial = makeNode("ORIGINAL"), options = {}) {
  const files = new Map(initial ? [[target, initial]] : []);
  const stats = node => ({
    size: node.bytes.length, mode: node.mode, uid: node.uid, gid: node.gid,
    ino: node.ino, dev: 1, mtimeMs: node.mtimeMs, ctimeMs: node.ctimeMs,
    nlink: node.nlink ?? 1, isFile: () => !node.symlink, isSymbolicLink: () => !!node.symlink,
  });
  const get = name => { if (!files.has(name)) throw missing(); return files.get(name); };
  const fsp = {
    async lstat(name) { return stats(get(name)); },
    async open(name, flags) {
      if (flags === "wx") {
        assert.notEqual(name, target);
        const node = makeNode("", 2); node.mode = 0o100600; node.uid = 99; node.gid = 100;
        files.set(name, node);
      }
      const node = get(name);
      return {
        async stat() { return stats(node); },
        async read(buffer, offset, length, position) {
          return { bytesRead: node.bytes.copy(buffer, offset, position, position + length) };
        },
        async writeFile(content) {
          node.bytes = Buffer.from(content);
          if (options.writeError) throw new Error("ENOSPC");
          options.onWrite?.(files);
        },
        async chown(uid, gid) { node.uid = uid; node.gid = gid; },
        async chmod(mode) { node.mode = 0o100000 | mode; },
        async sync() { if (options.syncError) throw new Error("fsync failed"); },
        async close() {},
      };
    },
    async rename(from, to) {
      if (options.renameError) throw new Error("rename denied");
      files.set(to, get(from)); files.delete(from);
    },
    async link(from, to) {
      options.beforeLink?.(files);
      if (files.has(to)) throw Object.assign(new Error("exists"), { code: "EEXIST" });
      files.set(to, get(from));
    },
    async unlink(name) { assert.notEqual(name, target); files.delete(name); },
  };
  const save = expectedHash => writeAtomicLocalFile(target, Buffer.from("REPLACEMENT"), { fsp, expectedHash });
  return { files, save };
}

test("local editor publishes completed stage with original ownership and mode", async () => {
  const { files, save } = fixture();
  await save(createHash("sha256").update("ORIGINAL").digest("hex"));
  assert.deepEqual([...files.keys()], [target]);
  assert.equal(files.get(target).bytes.toString(), "REPLACEMENT");
  assert.equal(files.get(target).mode, 0o100640);
  if (process.platform !== "win32") {
    assert.equal(files.get(target).uid, 42);
    assert.equal(files.get(target).gid, 43);
  }
});

for (const options of [{ writeError: true }, { syncError: true }, { renameError: true }]) {
  test(`local ${Object.keys(options)[0]} preserves the original file`, async () => {
    const { files, save } = fixture(makeNode("ORIGINAL"), options);
    await assert.rejects(save());
    assert.equal(files.get(target).bytes.toString(), "ORIGINAL");
    assert.deepEqual([...files.keys()], [target]);
  });
}

test("stale baseline and competing same-size edits are rejected", async () => {
  const expected = createHash("sha256").update("ORIGINAL").digest("hex");
  const earlier = fixture(makeNode("NEW EDIT"));
  await assert.rejects(earlier.save(expected), /changed since/);
  const concurrent = fixture(makeNode("ORIGINAL"), {
    onWrite(files) { files.get(target).bytes = Buffer.from("NEW EDIT"); },
  });
  await assert.rejects(concurrent.save(expected), /changed since/);
  assert.equal(concurrent.files.get(target).bytes.toString(), "NEW EDIT");
});

test("new competing local file is not overwritten at publication", async () => {
  const { files, save } = fixture(null, { beforeLink(files) { files.set(target, makeNode("competing")); } });
  await assert.rejects(save(), /exists/);
  assert.equal(files.get(target).bytes.toString(), "competing");
});

test("symbolic links and hard-linked files fail closed", async () => {
  for (const node of [{ ...makeNode("link"), symlink: true }, { ...makeNode("linked"), nlink: 2 }]) {
    const { files, save } = fixture(node);
    await assert.rejects(save(), /requires a regular file|hard-linked/);
    assert.equal(files.get(target), node);
  }
});
