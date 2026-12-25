const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const Module = require("node:module");
const { createExternalWindowApi } = require("./externalWindows.cjs");

test("fallback browser and popup deny session permissions before construction or loading", async (t) => {
  let requests, checks, devices, display;
  const operations = [];
  const restrictedSession = {
    setPermissionRequestHandler(fn) { requests = fn; operations.push("request"); },
    setPermissionCheckHandler(fn) { checks = fn; operations.push("check"); },
    setDevicePermissionHandler(fn) { devices = fn; operations.push("device"); },
    setDisplayMediaRequestHandler(fn) { display = fn; operations.push("display"); },
  };
  const windows = [];
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      assert.equal(options.webPreferences.partition, "persist:netcatty-fallback-browser");
      assert.equal(options.webPreferences.sandbox, true);
      assert.equal(options.webPreferences.nodeIntegration, false);
      assert.deepEqual(operations.slice(-4), ["request", "check", "device", "display"]);
      this.webContents = new EventEmitter();
      this.webContents.setWindowOpenHandler = (fn) => { this.openPopup = fn; };
      windows.push(this);
      operations.push("window");
    }
    loadURL(url) {
      assert.equal(checks(null, "media"), false);
      requests(null, "clipboard-read", (granted) => assert.equal(granted, false));
      assert.equal(devices({ deviceType: "usb" }), false);
      display({}, (sources) => assert.deepEqual(sources, {}));
      operations.push("load");
      return Promise.resolve(url);
    }
  }
  const originalLoad = Module._load;
  Module._load = function(request, ...args) {
    if (request === "electron") return {
      BrowserWindow,
      screen: {},
      session: {
        fromPartition(partition) {
          assert.equal(partition, "persist:netcatty-fallback-browser");
          operations.push("partition");
          return restrictedSession;
        },
        get defaultSession() { return assert.fail("must not alter main session"); },
      },
    };
    return originalLoad.call(this, request, ...args);
  };
  t.after(() => { Module._load = originalLoad; });
  const api = createExternalWindowApi({ mainWindow: null, THEME_COLORS: {}, currentTheme: "dark" });
  const first = api.openFallbackBrowser("https://example.invalid");
  await first.loaded;
  assert.deepEqual(first.window.openPopup({ url: "https://example.invalid/popup" }), { action: "deny" });
  assert.equal(windows.length, 2);
  assert.deepEqual(operations, [
    "partition", "request", "check", "device", "display", "window", "load",
    "partition", "request", "check", "device", "display", "window", "load",
  ]);
});

test("fallback refuses to load remote content if its session policy cannot be installed", (t) => {
  const originalLoad = Module._load;
  Module._load = function(request, ...args) {
    if (request === "electron") return {
      BrowserWindow: class { constructor() { assert.fail("must not create a window"); } },
      screen: {},
      session: { fromPartition: () => ({
        setPermissionRequestHandler() { throw new Error("policy unavailable"); },
      }) },
    };
    return originalLoad.call(this, request, ...args);
  };
  t.after(() => { Module._load = originalLoad; });
  const api = createExternalWindowApi({ mainWindow: null, THEME_COLORS: {}, currentTheme: "dark" });
  assert.throws(() => api.openFallbackBrowser("https://example.invalid"), /policy unavailable/);
});
