"use strict";

const TITLE_MAX = 120;
const BODY_MAX = 500;
const SHOW_CONFIRMATION_MS = 10_000;
const INTERACTION_RETENTION_MS = 15 * 60_000;
const MAX_RETAINED_NOTIFICATIONS = 256;
// Keep native Notification objects alive for asynchronous interaction and to
// close a late OS show after a timed-out submission. Some platforms do not
// always emit close, so use bounded retention.
const retainedNotifications = new Map();
function releaseNotification(notification) {
  const timer = retainedNotifications.get(notification);
  if (timer) clearTimeout(timer);
  retainedNotifications.delete(notification);
}
function closeNotification(notification) {
  try { notification.close?.(); } catch { /* Native notification may already be gone. */ }
}
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function sanitizeNotificationText(value, max) {
  if (typeof value !== "string" || max <= 0) return "";
  const cleaned = value.replace(CONTROL_CHARS, "").replace(/\s+/g, " ").trim();
  if (cleaned.length <= max) return cleaned;
  return `${cleaned.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

async function showSystemNotification({
  Notification,
  BrowserWindow,
  sender,
  title,
  body,
  sessionId,
  defaultTitle = "OrbitSSH",
  confirmationTimeoutMs = SHOW_CONFIRMATION_MS,
}) {
  if (typeof Notification !== "function" || typeof Notification.isSupported !== "function") {
    return { shown: false, reason: "unavailable" };
  }
  if (!Notification.isSupported()) {
    return { shown: false, reason: "unsupported" };
  }
  if (retainedNotifications.size >= MAX_RETAINED_NOTIFICATIONS) {
    return { shown: false, reason: "busy" };
  }

  const safeTitle = sanitizeNotificationText(title, TITLE_MAX) || defaultTitle;
  const safeBody = sanitizeNotificationText(body, BODY_MAX);
  const safeSessionId = typeof sessionId === "string" ? sessionId : "";
  const notification = new Notification({
    title: safeTitle,
    body: safeBody,
    silent: false,
  });

  // show() is not an acknowledgement: e.g. unsigned macOS apps and Windows
  // toast setup/permission failures can report 'failed' asynchronously. A
  // billing reminder must not commit its durable receipt until this succeeds.
  return new Promise((resolve) => {
    let done = false;
    let abandoned = false;
    let confirmationTimer;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(confirmationTimer);
      resolve(result);
    };
    const retention = setTimeout(() => {
      if (abandoned) closeNotification(notification);
      releaseNotification(notification);
    }, INTERACTION_RETENTION_MS);
    retention.unref?.();
    retainedNotifications.set(notification, retention);

    notification.on("show", () => {
      if (abandoned) {
        // Timeout already told callers that delivery was unconfirmed; dismiss
        // a delayed native show instead of allowing a stale toast to linger.
        closeNotification(notification);
        return;
      }
      finish({ shown: true });
    });
    notification.on("failed", () => {
      if (!done) {
        abandoned = true;
        finish({ shown: false, reason: "failed" });
      }
      releaseNotification(notification);
    });
    notification.on("close", (details) => {
      if (!done) {
        abandoned = true;
        finish({ shown: false, reason: "unconfirmed" });
      }
      // Keep abandoned objects until the bounded expiry; a platform's close
      // callback may run before a pending show callback. A late show must close.
      // Windows may emit timedOut while the same toast is still in Action Center.
      if (!abandoned && details?.reason !== "timedOut") releaseNotification(notification);
    });
    notification.on("click", () => {
      if (abandoned) return;
      // A click is also positive delivery evidence, even if the platform did
      // not first emit show. A stale renderer must not make this callback throw.
      finish({ shown: true });
      try {
        if (sender && typeof sender.isDestroyed === "function" && sender.isDestroyed()) return;
        const win = sender && typeof BrowserWindow?.fromWebContents === "function"
          ? BrowserWindow.fromWebContents(sender)
          : null;
        if (win && !win.isDestroyed()) {
          if (typeof win.isMinimized === "function" && win.isMinimized()) win.restore();
          win.show();
          win.focus();
        }
        if (safeSessionId && sender && typeof sender.isDestroyed === "function" && !sender.isDestroyed()) {
          sender.send("netcatty:tray:focusSession", safeSessionId);
        }
      } catch { /* Window or its renderer disappeared between the checks. */ }
      finally { releaseNotification(notification); }
    });

    confirmationTimer = setTimeout(() => {
      abandoned = true;
      finish({ shown: false, reason: "unconfirmed" });
      closeNotification(notification);
    }, confirmationTimeoutMs);
    try { notification.show(); }
    catch {
      abandoned = true;
      finish({ shown: false, reason: "failed" });
      closeNotification(notification);
      releaseNotification(notification);
    }
  });
}

function registerSystemNotificationHandlers(ipcMain, { electronModule, BrowserWindow, getAppFocused, canUseServerOperations }) {
  const shownKeys = new Set();
  const pendingKeys = new Set();
  ipcMain.handle("netcatty:notification:show", async (event, payload) => {
    try {
      if (payload?.requireUnlocked === true && canUseServerOperations?.() !== true) {
        return { shown: false, reason: "unavailable" };
      }
      if (payload?.whenUnfocused === true && typeof getAppFocused === "function" && getAppFocused()) {
        return { shown: false, reason: "focused" };
      }
      const dedupeKey = typeof payload?.dedupeKey === "string" ? payload.dedupeKey : "";
      if (dedupeKey && (shownKeys.has(dedupeKey) || pendingKeys.has(dedupeKey))) {
        return { shown: false, reason: "duplicate" };
      }
      if (dedupeKey) pendingKeys.add(dedupeKey);
      try {
        const result = await showSystemNotification({
          Notification: electronModule?.Notification,
          BrowserWindow,
          sender: event?.sender,
          title: payload?.title,
          body: payload?.body,
          sessionId: payload?.sessionId,
        });
        if (result?.shown && dedupeKey) shownKeys.add(dedupeKey);
        return result;
      } finally {
        if (dedupeKey) pendingKeys.delete(dedupeKey);
      }
    } catch (err) {
      return { shown: false, reason: err?.message || "failed" };
    }
  });
}

module.exports = {
  sanitizeNotificationText,
  showSystemNotification,
  registerSystemNotificationHandlers,
};
