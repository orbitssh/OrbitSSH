"use strict";

const { createPrivacyBoundary } = require("../../mcp/externalMcpPrivacyBoundary.cjs");

/**
 * Optional Streamable HTTP endpoint for External MCP.
 * Tool calls go through the same progressive MCP registry and
 * mcpServerBridge.dispatchBuiltinRpc path as the stdio launcher.
 * Legacy HTTP+SSE (protocol 2024-11-05, GET /sse + POST /messages) is not
 * mounted: it is a second transport, not a free extra of Streamable HTTP.
 */

const http = require("node:http");
const crypto = require("node:crypto");
const { AsyncLocalStorage } = require("node:async_hooks");
const { EventEmitter } = require("node:events");

const { EXTERNAL_MCP_CHAT_SESSION_ID } = require("../../cli/externalMcpDiscoveryPath.cjs");
const { normalizeMcpJsonRpcMessage } = require("../../mcp/normalizeMcpCallArguments.cjs");
const {
  DEFAULT_EXTERNAL_MCP_HTTP_HOST,
  DEFAULT_EXTERNAL_MCP_HTTP_PORT,
  EXTERNAL_MCP_HTTP_PATH,
  readBearerToken,
  tokensEqual,
  validateRequestHeaders,
} = require("./httpSecurity.cjs");

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_BATCH_MESSAGES = 100;
const MAX_TOOL_INPUT_ELEMENTS = 10_000;
const MAX_REQUEST_ELEMENTS = 50_000;
const MAX_JSON_DEPTH = 64;
const DEFAULT_BODY_READ_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_SESSIONS = 32;
const MAX_CONNECTIONS = 128;
const MAX_SESSION_REQUESTS = 16;
const DEFAULT_SESSION_IDLE_MS = 15 * 60 * 1000;
const DEFAULT_SESSION_SWEEP_MS = 60 * 1000;
const requestContext = new AsyncLocalStorage();

class ExternalMcpHttpClient extends EventEmitter {
  constructor() {
    super();
    this.destroyed = false;
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit("close");
  }
}

function trackConnections(server) {
  const owned = new Set();
  server.on("connection", (socket) => {
    owned.add(socket);
    socket.on("close", () => owned.delete(socket));
  });
  return owned;
}

function closeHttpServer(server, owned) {
  return new Promise((resolve) => {
    // A valid long-running tool call has no socket execution timeout.
    // close() waits for those sockets, so destroy them before awaiting the
    // callback or disable/reconfigure hangs.
    server.close(() => resolve());
    if (!owned) return;
    for (const socket of owned) socket.destroy();
    owned.clear();
  });
}

function jsonRpcError(message, code = -32000) {
  return { jsonrpc: "2.0", error: { code, message }, id: null };
}

function sendJson(res, status, body, extraHeaders) {
  if (res.headersSent || res.writableEnded || res.destroyed) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(payload);
}

function headerValue(req, name) {
  const value = req.headers[name];
  if (Array.isArray(value)) return value[0] || "";
  return typeof value === "string" ? value : "";
}

// Reject incomplete uploads with a final response, then close their socket.
// Otherwise an unauthenticated request may keep streaming after our 401.
function rejectRequest(req, res, status, message, code, extraHeaders) {
  let headers = extraHeaders;
  if (!req.complete) {
    headers = { ...headers, Connection: "close" };
    res.once("finish", () => { if (!req.destroyed) req.destroy(); });
  }
  sendJson(res, status, jsonRpcError(message, code), headers);
}

function readBody(req, timeoutMs) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("aborted", onAborted);
      req.off("close", onClose);
      // Keep the error handler on this request: destroying an incomplete
      // upload after a response can emit an error after the promise settled.
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      chunks.length = 0;
      req.pause();
      reject(error);
    };
    const onData = (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        fail(Object.assign(new Error("Payload too large"), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const body = Buffer.concat(chunks, size).toString("utf8");
      chunks.length = 0;
      resolve(body);
    };
    const onAborted = () => fail(new Error("Request body was interrupted"));
    const onClose = () => { if (!req.complete) onAborted(); };
    // This absolute deadline covers *only* upload, not JSON-RPC execution.
    const timer = setTimeout(() => {
      fail(Object.assign(new Error("Request body timed out"), { statusCode: 408 }));
    }, timeoutMs);
    timer.unref?.();
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("aborted", onAborted);
    req.on("close", onClose);
    req.on("error", fail);
  });
}

