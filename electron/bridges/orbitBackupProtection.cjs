const { ORBIT_CLOUD_ORIGIN } = require("./orbitCloudAuth.cjs");

const TICKET = /^[A-Za-z0-9_-]{43}$/;
const HIDE_HOURS = new Set([0, 24, 72, 168, 720]);
const DEFAULT_RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000, 60_000];
const DEFAULT_ONLINE_POLL_MS = 5_000;

function createOrbitBackupProtection(fetch, origin = ORBIT_CLOUD_ORIGIN) {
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
      if (!action || action.action === "none") return undefined;
      const { action: mode, hideHours, token } = action;
      if (typeof token !== "string" || !token || token.length > 8192
        || (mode !== "hide" && mode !== "purge") || (mode === "hide" && !HIDE_HOURS.has(hideHours))) {
        throw new Error("BACKUP_PROTECTION_UNAVAILABLE");
      }
      const reply = await request("/api/sync/desktop/v1/protection", token, {
        action: mode, hideHours: mode === "hide" ? hideHours : 0,
      });
      if (!reply.ok) {
        await reply.body?.cancel();
        throw new Error("BACKUP_PROTECTION_UNAVAILABLE");
      }
      const data = await reply.json();
      if (typeof data?.ticket !== "string" || !TICKET.test(data.ticket)) {
        throw new Error("BACKUP_PROTECTION_UNAVAILABLE");
      }
      return data.ticket;
    },
    async activate(ticket) {
      if (typeof ticket !== "string" || !TICKET.test(ticket)) return true;
      const reply = await request("/api/sync/desktop/v1/protection/activate", ticket);
      await reply.body?.cancel();
      // 2xx confirms execution; 401 means the one-use ticket was already consumed
      // (for example on a prior attempt whose response dropped before reaching us).
      // Keep retrying on 404/429/5xx/network failures so transient glitches cannot drop it.
      return reply.ok || reply.status === 401;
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
    if (disposed) return Promise.resolve(store.list().length === 0);
    if (inFlight) {
      rerunRequested = true;
      return inFlight;
    }
    inFlight = (async () => {
      try {
        while (!disposed) {
          rerunRequested = false;
          clearTimers();
          const entries = store.list();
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
          const remaining = store.list();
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
        return store.list().length === 0;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  function nudge() {
    if (disposed || !hasKnownPending) return Promise.resolve(true);
    attemptIndex = 0;
    return flush();
  }

  async function ensureCleared() {
    if (disposed) return;
    if (!hasKnownPending && store.list().length === 0) return;
    hasKnownPending = true;
    attemptIndex = 0;
    const cleared = await flush();
    if (!cleared) {
      throw new Error("ORBIT_BACKUP_PROTECTION_PENDING");
    }
  }

  function hasPending() {
    const pending = store.list().length > 0;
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
