const assert = require("node:assert/strict");
const test = require("node:test");
const { registerHandlers } = require("./googleAuthBridge.cjs");

test("Google exchange and refresh ignore client secrets from older renderers", async () => {
  const handlers = new Map();
  const requests = [];
  registerHandlers({ handle: (key, fn) => handlers.set(key, fn) }, {
    net: {
      async fetch(url, options) {
        assert.equal(url, "https://oauth2.googleapis.com/token");
        requests.push(new URLSearchParams(options.body));
        return Response.json({ access_token: "mock-access", expires_in: 3600 });
      },
    },
  });
  const legacy = { clientId: "public-id", clientSecret: "ignored" };
  const exchange = await handlers.get("netcatty:google:oauth:exchange")(null, {
    ...legacy, code: "mock-code", codeVerifier: "mock-verifier", redirectUri: "http://localhost/",
  });
  const refresh = await handlers.get("netcatty:google:oauth:refresh")(null, {
    ...legacy, refreshToken: "mock-refresh",
  });
  assert.equal(exchange.accessToken, "mock-access");
  assert.equal(refresh.refreshToken, "mock-refresh");
  assert.equal(requests.length, 2);
  assert.equal(requests[0].get("code_verifier"), "mock-verifier");
  assert.equal(requests[1].get("refresh_token"), "mock-refresh");
  for (const request of requests) {
    assert.equal(request.get("client_id"), legacy.clientId);
    assert.equal(request.has("client_secret"), false);
  }
});