// Count properties and array elements with an iterative walk. A byte limit
// alone does not bound SDK validation cost for collections/deep structures.
function exceedsJsonBudget(value, maxElements) {
  let elements = 0;
  const pending = [{ value, depth: 0 }];
  while (pending.length) {
    const { value: item, depth } = pending.pop();
    if (item === null || typeof item !== "object") continue;
    if (depth >= MAX_JSON_DEPTH) return true;
    const keys = Object.keys(item);
    elements += keys.length;
    if (elements > maxElements) return true;
    for (const key of keys) {
      const child = item[key];
      if (child !== null && typeof child === "object") {
        pending.push({ value: child, depth: depth + 1 });
      }
    }
  }
  return false;
}

function requestBudgetError(body) {
  const messages = Array.isArray(body) ? body : [body];
  if (messages.length > MAX_BATCH_MESSAGES) {
    return `Batch must not exceed ${MAX_BATCH_MESSAGES} messages`;
  }
  if (exceedsJsonBudget(body, MAX_REQUEST_ELEMENTS)) {
    return "Request exceeds the allowed JSON element count or nesting depth";
  }
  for (const message of messages) {
    if (message?.method === "tools/call" &&
        exceedsJsonBudget(message.params?.arguments, MAX_TOOL_INPUT_ELEMENTS)) {
      return `Tool arguments must not exceed ${MAX_TOOL_INPUT_ELEMENTS} JSON elements`;
    }
  }
  return null;
}

function loadMcpRuntime() {
  const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
  const { StreamableHTTPServerTransport } = require("@modelcontextprotocol/sdk/server/streamableHttp.js");
  const { isInitializeRequest } = require("@modelcontextprotocol/sdk/types.js");
  const { getCatalogToolDescription } = require("../../mcp/catalogToolMetadata.cjs");
  const { NETCATTY_MCP_SERVER_INSTRUCTIONS } = require("../../mcp/netcattyMcpInstructions.cjs");
  const { registerProgressiveMcpTools } = require("../../mcp/progressiveMcpTools.cjs");
  return {
    McpServer,
    StreamableHTTPServerTransport,
    isInitializeRequest,
    getCatalogToolDescription,
    NETCATTY_MCP_SERVER_INSTRUCTIONS,
    registerProgressiveMcpTools,
  };
}

