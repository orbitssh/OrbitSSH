const test = require("node:test");
const assert = require("node:assert/strict");
const { createLockedQuit } = require("./lockedQuit.cjs");

function setup(response) {
  const senderFrame = { url: "app://netcatty/index.html" };
  const sender = { mainFrame: senderFrame, isDestroyed: () => false };
  const win = { webContents: sender, isDestroyed: () => false };
  const state = { locked: true, version: 4 };
  const calls = [];
  const request = createLockedQuit({
    getState: () => ({ ...state }),
    getWindows: () => [win],
    isQuitting: () => false,
    confirm: async (parent, options) => {
      assert.equal(parent, win);
      assert.equal(options.cancelId, 0);
      assert.equal(options.defaultId, 0);
      assert.equal(options.detail, "退出将断开连接并停止传输，未保存的内容可能丢失。重新打开仍需解锁。");
      calls.push("confirm");
      return { response };
    },
    commitQuit: () => calls.push("commit"),
  });
  return { request, event: { sender, senderFrame }, state, calls };
}
test("cancel stays locked and does not commit", async () => {
  const { request, event, state, calls } = setup(0);
  assert.equal(await request(event, "zh-CN"), false);
  assert.deepEqual(calls, ["confirm"]);
  assert.equal(state.locked, true);
});
test("only one confirmed locked quit enters the shared cleanup", async () => {
  const { request, event, calls } = setup(1);
  const first = request(event, "zh-CN");
  assert.equal(await request(event, "zh-CN"), false);
  assert.equal(await first, true);
  assert.deepEqual(calls, ["confirm", "commit"]);
});
test("stale confirmation, unlocked state, and non-main frames are ignored", async () => {
  const { request, event, state, calls } = setup(1);
  const first = request(event, "zh-CN");
  state.version++;
  assert.equal(await first, false);
  assert.equal(await request({ ...event, senderFrame: null }, "zh-CN"), false);
  state.locked = false;
  assert.equal(await request(event, "zh-CN"), false);
  assert.deepEqual(calls, ["confirm"]);
});
