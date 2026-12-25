const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

const MAX_VERSIONED_BYTES = 10 * 1024 * 1024;
function identity(stat) {
  return stat && [stat.dev, stat.ino, stat.mode, stat.uid, stat.gid, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
}
function conflict() {
  return new Error("Local file changed since it was opened or during save. Reload or merge your edits before saving.");
}
async function inspect(fsp, target) {
  try {
    const stat = await fsp.lstat(target);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Safe local save requires a regular file, not a symbolic link or special file.");
    // Replacing a hard-linked file silently breaks its shared identity.
    if (stat.nlink > 1) throw new Error("Safe local save cannot replace a hard-linked file. Save a separate copy instead.");
    return stat;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}
async function readVersion(fsp, target, original) {
  if (!original || original.size > MAX_VERSIONED_BYTES) throw conflict();
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  const handle = await fsp.open(target, flags);
  try {
    if (identity(await handle.stat()) !== identity(original)) throw conflict();
    const data = Buffer.alloc(original.size);
    let received = 0;
    while (received < data.length) {
      const { bytesRead } = await handle.read(data, received, data.length - received, received);
      if (!bytesRead) throw conflict();
      received += bytesRead;
    }
    if (identity(await handle.stat()) !== identity(original)) throw conflict();
    return createHash("sha256").update(data).digest("hex");
  } finally {
    await handle.close();
  }
}
async function writeAtomicLocalFile(target, content, options = {}) {
  const fsp = options.fsp || fs.promises;
  if (typeof target !== "string" || !target || target.includes("\0")) throw new Error("Invalid local save path");
  if (!Buffer.isBuffer(content)) throw new Error("Invalid local save content");
  const expectedHash = options.expectedHash;
  if (expectedHash !== undefined && !/^[a-f0-9]{64}$/.test(expectedHash)) throw new Error("Invalid editor version; reopen before saving");
  const original = await inspect(fsp, target);
  if (expectedHash !== undefined && await readVersion(fsp, target, original) !== expectedHash) throw conflict();
  const stage = path.join(path.dirname(target), ".orbitssh-local-" + randomUUID() + ".tmp");
  let handle;
  let ours = false;
  try {
    handle = await fsp.open(stage, "wx", 0o600);
    ours = true;
    await handle.writeFile(content);
    if (original && process.platform !== "win32") {
      const initial = await handle.stat();
      if (initial.uid !== original.uid || initial.gid !== original.gid) await handle.chown(original.uid, original.gid);
      await handle.chmod(original.mode & 0o7777);
    } else if (original) {
      await handle.chmod(original.mode & 0o777);
    }
    await handle.sync();
    const staged = await handle.stat();
    if (staged.size !== content.length) throw new Error("Local staged save did not match the intended length");
    if (original && process.platform !== "win32" && (staged.uid !== original.uid || staged.gid !== original.gid
        || (staged.mode & 0o7777) !== (original.mode & 0o7777))) {
      throw new Error("Local staged save could not preserve permissions or ownership");
    }
    await handle.close();
    handle = undefined;
    if (identity(await inspect(fsp, target)) !== identity(original)) throw conflict();
    if (expectedHash !== undefined && await readVersion(fsp, target, original) !== expectedHash) throw conflict();
    if (identity(await inspect(fsp, target)) !== identity(original)) throw conflict();
    if (original) {
      // Same directory, single replace, never unlink the existing file.
      await fsp.rename(stage, target);
      ours = false;
    } else {
      // No-replace atomic publish for creation. If the filesystem cannot
      // hardlink, fail closed rather than overwrite a competing new file.
      await fsp.link(stage, target);
    }
    return true;
  } finally {
    if (handle) {
      try { await handle.close(); } catch { /* best effort */ }
    }
    if (ours) {
      try { await fsp.unlink(stage); } catch { /* harmless orphan stage */ }
    }
  }
}

module.exports = { writeAtomicLocalFile };
