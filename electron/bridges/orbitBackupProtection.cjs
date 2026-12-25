const { ORBIT_CLOUD_ORIGIN } = require("./orbitCloudAuth.cjs");

const TICKET = /^[A-Za-z0-9_-]{43}$/;
const HIDE_HOURS = new Set([0, 24, 72, 168, 720]);
const DEFAULT_RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000, 60_000];
const DEFAULT_ONLINE_POLL_MS = 5_000;

function createOrbitBackupProtection(fetch, origin = ORBIT_CLOUD_ORIGIN, getDeviceId) {
  function request(path, token, body) {
    return fetch(new URL(path, origin).href, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(5000),
    });
  }

  return {
    async prepare(action) {
      if (!action) return undefined;
      const { action: mode, hideHours, token } = action;
      if (typeof token !== "string" || !token || token.length > 8192
        || !["none", "hide", "purge"].includes(mode) || (mode === "hide" && !HIDE_HOURS.has(hideHours))) {
        throw new Error("BACKUP_PROTECTION_UNAVAILABLE");
      }
      const deviceId = getDeviceId(mode !== "none");
      if (!deviceId && mode === "none") return undefined;
      if (typeof deviceId !== "string" || !/^[a-f0-9]{48}$/.test(deviceId)) {
        throw new Error("BACKUP_PROTECTION_UNAVAILABLE");
      }
      // A v1 server could silently overwrite another installation's ticket.
      const reply = await request("/api/sync/desktop/v2/protection", token, {
        deviceId,
        action: mode, hideHours: mode === "hide" ? hideHours : 0,
      });
      if (!reply.ok) {
        await reply.body?.cancel();
        throw new Error("BACKUP_PROTECTION_UNAVAILABLE");
      }
      const data = await reply.json();
      if (mode === "none") {
        if (data?.ticket !== "") throw new Error("BACKUP_PROTECTION_UNAVAILABLE");
        return undefined;
      }
      if (typeof data?.ticket !== "string" || !TICKET.test(data.ticket)) {
        throw new Error("BACKUP_PROTECTION_UNAVAILABLE");
      }
      return data.ticket;
    },
    async activate(ticket) {
      if (typeof ticket !== "string" || !TICKET.test(ticket)) return false;
      const reply = await request("/api/sync/desktop/v1/protection/activate", ticket);
      await reply.body?.cancel();
      // Only an execution or a matching receipt returns 204. Unknown tickets
      // and proxy responses must never release the backup barrier.
      return reply.status === 204;
    },
  };
}