function createExternalMcpHttpServer(deps = {}) {
  const chatSessionId = deps.chatSessionId || EXTERNAL_MCP_CHAT_SESSION_ID;
  const dispatchRpc = deps.dispatchRpc;
  const getPermissionMode = deps.getPermissionMode || (() => "confirm");
  const isEnabled = deps.isEnabled || (() => true);
  const recordActivity = deps.recordActivity || (() => {});
  const attachExternalClient = deps.attachExternalClient || ((client) => () => client.destroy());
  const getToken = deps.getToken || (() => "");
  const sessionIdleMs = Number.isFinite(deps.sessionIdleMs) && deps.sessionIdleMs >= 0
    ? deps.sessionIdleMs
    : DEFAULT_SESSION_IDLE_MS;
  const sessionSweepMs = Number.isFinite(deps.sessionSweepMs) && deps.sessionSweepMs > 0
    ? deps.sessionSweepMs
    : DEFAULT_SESSION_SWEEP_MS;
  const bodyReadTimeoutMs = Number.isFinite(deps.bodyReadTimeoutMs) && deps.bodyReadTimeoutMs > 0
    ? deps.bodyReadTimeoutMs
    : DEFAULT_BODY_READ_TIMEOUT_MS;
  const maxSessions = Number.isSafeInteger(deps.maxSessions) && deps.maxSessions > 0
    ? deps.maxSessions
    : DEFAULT_MAX_SESSIONS;

  let mcpRuntime = null;
  let httpServer = null;
  let listenAddress = DEFAULT_EXTERNAL_MCP_HTTP_HOST;
  let listenPort = null;
  const sessions = new Map();
  // Reserve a slot before asynchronous initialize. Include closing sessions
  // until cleanup finishes, so simultaneous clients cannot overbook capacity.
  const sessionSlots = new Set();
  let activeSockets = new Set();
  let startChain = Promise.resolve();
  let generation = 0;
  let sweepTimer = null;

  function runtime() {
    if (!mcpRuntime) mcpRuntime = loadMcpRuntime();
    return mcpRuntime;
  }

  function guardWriteOperation() {
    if (getPermissionMode() === "observer") {
      return 'Operation denied: permission mode is "observer" (read-only). Change to "confirm" or "auto" in Settings → AI → Safety to allow this action.';
    }
    return null;
  }

  async function rpcCall(method, params) {
    if (!isEnabled()) {
      throw new Error("External MCP is disabled. Re-enable it in OrbitSSH Settings → AI.");
    }
    if (typeof dispatchRpc !== "function") {
      throw new Error("External MCP HTTP dispatch is unavailable.");
    }
    try {
      recordActivity();
    } catch {
      // Activity bookkeeping must not fail the tool call.
    }
    const store = requestContext.getStore();
    return await dispatchRpc(method, {
      ...(params || {}),
      chatSessionId,
    }, {
      externalClient: store?.externalClient || null,
    });
  }

  function createSessionServer() {
    const protectedRpcCall = createPrivacyBoundary(rpcCall, deps.getRedactionConfig || (() => undefined));
    const {
      McpServer,
      getCatalogToolDescription,
      NETCATTY_MCP_SERVER_INSTRUCTIONS,
      registerProgressiveMcpTools,
    } = runtime();
    const server = new McpServer({
      name: "netcatty-remote-hosts",
      version: "1.0.0",
    }, {
      instructions: NETCATTY_MCP_SERVER_INSTRUCTIONS,
      maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS,
    });
    server.resource(
      "environment",
      "netcatty://context",
      { description: "Current OrbitSSH workspace context: connected hosts, session IDs, and environment description." },
      async () => {
        const ctx = await protectedRpcCall("netcatty/getContext", { chatSessionId });
        return {
          contents: [{
            uri: "netcatty://context",
            mimeType: "application/json",
            text: JSON.stringify(ctx, null, 2),
          }],
        };
      },
    );
    registerProgressiveMcpTools(server, {
      rpcCall: protectedRpcCall,
      scopeParams: { chatSessionId },
      guardWriteOperation,
      catalogDescription(toolName, fallback) {
        return getCatalogToolDescription(toolName) || fallback;
      },
    });
    return server;
  }

  function disposeSession(session) {
    if (session.closePromise) return session.closePromise;
    session.closing = true;
    if (session.sessionId && sessions.get(session.sessionId) === session) {
      sessions.delete(session.sessionId);
    }
    // Defer transport.close() to a microtask, since its onclose can call
    // disposeSession again. Publish the close promise before that callback.
    session.closePromise = Promise.resolve().then(async () => {
      try {
        session.detach?.();
      } catch {
        // Best-effort approval-client detach.
      }
      try {
        await session.transport?.close?.();
      } catch {
        // Closing a finished transport is best-effort.
      }
      try {
        await session.server?.close?.();
      } catch {
        // Best-effort MCP server close.
      }
    }).finally(() => sessionSlots.delete(session));
    return session.closePromise;
  }

  function dropSession(sessionId) {
    const session = sessions.get(sessionId);
    if (session) void disposeSession(session);
  }

  function expireIdleSessions() {
    const now = Date.now();
    for (const [sessionId, session] of sessions) {
      if (session.inFlight > 0) continue;
      if (now - session.lastActivityAt < sessionIdleMs) continue;
      dropSession(sessionId);
    }
  }

  function startSessionSweep() {
    if (sweepTimer) clearInterval(sweepTimer);
    sweepTimer = setInterval(expireIdleSessions, sessionSweepMs);
    sweepTimer.unref?.();
  }

  function stopSessionSweep() {
    if (!sweepTimer) return;
    clearInterval(sweepTimer);
    sweepTimer = null;
  }

  async function withSession(session, run) {
    session.inFlight += 1;
    session.lastActivityAt = Date.now();
    try {
      await run();
    } finally {
      session.inFlight = Math.max(0, session.inFlight - 1);
      session.lastActivityAt = Date.now();
    }
  }

  async function closeSessions() {
    await Promise.all([...sessionSlots].map(disposeSession));
  }

  async function openSession(req, res, body, requestGeneration) {
    expireIdleSessions();
    if (sessionSlots.size >= maxSessions) {
      sendJson(res, 429, jsonRpcError("Too many External MCP sessions"), { "Retry-After": "5" });
      return;
    }
    const externalClient = new ExternalMcpHttpClient();
    const session = {
      server: null,
      externalClient,
      detach: () => externalClient.destroy(),
      transport: null,
      sessionId: null,
      lastActivityAt: Date.now(),
      inFlight: 0,
      closing: false,
      closePromise: null,
    };
    sessionSlots.add(session);
    try {
      try {
        const attached = attachExternalClient(externalClient);
        if (typeof attached === "function") session.detach = attached;
      } catch {
        // Fallback teardown still destroys the client.
      }
      const { StreamableHTTPServerTransport } = runtime();
      session.server = createSessionServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        enableJsonResponse: true,
        maxRequestBodySize: MAX_BODY_BYTES,
        onsessioninitialized: (sessionId) => {
          if (session.closing || requestGeneration !== generation) return;
          session.sessionId = sessionId;
          sessions.set(sessionId, session);
        },
      });
      session.transport = transport;
      transport.onclose = () => { void disposeSession(session); };
      transport.onmessage = (message) => {
        normalizeMcpJsonRpcMessage(message);
      };
      await session.server.connect(transport);
      if (session.closing || requestGeneration !== generation) return;
      await withSession(session, () => (
        requestContext.run({ externalClient }, () => transport.handleRequest(req, res, body))
      ));
    } catch (error) {
      await disposeSession(session);
      throw error;
    } finally {
      // The SDK can reject a handshake without a session ID or an exception.
      if (!session.sessionId || requestGeneration !== generation) {
        await disposeSession(session);
      }
    }
  }

  async function routeRequest(req, res, requestGeneration) {
    if (requestGeneration !== generation) {
      rejectRequest(req, res, 503, "External MCP is restarting.");
      return;
    }
    const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
    if (pathname !== EXTERNAL_MCP_HTTP_PATH) {
      rejectRequest(req, res, 404, "Not found");
      return;
    }
    if (!isEnabled()) {
      rejectRequest(req, res, 503, "External MCP is disabled.");
      return;
    }
    const presented = readBearerToken(headerValue(req, "authorization"));
    if (!tokensEqual(presented, getToken())) {
      rejectRequest(req, res, 401, "Unauthorized", -32001);
      return;
    }
    const headerCheck = validateRequestHeaders({
      hostHeader: headerValue(req, "host"),
      originHeader: headerValue(req, "origin"),
      listenAddress,
      port: listenPort,
    });
    if (!headerCheck.ok) {
      rejectRequest(req, res, headerCheck.status, headerCheck.message);
      return;
    }

    const method = req.method || "GET";
    if (method === "POST") {
      let raw = "";
      try {
        raw = await readBody(req, bodyReadTimeoutMs);
      } catch (error) {
        const status = error.statusCode || 400;
        rejectRequest(req, res, status,
          status === 413 ? "Payload too large" : status === 408 ? "Request body timed out" : "Invalid request body");
        return;
      }
      // Recheck after the body arrives so a token rotation or endpoint
      // restart while a request was incomplete cannot still dispatch.
      if (requestGeneration !== generation) {
        rejectRequest(req, res, 503, "External MCP is restarting.");
        return;
      }
      if (!tokensEqual(presented, getToken())) {
        rejectRequest(req, res, 401, "Unauthorized", -32001);
        return;
      }
      let body;
      try {
        body = raw ? JSON.parse(raw) : undefined;
      } catch {
        sendJson(res, 400, jsonRpcError("Invalid JSON"));
        return;
      }
      const budgetError = requestBudgetError(body);
      if (budgetError) {
        sendJson(res, 400, jsonRpcError(budgetError, -32600));
        return;
      }
      const sessionId = headerValue(req, "mcp-session-id");
      if (sessionId) {
        const session = sessions.get(sessionId);
        if (!session) {
          sendJson(res, 404, jsonRpcError("Session not found"));
          return;
        }
        if (session.inFlight >= MAX_SESSION_REQUESTS) {
          sendJson(res, 429, jsonRpcError("Too many active External MCP requests"), { "Retry-After": "1" });
          return;
        }
        await withSession(session, () => requestContext.run({ externalClient: session.externalClient }, () => (
          session.transport.handleRequest(req, res, body)
        )));
        return;
      }
      if (!runtime().isInitializeRequest(body)) {
        sendJson(res, 400, jsonRpcError("Bad Request: missing session"));
        return;
      }
      await openSession(req, res, body, requestGeneration);
      return;
    }

    if (method === "GET" || method === "DELETE") {
      const contentLength = headerValue(req, "content-length");
      if ((contentLength && contentLength !== "0") || headerValue(req, "transfer-encoding")) {
        rejectRequest(req, res, 400, "GET and DELETE requests must not have a body");
        return;
      }
      const sessionId = headerValue(req, "mcp-session-id");
      if (!sessionId) {
        sendJson(res, 400, jsonRpcError("Bad Request: missing session"));
        return;
      }
      const session = sessions.get(sessionId);
      if (!session) {
        sendJson(res, 404, jsonRpcError("Session not found"));
        return;
      }
      if (method === "GET" && session.inFlight >= MAX_SESSION_REQUESTS) {
        sendJson(res, 429, jsonRpcError("Too many active External MCP requests"), { "Retry-After": "1" });
        return;
      }
      await withSession(session, () => requestContext.run({ externalClient: session.externalClient }, () => (
        session.transport.handleRequest(req, res)
      )));
      return;
    }

    rejectRequest(req, res, 405, "Method not allowed", undefined, { Allow: "GET, POST, DELETE" });
  }

  async function onRequest(req, res, requestGeneration) {
    try {
      await routeRequest(req, res, requestGeneration);
    } catch (error) {
      if (!res.headersSent) {
        sendJson(res, 500, jsonRpcError(error?.message || "Internal error"));
      }
    }
  }

  async function startUnlocked({ host, port }) {
    const nextGeneration = ++generation;
    await stopUnlocked(nextGeneration);
    if (nextGeneration !== generation) return getState();
    listenAddress = host || DEFAULT_EXTERNAL_MCP_HTTP_HOST;
    const server = http.createServer({
      headersTimeout: 30_000,
      requestTimeout: 0,
      connectionsCheckingInterval: 1_000,
    }, (req, res) => {
      void onRequest(req, res, nextGeneration);
    });
    // Execution/SSE can run longer than the upload deadline; never apply it
    // to an accepted request. Bound connection slots and header/body ingestion instead.
    server.timeout = 0;
    server.maxConnections = MAX_CONNECTIONS;
    const ownedSockets = trackConnections(server);
    try {
      await new Promise((resolve, reject) => {
        const fail = (error) => {
          server.off("listening", succeed);
          reject(error);
        };
        const succeed = () => {
          server.off("error", fail);
          resolve();
        };
        server.once("error", fail);
        server.once("listening", succeed);
        server.listen(port, listenAddress);
      });
    } catch (error) {
      await closeHttpServer(server, ownedSockets);
      throw error;
    }
    if (nextGeneration !== generation) {
      await closeHttpServer(server, ownedSockets);
      return getState();
    }
    httpServer = server;
    activeSockets = ownedSockets;
    startSessionSweep();
    const address = server.address();
    listenPort = address && typeof address === "object" ? address.port : port;
    return getState();
  }

  async function stopUnlocked(expectedGeneration) {
    stopSessionSweep();
    const server = httpServer;
    const ownedSockets = activeSockets;
    httpServer = null;
    activeSockets = new Set();
    listenPort = null;
    await Promise.all([
      closeSessions(),
      server ? closeHttpServer(server, ownedSockets) : Promise.resolve(),
    ]);
    if (expectedGeneration != null && expectedGeneration !== generation) return;
  }

  function start(options) {
    const run = () => startUnlocked(options || {});
    const result = startChain.then(run, run);
    startChain = result.then(() => {}, () => {});
    return result;
  }

  function stop() {
    const nextGeneration = ++generation;
    const run = () => stopUnlocked(nextGeneration);
    const result = startChain.then(run, run);
    startChain = result.then(() => {}, () => {});
    return result;
  }

  function getState() {
    return {
      listening: Boolean(httpServer),
      host: listenAddress,
      port: listenPort,
    };
  }

  return {
    start,
    stop,
    getState,
    DEFAULT_EXTERNAL_MCP_HTTP_PORT,
  };
}

module.exports = {
  createExternalMcpHttpServer,
  ExternalMcpHttpClient,
};
