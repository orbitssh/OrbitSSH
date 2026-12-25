// Safe text-editor saves use one SFTP channel and an exclusive sibling file.
// Do not fall back to a direct write or a multi-rename backup sequence.
const { createHash, randomUUID } = require("node:crypto");

const MAX_TEXT_BYTES = 10 * 1024 * 1024;
const CHUNK_BYTES = 32 * 1024;
const MODE_MASK = 0o7777;
const TYPE_MASK = 0o170000;
const REGULAR_FILE = 0o100000;

function call(channel, method, ...args) {
  return new Promise((resolve, reject) => {
    channel[method](...args, (error, value) => error ? reject(error) : resolve(value));
  });
}

function isMissing(error) {
  return [2, "ENOENT", "NO_SUCH_FILE", "SSH_FX_NO_SUCH_FILE"].includes(error?.code);
}

function isUnsupported(error) {
  return [8, "ENOTSUP", "EOPNOTSUPP", "SSH_FX_OP_UNSUPPORTED"].includes(error?.code);
}

function safeSaveError(message, cause) {
  return new Error(`Safe remote save: ${message}`, cause ? { cause } : undefined);
}

function snapshot(attrs) {
  // SFTP attributes are optional on the wire. Do not guess a file type or
  // ownership/mode when the server omits metadata needed for replacement.
  if (!attrs || !Number.isSafeInteger(attrs.mode) || (attrs.mode & TYPE_MASK) !== REGULAR_FILE) {
    throw safeSaveError("only confirmed regular files can be edited safely (not symbolic links or special files).");
  }
  if (!Number.isSafeInteger(attrs.size) || attrs.size < 0 ||
      !Number.isSafeInteger(attrs.uid) || attrs.uid < 0 ||
      !Number.isSafeInteger(attrs.gid) || attrs.gid < 0 ||
      !Number.isSafeInteger(attrs.mtime) || attrs.mtime < 0) {
    throw safeSaveError("the server did not provide the file metadata required for safe replacement.");
  }
  if (attrs.size > MAX_TEXT_BYTES) {
    throw safeSaveError("the remote file exceeds the 10 MB text-editor limit.");
  }
  return { size: attrs.size, mode: attrs.mode, uid: attrs.uid, gid: attrs.gid, mtime: attrs.mtime };
}

function snapshotsMatch(a, b) {
  return a === b || !!a && !!b &&
    a.size === b.size && a.mode === b.mode && a.uid === b.uid && a.gid === b.gid && a.mtime === b.mtime;
}

function conflict() {
  return safeSaveError("the remote file changed during save. Reopen or refresh it before trying again.");
}

async function inspect(channel, remotePath) {
  try {
    return snapshot(await call(channel, "lstat", remotePath));
  } catch (error) {
    if (isMissing(error)) return null;
    if (isUnsupported(error)) throw safeSaveError("the server cannot inspect file types without following links.", error);
    throw error;
  }
}

// Fingerprint the content as well as the attributes, because SFTP v3 mtime is
// only second-resolution. The handle metadata and pathname are rechecked.
async function readDigest(channel, remotePath, expected, check) {
  check();
  const handle = await call(channel, "open", remotePath, "r");
  try {
    check();
    if (!snapshotsMatch(snapshot(await call(channel, "fstat", handle)), expected)) throw conflict();
    const hash = createHash("sha256");
    let offset = 0;
    while (offset < expected.size) {
      check();
      const buffer = Buffer.alloc(Math.min(CHUNK_BYTES, expected.size - offset));
      const count = await call(channel, "read", handle, buffer, 0, buffer.length, offset);
      if (!Number.isInteger(count) || count <= 0 || count > buffer.length) throw conflict();
      check();
      hash.update(buffer.subarray(0, count));
      offset += count;
    }
    if (!snapshotsMatch(snapshot(await call(channel, "fstat", handle)), expected)) throw conflict();
    check();
    return hash.digest("hex");
  } finally {
    await call(channel, "close", handle);
  }
}

function siblingPath(remotePath, suffix) {
  if (typeof remotePath !== "string" || !remotePath || remotePath.includes("\0")) {
    throw safeSaveError("invalid remote file path.");
  }
  const slash = remotePath.lastIndexOf("/");
  const fileName = remotePath.slice(slash + 1);
  if (!fileName || fileName === "." || fileName === "..") {
    throw safeSaveError("invalid remote file path.");
  }
  // Keep the user's exact logical parent path (including filename encoding).
  // A fixed-length random name also works for targets at NAME_MAX.
  return remotePath.slice(0, slash + 1) + ".orbitssh-editor-" + suffix + ".tmp";
}

function verifyStaged(attrs, expectedSize, original) {
  const current = snapshot(attrs);
  if (current.size !== expectedSize) throw safeSaveError("the staged file size did not match the intended content.");
  if ((current.mode & MODE_MASK) !== (original ? original.mode & MODE_MASK : 0o600) ||
      (original && (current.uid !== original.uid || current.gid !== original.gid))) {
    throw safeSaveError("the staged file's permissions or ownership could not be preserved.");
  }
  return current;
}

