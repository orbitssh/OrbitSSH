"use strict";

const fs = process.versions.electron ? require("original-fs") : require("node:fs");
const path = require("node:path");
const { createWorkspacePaths } = require("./workspaceHandoff.cjs");
const { randomUUID } = require("node:crypto");

const inspect = file => fs.lstatSync(file, { throwIfNoEntry: false, bigint: true });
const identity = stat => String(stat.dev) + ":" + String(stat.ino);
function check(value) {
  if (!value) throw new Error("Invalid OrbitSSH reset scope");
}
function directory(dir) {
  const stat = inspect(dir);
  check(stat?.isDirectory() && stat.uid === BigInt(process.getuid()) && fs.realpathSync(dir) === dir);
  return stat;
}
function flush(dir) {
  const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function writeNew(file, text) {
  const fd = fs.openSync(file, "wx", 0o600);
  try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function readOwned(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const st = fs.fstatSync(fd);
    check(st.isFile() && st.size < 512 && st.nlink === 1 && st.uid === process.getuid() && !(st.mode & 0o077));
    return fs.readFileSync(fd, "utf8");
  } finally { fs.closeSync(fd); }
}

// Only clean a detached tree. Never traverse symlinks or nested mounts.
function erase(dir, dev) {
  const info = directory(dir);
  check(info.dev === dev);
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    const child = fs.lstatSync(file, { bigint: true });
    check(child.dev === dev);
    if (child.isDirectory()) erase(file, dev);
    else fs.unlinkSync(file);
  }
  check(identity(directory(dir)) === identity(info));
  fs.rmdirSync(dir);
}

function createProfileReset(appData) {
  const parent = fs.realpathSync(appData);
  const paths = createWorkspacePaths(path.join(parent, "OrbitSSH Desktop"));
  const runtime = paths.handoffs;
  const journal = path.join(runtime, "local-reset-v1.json");
  const retired = path.join(runtime, "local-reset-v1.retired");
  const validate = () => {
    directory(parent);
    const root = directory(runtime);
    check(!(Number(root.mode) & 0o022));
    return root;
  };

  // Take a snapshot before the device prompt. No writes until the quit event,
  // after Chromium windows, terminal sessions and background writers stop.
  function prepare(active) {
    const root = validate();
    const slot = active === paths.primary ? "primary" : active === paths.cover ? "cover" : null;
    check(slot && !inspect(journal) && !inspect(retired));
    const profile = directory(active);
    check(profile.dev === root.dev);
    const id = identity(profile);
    const lock = path.join(active, "app-lock-settings.json");
    const lockStat = inspect(lock);
    check(lockStat?.isFile() && lockStat.uid === BigInt(process.getuid()) && lockStat.nlink === 1n);
    const fence = randomUUID();
    return () => {
      check(identity(validate()) === identity(root) && identity(directory(active)) === id && !inspect(retired));
      check(identity(inspect(lock)) === identity(lockStat));
      const temp = path.join(runtime, "reset-" + fence + ".tmp");
      writeNew(temp, JSON.stringify({ slot, id, fence }));
      check(!inspect(journal));
      fs.renameSync(temp, journal);
      flush(runtime);
      fs.renameSync(active, retired);
      flush(runtime);
      flush(parent);
      // Prevent late shutdown writes from recreating a usable profile.
      writeNew(temp, fence);
      fs.renameSync(temp, active);
      flush(parent);
    };
  }

  // Called with the shared instance lock, BEFORE profile initialization.
  // A journal can never authorize moving/deleting an active directory.
  function recover() {
    if (!inspect(journal)) {
      check(!inspect(retired));
      return null;
    }
    const root = validate();
    const { slot, id, fence } = JSON.parse(readOwned(journal));
    check((slot === "primary" || slot === "cover") && /^[0-9a-f-]{36}$/.test(fence));
    const active = paths[slot];
    const current = inspect(active);
    if (current?.isDirectory()) {
      // Interrupted before isolation: the old locked profile stays intact.
      check(!inspect(retired) && identity(directory(active)) === id);
      fs.unlinkSync(journal);
      flush(runtime);
      return null;
    }
    if (current) check(current.isFile() && readOwned(active) === fence);
    if (inspect(retired)) {
      check(identity(directory(retired)) === id);
      erase(retired, root.dev);
      flush(runtime);
    }
    if (current) fs.unlinkSync(active);
    flush(parent);
    fs.unlinkSync(journal);
    flush(runtime);
    return slot;
  }
  return { prepare, recover };
}

module.exports = { createProfileReset };