function createWorkspaceProtectionCoordinator({
  service,
  store,
  isOnline = null,
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
  onlinePollMs = DEFAULT_ONLINE_POLL_MS,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
}) {
  const delays = Array.isArray(retryDelaysMs) && retryDelaysMs.length > 0
    ? retryDelaysMs
    : DEFAULT_RETRY_DELAYS_MS;
  let disposed = false;
  let inFlight = null;
  let rerunRequested = false;
  let retryTimer = null;
  let onlinePollTimer = null;
  let attemptIndex = 0;
  let hasKnownPending = true;
  let queueReadFailed = false;

  // The on-disk queue is authoritative. Unknown/read-failed is distinct from
  // empty; all async timer/startup paths must remain safe and retryable.
  function readQueue() {
    try {
      const entries = store.list();
      if (!Array.isArray(entries)) throw new Error("Invalid queue");
      queueReadFailed = false;
      return entries;
    } catch {
      queueReadFailed = true;
      hasKnownPending = true;
      return null;
    }
  }

  function throwPending() {
    if (queueReadFailed) {
      throw new Error("ORBIT_BACKUP_PROTECTION_PENDING: Cannot read or verify the local backup protection queue. Restore access or recover the original queue from a trusted backup; do not delete pending tickets. Sync has been blocked. / 无法读取或验证本地备份保护队列，请恢复访问权限或从可信备份恢复原队列，不要删除待执行凭据，云同步已阻止。");
    }
    throw new Error("ORBIT_BACKUP_PROTECTION_PENDING");
  }

  function clearTimers() {
    if (retryTimer !== null) {
      clearTimeoutFn(retryTimer);
      retryTimer = null;
    }
    if (onlinePollTimer !== null) {
      clearTimeoutFn(onlinePollTimer);
      onlinePollTimer = null;
    }
  }

  function scheduleOnlinePoll() {
    if (disposed || typeof isOnline !== "function" || onlinePollMs <= 0) return;
    if (isOnline() !== false) return;
    onlinePollTimer = setTimeoutFn(() => {
      onlinePollTimer = null;
      if (disposed || !hasKnownPending) return;
      if (isOnline() !== false) {
        attemptIndex = 0;
        void flush();
        return;
      }
      scheduleOnlinePoll();
    }, onlinePollMs);
    onlinePollTimer?.unref?.();
  }

  function scheduleNextRetry() {
    if (disposed) return;
    clearTimers();
    const delay = delays[Math.min(attemptIndex, delays.length - 1)];
    attemptIndex += 1;
    retryTimer = setTimeoutFn(() => {
      retryTimer = null;
      void flush();
    }, delay);
    retryTimer?.unref?.();
    scheduleOnlinePoll();
  }

  function flush() {
    if (disposed) return Promise.resolve(readQueue()?.length === 0);
    if (inFlight) {
      rerunRequested = true;
      return inFlight;
    }
    // Defer the first queue read until inFlight is assigned, then clear
    // ownership in the same turn that the worker exits. An empty worker
    // cannot leave an already-resolved promise available for a new ticket.
    const work = Promise.resolve().then(async () => {
      try {
        while (!disposed) {
          rerunRequested = false;
          clearTimers();
          const entries = readQueue();
          if (!entries) {
            scheduleNextRetry();
            return false;
          }
          if (entries.length === 0) {
            hasKnownPending = false;
            attemptIndex = 0;
            return true;
          }
          hasKnownPending = true;
          for (const entry of entries) {
            if (disposed) return false;
            const completed = await service.activate(entry.ticket).catch(() => false);
            if (completed === true) {
              store.remove(entry.id);
            }
          }
          const remaining = readQueue();
          if (!remaining) {
            scheduleNextRetry();
            return false;
          }
          if (remaining.length === 0) {
            hasKnownPending = false;
            attemptIndex = 0;
            if (!rerunRequested) return true;
            continue;
          }
          hasKnownPending = true;
          if (!rerunRequested) {
            scheduleNextRetry();
            return false;
          }
        }
        return readQueue()?.length === 0;
      } finally {
        inFlight = null;
      }
    });
    inFlight = work;
    return work;
  }

  function nudge() {
    if (disposed) return Promise.resolve(readQueue()?.length === 0);
    if (!hasKnownPending && readQueue()?.length === 0) return Promise.resolve(true);
    hasKnownPending = true;
    attemptIndex = 0;
    return flush();
  }

  async function ensureCleared() {
    if (disposed) {
      if (readQueue()?.length !== 0) throwPending();
      return;
    }
    if (!hasKnownPending && readQueue()?.length === 0) return;
    hasKnownPending = true;
    attemptIndex = 0;
    for (;;) {
      const cleared = await flush();
      if (!cleared) throwPending();
      // A new handoff can arrive while the preceding promise resolves.
      // The sync barrier must verify the actual queue before allowing a push.
      const entries = readQueue();
      if (entries?.length === 0) return;
      if (!entries || disposed) throwPending();
    }
  }

  function hasPending() {
    const pending = readQueue()?.length !== 0;
    hasKnownPending = pending;
    return pending;
  }

  function dispose() {
    disposed = true;
    rerunRequested = false;
    clearTimers();
  }

  return {
    flush,
    nudge,
    ensureCleared,
    hasPending,
    dispose,
  };
}

async function retryWorkspaceProtection(service, ticket, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))) {
  if (!ticket) return;
  for (const delay of [0, 2000, 5000, 15000, 30000]) {
    if (delay) await wait(delay);
    if (await service.activate(ticket).catch(() => false)) return;
  }
}

module.exports = {
  DEFAULT_RETRY_DELAYS_MS,
  DEFAULT_ONLINE_POLL_MS,
  createOrbitBackupProtection,
  createWorkspaceProtectionCoordinator,
  retryWorkspaceProtection,
};