async function writeAtomicSftpText(channel, remotePath, encode, content, options = {}) {
  const check = () => {
    if (options.signal?.aborted) throw options.signal.reason || safeSaveError("cancelled before atomic publication.");
    if (Number.isFinite(options.deadlineAt) && Date.now() >= options.deadlineAt) throw safeSaveError("timed out before atomic publication.");
  };
  check();
  if (options.expectedHash !== undefined && !/^[a-f0-9]{64}$/.test(options.expectedHash)) {
    throw safeSaveError("invalid editor version; reopen file before saving.");
  }
  if (!Buffer.isBuffer(content) || content.length > MAX_TEXT_BYTES) {
    throw safeSaveError("the content exceeds the 10 MB text-editor limit.");
  }
  const required = ["lstat", "open", "fstat", "read", "write", "fsetstat", "close", "unlink"];
  if (!channel || required.some((method) => typeof channel[method] !== "function")) {
    throw safeSaveError("this SFTP server does not support the operations required for atomic saves.");
  }
  const stagedPath = encode(siblingPath(remotePath, randomUUID()));
  const targetPath = encode(remotePath);
  const original = await inspect(channel, targetPath);
  if (original && typeof channel.ext_openssh_rename !== "function") {
    throw safeSaveError("this SFTP server does not support atomic file replacement.");
  }
  if (!original && typeof channel.rename !== "function") {
    throw safeSaveError("this SFTP server does not support safe file creation.");
  }
  const originalDigest = original ? await readDigest(channel, targetPath, original, check) : null;
  check();
  if (options.expectedHash !== undefined && originalDigest !== options.expectedHash) {
    throw safeSaveError("the file changed since it was opened. Reload or merge your edits before saving.");
  }
  if (!snapshotsMatch(await inspect(channel, targetPath), original)) throw conflict();

  let stagedCreated = false;
  let handle;
  try {
    check();
    // EXCL means a failed or colliding open cannot truncate another path.
    handle = await call(channel, "open", stagedPath, "wx", { mode: 0o600 });
    stagedCreated = true;
    check();
    const initialStage = snapshot(await call(channel, "fstat", handle));
    if ((initialStage.mode & MODE_MASK) !== 0o600 || initialStage.size !== 0) {
      throw safeSaveError("the server did not create a new private staging file.");
    }
    for (let offset = 0; offset < content.length;) {
      check();
      const length = Math.min(CHUNK_BYTES, content.length - offset);
      await call(channel, "write", handle, content, offset, length, offset);
      offset += length;
    }
    check();
    if (original) {
      const stageOwner = snapshot(await call(channel, "fstat", handle));
      // Chown before chmod because changing ownership may clear special bits.
      check();
      if (stageOwner.uid !== original.uid || stageOwner.gid !== original.gid) {
        await call(channel, "fsetstat", handle, { uid: original.uid, gid: original.gid });
      }
      check();
      await call(channel, "fsetstat", handle, { mode: original.mode & MODE_MASK });
    }
    check();
    verifyStaged(await call(channel, "fstat", handle), content.length, original);
    await call(channel, "close", handle);
    handle = undefined;
    check();
    verifyStaged(await call(channel, "lstat", stagedPath), content.length, original);

    if (!snapshotsMatch(await inspect(channel, targetPath), original)) throw conflict();
    if (original && await readDigest(channel, targetPath, original, check) !== originalDigest) throw conflict();
    if (!snapshotsMatch(await inspect(channel, targetPath), original)) throw conflict();

    // SFTP v3 ordinary rename must fail if the destination exists; for an
    // existing file only OpenSSH POSIX rename provides atomic replacement.
    // Neither provides compare-and-swap, so there is an unavoidable last
    // check-to-rename window for edits made independently on the server.
    check();
    if (typeof options.onPublicationStart === "function") options.onPublicationStart();
    try {
      if (original) await call(channel, "ext_openssh_rename", stagedPath, targetPath);
      else await call(channel, "rename", stagedPath, targetPath);
    } catch (error) {
      if (isUnsupported(error) || error?.message === "Server does not support this extended request") {
        throw safeSaveError("the server rejected atomic publication; no unsafe fallback was attempted.", error);
      }
      throw safeSaveError("atomic publication was not acknowledged. Refresh the remote file before retrying.", error);
    }
    stagedCreated = false;
    // Once rename is confirmed, late cancellation cannot undo publication.
    if (typeof options.onCommitted === "function") options.onCommitted();
    return true;
  } finally {
    if (handle !== undefined) {
      try { await call(channel, "close", handle); } catch { /* best effort */ }
    }
    if (stagedCreated) {
      // Never unlink the final pathname. Clean up only a stage we
      // successfully created exclusively; after a lost channel it may remain.
      try { await call(channel, "unlink", stagedPath); } catch { /* best effort */ }
    }
  }
}

module.exports = { writeAtomicSftpText };
