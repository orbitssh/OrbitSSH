"use strict";

const { ORBIT_CLOUD_ORIGIN } = require("./orbitCloudAuth.cjs");
const CHANNEL = "netcatty:cloudSync:orbit:live";
const EVENTS = "/api/sync/desktop/v1/events";

// There is deliberately no renderer-supplied URL. Never put a bearer token in
// the request target, a subprotocol, a notification, or a diagnostic message.
function connectLive(token, publish, { agent, Socket = require("ws"), origin = ORBIT_CLOUD_ORIGIN }) {
  const target = new URL(EVENTS, origin);
  if (target.origin !== ORBIT_CLOUD_ORIGIN && target.hostname !== "127.0.0.1") throw new Error("Invalid sync origin");
  const url = target.href.replace(/^http/, "ws");
  let stopped = false, socket, retry, deadline, failures = 0;
  function reconnect() {
    if (stopped) return;
    clearTimeout(deadline);
    publish("retrying");
    const delay = Math.min(60000, 1000 * (2 ** Math.min(failures++, 6)));
    retry = setTimeout(open, delay + Math.random() * 350);
  }
  async function open() {
    try {
      const proxy = await agent(target.href);
      if (stopped) return;
      const ws = socket = new Socket(url, {
        headers: { Authorization: "Bearer " + token },
        followRedirects: false, perMessageDeflate: false, agent: proxy,
        handshakeTimeout: 10000, maxPayload: 256,
      });
      const alive = () => {
        clearTimeout(deadline);
        deadline = setTimeout(() => ws.terminate(), 65000);
      };
      ws.on("open", alive);
      ws.on("ping", alive);
      ws.on("message", (buf, binary) => {
        if (stopped || binary) return;
        const event = buf.toString();
        if (!["ready", "vault", "teams", "all"].includes(event)) return;
        if (event === "ready") failures = 0;
        publish(event);
      });
      ws.on("unexpected-response", (_req, res) => {
        res.destroy();
        if (!stopped && [401, 403].includes(res.statusCode)) {
          stopped = true;
          publish("expired");
        }
        ws.terminate();
      });
      ws.on("error", () => ws.terminate());
      ws.on("close", code => {
        clearTimeout(deadline);
        if (stopped) return;
        if (code === 4001) { stopped = true; publish("expired"); return; }
        reconnect();
      });
    } catch { reconnect(); }
  }
  void open();
  return () => {
    stopped = true;
    clearTimeout(retry);
    clearTimeout(deadline);
    socket?.terminate();
  };
}

function registerLiveSync(ipcMain, options, agent) {
  const streams = new Map();
  const owners = new WeakMap();
  function start(token, stream) {
    if (options.isLocked?.() || stream.stop) return;
    stream.stop = connectLive(token, event => {
      if (["ready", "expired", "retrying"].includes(event)) stream.state = event;
      for (const send of stream.listeners) send(event);
    }, { agent });
  }
  options.subscribeLock?.(state => {
    for (const [token, stream] of streams) {
      if (state.locked) {
        stream.stop?.();
        stream.stop = null;
        stream.state = null;
      } else start(token, stream);
    }
  });
  ipcMain.handle(CHANNEL, ({ sender, senderFrame }, id, token) => {
    if (!senderFrame || senderFrame !== sender?.mainFrame || !options.isTrustedWindow?.(sender, senderFrame.url)
      || typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)) return false;
    let subscriptions = owners.get(sender);
    if (!subscriptions) {
      subscriptions = new Map();
      owners.set(sender, subscriptions);
      const clear = () => { for (const stop of subscriptions.values()) stop(); };
      sender.once("destroyed", clear);
      sender.on("render-process-gone", clear);
      sender.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
        if (mainFrame && !inPlace) clear();
      });
    }
    subscriptions.get(id)?.();
    if (token === null) return true;
    if (subscriptions.size >= 6 || typeof token !== "string" || !token || token.length > 8192) return false;
    const send = event => {
      if (!sender.isDestroyed() && sender.mainFrame === senderFrame && !options.isLocked?.()) {
        sender.send(CHANNEL, id, event);
      }
    };
    const stream = streams.get(token) || { listeners: new Set() };
    streams.set(token, stream);
    stream.listeners.add(send);
    subscriptions.set(id, () => {
      subscriptions.delete(id);
      stream.listeners.delete(send);
      if (stream.listeners.size === 0) { stream.stop?.(); streams.delete(token); }
    });
    if (stream.state) send(stream.state);
    start(token, stream);
    return true;
  });
}

module.exports = { registerLiveSync, connectLive };
