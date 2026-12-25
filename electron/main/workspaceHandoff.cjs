const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");

const ARG_PREFIX = "--workspace-handoff=";
const MAX_AGE_MS = 5 * 60 * 1000;
const HANDOFF_ID = /^[0-9a-f]{48}$/;
const PROTECTION_FILE = /^([0-9a-f]{48})\.protection$/;
const TICKET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const LOCK_FILE = "app-lock-settings.json";

function withoutHandoffArgs(args) {
  return args.filter((arg) => typeof arg !== "string" || !arg.startsWith(ARG_PREFIX));
}

function createWorkspacePaths(primary) {
  const parent = path.dirname(primary);
  const name = path.basename(primary);
  return {
    primary,
    cover: path.join(parent, `${name} Workspace`),
    handoffs: path.join(parent, `.${name} Runtime`),
  };
}

function checkDirectory(directory) {
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Invalid workspace directory");
}

function fsyncDirectory(directory) {
  let fd;
  try {
    fd = fs.openSync(directory, fs.constants.O_RDONLY);
    fs.fsyncSync(fd);
  } catch {
    // Best-effort: some platforms/filesystems do not support fsync on directories.
  } finally {
    if (fd != null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

// Local installation ID only. Do not derive it from a hardware serial or sync it.
function getProtectionDeviceId(primary, create = true) {
  checkDirectory(primary);
  const file = path.join(primary, ".orbit-device-id");
  let stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) {
    if (!create) return undefined;
    try {
      writePrivateFileSync(file, randomBytes(24).toString("hex"));
      fsyncDirectory(primary);
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    }
    stat = fs.lstatSync(file);
  }
  if (!stat.isFile() || stat.size !== 48) throw new Error("Invalid installation ID");
  const id = fs.readFileSync(file, "utf8");
  if (!HANDOFF_ID.test(id)) throw new Error("Invalid installation ID");
  return id;
}

function writePrivateFileSync(filePath, content) {
  let fd;
  try {
    fd = fs.openSync(
      filePath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    fs.writeFileSync(fd, content, "utf8");
    fs.fsyncSync(fd);
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

function writeWorkspaceHandoff(paths, { replacement, cloudTicket } = {}, now = Date.now()) {
  fs.mkdirSync(paths.handoffs, { recursive: true, mode: 0o700 });
  checkDirectory(paths.handoffs);
  const id = randomBytes(24).toString("hex");
  const record = path.join(paths.handoffs, id);
  let protectionId = null;
  // Write-ahead: durably persist the cloud protection ticket FIRST before
  // creating the handoff record, so a power loss or SIGKILL between the two
  // writes can never leave an armed handoff without a queued protection task.
  if (validTicket(cloudTicket)) {
    protectionId = persistPendingProtection(paths, id, cloudTicket);
  }
  try {
    writePrivateFileSync(record, JSON.stringify({ created: now, replacement, cloudTicket }));
    fsyncDirectory(paths.handoffs);
  } catch (error) {
    if (protectionId) removePendingWorkspaceProtection(paths, protectionId);
    throw error;
  }
  return {
    arg: `${ARG_PREFIX}${id}`,
    protectionId,
    cancel: () => {
      fs.rmSync(record, { force: true });
      if (protectionId) removePendingWorkspaceProtection(paths, protectionId);
    },
  };
}

function replaceWorkspace(paths, id, replacement) {
  checkDirectory(paths.primary);
  const pending = path.join(paths.handoffs, `${id}.prepared`);
  const retired = path.join(paths.handoffs, `${id}.retired`);
  fs.mkdirSync(pending, { mode: 0o700 });
  let moved = false;
  let replaced = false;
  try {
    fs.writeFileSync(path.join(pending, LOCK_FILE), JSON.stringify(replacement), { flag: "wx", mode: 0o600 });
    fs.renameSync(paths.primary, retired);
    moved = true;
    fs.renameSync(pending, paths.primary);
    replaced = true;
  } finally {
    if (moved && !replaced) fs.renameSync(retired, paths.primary);
    fs.rmSync(pending, { recursive: true, force: true });
  }
  // Keep the real store out of both active paths even if physical removal must retry.
  return retired;
}

function validTicket(value) {
  return typeof value === "string" && TICKET_PATTERN.test(value);
}

function isOwnedRegularFile(stat, maxSize) {
  return stat.isFile()
    && stat.nlink === 1
    && stat.size <= maxSize
    && (typeof process.getuid !== "function" || (stat.uid === process.getuid() && !(stat.mode & 0o077)));
}

function persistPendingProtection(paths, id, ticket) {
  if (!HANDOFF_ID.test(id) || !validTicket(ticket)) return null;
  fs.mkdirSync(paths.handoffs, { recursive: true, mode: 0o700 });
  checkDirectory(paths.handoffs);
  const filePath = path.join(paths.handoffs, `${id}.protection`);
  const payload = JSON.stringify({ ticket });
  try {
    writePrivateFileSync(filePath, payload);
    fsyncDirectory(paths.handoffs);
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    // Existence alone does not prove the queue contains this ticket. Keep
    // any still-intact handoff record if its duplicate cannot be verified.
    if (readPendingProtectionTicket(filePath) !== ticket) throw protectionQueueUnavailable();
  }
  return id;
}

function enqueuePendingWorkspaceProtection(paths, ticket) {
  if (!validTicket(ticket)) return null;
  return persistPendingProtection(paths, randomBytes(24).toString("hex"), ticket);
}

function protectionQueueUnavailable() {
  // Never include ticket contents or handoff paths in the sync error.
  const error = new Error("ORBIT_BACKUP_PROTECTION_QUEUE_UNAVAILABLE");
  error.code = "ORBIT_BACKUP_PROTECTION_QUEUE_UNAVAILABLE";
  return error;
}

function readPendingProtectionTicket(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const stat = fs.fstatSync(fd);
    if (!isOwnedRegularFile(stat, 1024)) throw protectionQueueUnavailable();
    const parsed = JSON.parse(fs.readFileSync(fd, "utf8"));
    if (!validTicket(parsed?.ticket)) throw protectionQueueUnavailable();
    return parsed.ticket;
  } catch {
    // Even if a read or parse fails, keep the original ticket bytes intact.
    throw protectionQueueUnavailable();
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

function promoteOrphanedHandoffProtection(paths, id) {
  const filePath = path.join(paths.handoffs, id);
  let fd;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const stat = fs.fstatSync(fd);
    if (!isOwnedRegularFile(stat, 8192)) throw protectionQueueUnavailable();
    const parsed = JSON.parse(fs.readFileSync(fd, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)
        || !Number.isSafeInteger(parsed.created)
        || (parsed.cloudTicket != null && !validTicket(parsed.cloudTicket))) {
      throw protectionQueueUnavailable();
    }
    if (validTicket(parsed.cloudTicket)) {
      persistPendingProtection(paths, id, parsed.cloudTicket);
    }
  } catch {
    // A damaged legacy handoff may be the only copy of an awaiting ticket.
    // Do not skip or destroy it. The coordinator will hold and retry the barrier.
    throw protectionQueueUnavailable();
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

function listPendingWorkspaceProtections(paths) {
  // The first run normally has no queue directory. Once it exists, any
  // failure reading the queue is an unknown state, not an empty queue.
  try {
    checkDirectory(paths.handoffs);
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw protectionQueueUnavailable();
  }
  let entries;
  try {
    entries = fs.readdirSync(paths.handoffs).sort();
  } catch {
    throw protectionQueueUnavailable();
  }
  // Defense-in-depth: if an orphaned handoff record exists without a sibling
  // .protection file (e.g. legacy crash), promote its cloudTicket before listing.
  let promoted = false;
  const entrySet = new Set(entries);
  for (const entry of entries) {
    if (!HANDOFF_ID.test(entry) || entrySet.has(`${entry}.protection`)) continue;
    promoteOrphanedHandoffProtection(paths, entry);
    promoted = true;
  }
  if (promoted) {
    try {
      entries = fs.readdirSync(paths.handoffs).sort();
    } catch {
      throw protectionQueueUnavailable();
    }
  }
  const pending = [];
  for (const entry of entries) {
    const match = PROTECTION_FILE.exec(entry);
    if (!match) continue;
    const id = match[1];
    const filePath = path.join(paths.handoffs, entry);
    pending.push({ id, ticket: readPendingProtectionTicket(filePath) });
  }
  return pending;
}

function removePendingWorkspaceProtection(paths, id) {
  if (!HANDOFF_ID.test(id)) return;
  try {
    checkDirectory(paths.handoffs);
    fs.rmSync(path.join(paths.handoffs, `${id}.protection`), { force: true });
    // Also remove any orphaned unconsumed handoff record for this completed id
    // so it cannot be promoted again on a subsequent startup.
    fs.rmSync(path.join(paths.handoffs, id), { force: true });
  } catch { /* ignore missing dir */ }
}

function consumeWorkspaceHandoff(paths, args, now = Date.now()) {
  const arg = args.find((value) => typeof value === "string" && value.startsWith(ARG_PREFIX));
  const id = arg?.slice(ARG_PREFIX.length);
  if (!id || !HANDOFF_ID.test(id)) return null;
  const recordPath = path.join(paths.handoffs, id);
  let fd;
  let record;
  try {
    checkDirectory(paths.handoffs);
    fd = fs.openSync(recordPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const stat = fs.fstatSync(fd);
    if (!isOwnedRegularFile(stat, 8192)) return null;
    record = JSON.parse(fs.readFileSync(fd, "utf8"));
  } catch {
    return null;
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
  // A malformed record may contain the only intact recovery material.
  // Never unlink it merely because it cannot launch an alternate workspace.
  if (!Number.isSafeInteger(record?.created) || record.created > now
      || (record.cloudTicket != null && !validTicket(record.cloudTicket))) return null;
  const cloudTicket = validTicket(record.cloudTicket) ? record.cloudTicket : undefined;
  if (now - record.created > MAX_AGE_MS) {
    // A timed-out relaunch does not cancel already-triggered cloud protection.
    // This also covers a legacy orphan without a write-ahead protection file.
    if (cloudTicket) persistPendingProtection(paths, id, cloudTicket);
    try { fs.unlinkSync(recordPath); } catch { /* already gone */ }
    return null;
  }
  if (record.replacement && (record.replacement.enabled !== true || !record.replacement.passwordVerifier)) {
    throw new Error("Invalid workspace replacement");
  }
  // Persist the pending cloud protection ticket durably BEFORE unlinking the
  // handoff record so a crash, force-quit, or offline trigger cannot lose it.
  const protectionId = cloudTicket ? persistPendingProtection(paths, id, cloudTicket) : undefined;
  try { fs.unlinkSync(recordPath); } catch { /* already gone */ }
  fs.mkdirSync(paths.cover, { recursive: true, mode: 0o700 });
  checkDirectory(paths.cover);
  let retired;
  if (record.replacement) {
    retired = replaceWorkspace(paths, id, record.replacement);
  }
  return { retired, cloudTicket, protectionId };
}

function removeRetiredWorkspaces(paths) {
  let entries;
  try {
    checkDirectory(paths.handoffs);
    entries = fs.readdirSync(paths.handoffs);
  } catch { return; }
  for (const entry of entries) {
    if (!/^[0-9a-f]{48}\.retired$/.test(entry)) continue;
    const retired = path.join(paths.handoffs, entry);
    // If interrupted between the two renames, publish the already written
    // clean lock before removing the previous profile.
    if (!fs.existsSync(paths.primary)) {
      const prepared = retired.replace(/\.retired$/, ".prepared");
      try {
        checkDirectory(prepared);
        fs.renameSync(prepared, paths.primary);
      } catch { continue; }
    }
    try { fs.rmSync(retired, { recursive: true, force: true, maxRetries: 2 }); } catch { /* retry on next startup */ }
  }
}

module.exports = {
  getProtectionDeviceId,
  LOCK_FILE,
  withoutHandoffArgs,
  createWorkspacePaths,
  writeWorkspaceHandoff,
  consumeWorkspaceHandoff,
  removeRetiredWorkspaces,
  enqueuePendingWorkspaceProtection,
  listPendingWorkspaceProtections,
  removePendingWorkspaceProtection,
};
