"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { EventEmitter } = require("node:events");

const {
  sanitizeNotificationText,
  showSystemNotification,
  registerSystemNotificationHandlers,
} = require("./systemNotification.cjs");

test("sanitizeNotificationText strips controls and truncates", () => {
  assert.equal(sanitizeNotificationText("hello\u0007world", 20), "helloworld");
  assert.equal(sanitizeNotificationText("abcdefghij", 6), "abcde…");
  assert.equal(sanitizeNotificationText(null, 10), "");
});

test("showSystemNotification focuses the sender window and session on click", async () => {
  const sent = [];
  let instance;
  class FakeNotification extends EventEmitter {
    static isSupported() { return true; }
    constructor(payload) { super(); this.payload = payload; instance = this; }
    show() { this.emit("show"); }
  }

  const win = {
    destroyed: false,
    minimized: true,
    isDestroyed() { return this.destroyed; },
    isMinimized() { return this.minimized; },
    restore() { this.minimized = false; this.restored = true; },
    show() { this.shown = true; },
    focus() { this.focused = true; },
  };
  const sender = {
    destroyed: false,
    isDestroyed() { return this.destroyed; },
    send(channel, sessionId) { sent.push([channel, sessionId]); },
  };

  const result = await showSystemNotification({
    Notification: FakeNotification,
    BrowserWindow: { fromWebContents: () => win },
    sender,
    title: "Codex",
    body: "Turn complete",
    sessionId: "session-1",
  });

  assert.deepEqual(result, { shown: true });
  instance.emit("click");
  assert.equal(win.restored, true);
  assert.equal(win.shown, true);
  assert.equal(win.focused, true);
  assert.deepEqual(sent, [["netcatty:tray:focusSession", "session-1"]]);
});

test("showSystemNotification reports unsupported platforms", async () => {
  function FakeNotification() {}
  FakeNotification.isSupported = () => false;
  assert.deepEqual(
    await showSystemNotification({
      Notification: FakeNotification,
      title: "x",
      body: "y",
    }),
    { shown: false, reason: "unsupported" },
  );
});

test("registerSystemNotificationHandlers skips unfocused alerts while the app is focused", async () => {
  const handlers = new Map();
  const shown = [];
  class FakeNotification extends EventEmitter {
    static isSupported() { return true; }
    constructor(payload) { super(); shown.push(payload); }
    show() { this.emit("show"); }
  }

  registerSystemNotificationHandlers({
    handle(channel, handler) { handlers.set(channel, handler); },
  }, {
    electronModule: { Notification: FakeNotification },
    BrowserWindow: { fromWebContents: () => null },
    getAppFocused: () => true,
  });

  const skipped = await handlers.get("netcatty:notification:show")(
    { sender: { isDestroyed: () => false, send() {} } },
    { title: "External MCP approval", body: "sftp.write is waiting", whenUnfocused: true, dedupeKey: "a1" },
  );
  assert.deepEqual(skipped, { shown: false, reason: "focused" });
  assert.equal(shown.length, 0);

  const forced = await handlers.get("netcatty:notification:show")(
    { sender: { isDestroyed: () => false, send() {} } },
    { title: "External MCP approval", body: "sftp.write is waiting", whenUnfocused: false, dedupeKey: "a1" },
  );
  assert.deepEqual(forced, { shown: true });
  assert.equal(shown.length, 1);
});

test("registerSystemNotificationHandlers dedupes the same approval across windows", async () => {
  const handlers = new Map();
  const shown = [];
  class FakeNotification extends EventEmitter {
    static isSupported() { return true; }
    constructor(payload) { super(); shown.push(payload); }
    show() { this.emit("show"); }
  }

  registerSystemNotificationHandlers({
    handle(channel, handler) { handlers.set(channel, handler); },
  }, {
    electronModule: { Notification: FakeNotification },
    BrowserWindow: { fromWebContents: () => null },
    getAppFocused: () => false,
  });

  const show = (dedupeKey) => handlers.get("netcatty:notification:show")(
    { sender: { isDestroyed: () => false, send() {} } },
    { title: "External MCP approval", body: "tool", dedupeKey },
  );
  assert.deepEqual(await show("mcp_approval_1"), { shown: true });
  assert.deepEqual(await show("mcp_approval_1"), { shown: false, reason: "duplicate" });
  assert.deepEqual(await show("mcp_approval_2"), { shown: true });
  assert.equal(shown.length, 2);
});

test("registerSystemNotificationHandlers exposes the IPC channel", async () => {
  const handlers = new Map();
  const shown = [];
  class FakeNotification extends EventEmitter {
    static isSupported() { return true; }
    constructor(payload) { super(); shown.push(payload); }
    show() { this.emit("show"); }
  }

  registerSystemNotificationHandlers({
    handle(channel, handler) { handlers.set(channel, handler); },
  }, {
    electronModule: { Notification: FakeNotification },
    BrowserWindow: { fromWebContents: () => null },
  });

  const result = await handlers.get("netcatty:notification:show")(
    { sender: { isDestroyed: () => false, send() {} } },
    { title: "Codex", body: "Turn complete", sessionId: "s1" },
  );
  assert.deepEqual(result, { shown: true });
  assert.equal(shown.length, 1);
  assert.equal(shown[0].title, "Codex");
  assert.equal(shown[0].body, "Turn complete");
});

test("private notifications check live personal-workspace access at dispatch, failing closed", async () => {
  let displayed = 0;
  class FakeNotification extends EventEmitter {
    static isSupported() { return true; }
    show() { displayed++; this.emit("show"); }
  }
  for (const canUseServerOperations of [undefined, () => false, () => true]) {
    let show;
    registerSystemNotificationHandlers({handle: (_channel, handler) => { show = handler; }}, {
      electronModule: { Notification: FakeNotification },
      BrowserWindow: {},
      canUseServerOperations,
    });
    const result = await show({}, { title: "OrbitSSH", body: "Reminder", requireUnlocked: true });
    assert.equal(result.shown, canUseServerOperations?.() === true);
  }
  assert.equal(displayed, 1);
});


test("asynchronous native failure remains unclaimed and the same dedupe key may retry", async () => {
  const handlers = new Map();
  const instances = [];
  class FakeNotification extends EventEmitter {
    static isSupported() { return true; }
    constructor() { super(); instances.push(this); }
    show() {}
  }
  registerSystemNotificationHandlers({ handle: (channel, handler) => handlers.set(channel, handler) }, {
    electronModule: { Notification: FakeNotification }, BrowserWindow: {},
  });
  const show = () => handlers.get("netcatty:notification:show")({}, { dedupeKey: "due-1" });
  const first = show();
  assert.equal(instances.length, 1);
  assert.deepEqual(await show(), { shown: false, reason: "duplicate" });
  instances[0].emit("failed", {}, "OS permission denied");
  assert.deepEqual(await first, { shown: false, reason: "failed" });
  const retry = show();
  assert.equal(instances.length, 2);
  instances[1].emit("show");
  assert.deepEqual(await retry, { shown: true });
  assert.deepEqual(await show(), { shown: false, reason: "duplicate" });
});

test("a timeout does not report delivery and a late native show is immediately dismissed", async () => {
  let instance;
  class FakeNotification extends EventEmitter {
    static isSupported() { return true; }
    constructor() { super(); instance = this; this.closes = 0; }
    show() {}
    close() { this.closes++; this.emit("close"); }
  }
  const result = await showSystemNotification({ Notification: FakeNotification, confirmationTimeoutMs: 10 });
  assert.deepEqual(result, { shown: false, reason: "unconfirmed" });
  assert.equal(instance.closes, 1);
  instance.emit("show");
  assert.equal(instance.closes, 2);
});

test("a notification click from a destroyed renderer cannot throw during OS activation", async () => {
  let instance;
  class FakeNotification extends EventEmitter {
    static isSupported() { return true; }
    constructor() { super(); instance = this; }
    show() { this.emit("show"); }
  }
  let lookup = false;
  await showSystemNotification({ Notification: FakeNotification,
    sender: { isDestroyed: () => true },
    BrowserWindow: { fromWebContents() { lookup = true; throw Error("destroyed"); } },
  });
  assert.doesNotThrow(() => instance.emit("click"));
  assert.equal(lookup, false);
});
