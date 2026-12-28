const { pbkdf2 } = require("node:crypto");
const { promisify } = require("node:util");

const { readCaptcha } = require("./orbitCloudHumanLogin.cjs");

const derive = promisify(pbkdf2);
const ORBIT_CLOUD_ORIGIN = "https://orbitssh.com";
const BACKUP_PATH = "/api/sync/desktop/v1/vault";
const MFA_METHODS = new Set(["totp", "yubiotp"]);

function createOrbitCloudAuth(fetch, origin = ORBIT_CLOUD_ORIGIN) {
  async function request(path, { body, token, locale, method = "POST" } = {}) {
    let response;
    try {
      response = await fetch(new URL(path, origin).href, {
        method,
        headers: {
          "Accept": "application/json",
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(typeof locale === "string" && /^[a-z-]{2,16}$/i.test(locale) ? { "Accept-Language": locale } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new Error("ORBIT_NETWORK_ERROR");
    }
    if (path === "/api/auth/logout" && response.ok) {
      await response.body?.cancel();
      return;
    }
    const data = await response.json().catch(() => null);
    if (path === "/api/auth/login" && response.status === 403 && data?.code === "captcha_required") {
      return readCaptcha(data.captcha, origin);
    }
    if (path === "/api/auth/login/captcha/poll" && [400, 410].includes(response.status)) {
      throw new Error("ORBIT_CAPTCHA_EXPIRED");
    }
    if (!response.ok || !data || typeof data !== "object") {
      if (path === "/api/auth/me" && response.status === 401) throw new Error("SESSION_EXPIRED");
      // Only expose a stable code from the service. Never surface raw bodies or headers.
      const code = typeof data?.code === "string" && /^[A-Z_]{3,50}$/.test(data.code)
        ? data.code
        : "ORBIT_LOGIN_FAILED";
      throw new Error(code);
    }
    // This discriminant is private to the 403 handler; never trust a lookalike
    // success body to supply an external-browser URL.
    if (data.type === "human") throw new Error("ORBIT_LOGIN_FAILED");
    return data;
  }

  function completeLogin(data) {
    if (typeof data.token !== "string" || !data.token || typeof data.user?.id !== "string") {
      throw new Error("ORBIT_LOGIN_FAILED");
    }
    return {
      type: "connected",
      token: data.token,
      endpoint: new URL(BACKUP_PATH, origin).href,
      email: typeof data.user.email === "string" ? data.user.email : "",
    };
  }

  return {
    async login(input, captchaProof) {
      const email = typeof input?.email === "string" ? input.email.trim().toLowerCase() : "";
      const password = input?.password;
      if (!email || email.length > 320 || typeof password !== "string" || !password || password.length > 4096) {
        throw new Error("BAD_CREDENTIALS");
      }
      const key = await derive(password, `auth:${email}`, 210_000, 32, "sha256");
      let data;
      try {
        data = await request("/api/auth/login", {
          body: { email, ...(captchaProof ? { captchaProof } : {}), authKey: key.toString("base64"), deviceName: "OrbitSSH · " + ({ darwin: "Mac", win32: "Windows", linux: "Linux" }[process.platform] || "Desktop") },
          locale: input.locale,
        });
      } finally {
        key.fill(0);
      }
      if (data.type === "human") return data;
      if (data.totpRequired === true) {
        const methods = Array.isArray(data.mfaMethods)
          ? data.mfaMethods.filter((method) => MFA_METHODS.has(method))
          : ["totp"];
        if (!methods.length || typeof data.challenge !== "string" || !data.challenge) {
          throw new Error("ORBIT_MFA_UNAVAILABLE");
        }
        return { type: "challenge", challenge: data.challenge, methods };
      }
      return completeLogin(data);
    },
    async pollCaptcha(proof) {
      const data = await request("/api/auth/login/captcha/poll", { body: proof });
      if (data.status !== "pending" && data.status !== "ready") throw new Error("ORBIT_CAPTCHA_UNAVAILABLE");
      return data.status;
    },
    async verify(input) {
      if (!MFA_METHODS.has(input?.method) || typeof input.challenge !== "string" || !input.challenge) {
        throw new Error("CHALLENGE_EXPIRED");
      }
      const code = typeof input.code === "string" ? input.code.trim() : "";
      if (!code || code.length > 256 || input.challenge.length > 8192) throw new Error("ORBIT_MFA_INVALID");
      const { method, challenge } = input;
      const payload = method === "yubiotp" ? { challenge, otp: code } : { challenge, code };
      return completeLogin(await request(`/api/auth/login/${method}`, { body: payload, locale: input.locale }));
    },
    async devices(token) {
      if (typeof token !== "string" || !token || token.length > 8192) throw new Error("SESSION_EXPIRED");
      const { sessions } = await request("/api/auth/sessions", { method: "GET", token });
      return sessions.filter(row => row.kind === "desktop").map(row => ({
        name: typeof row.deviceName === "string" ? row.deviceName.slice(0, 80) : "OrbitSSH",
        current: row.current === true, lastSeenAt: Number(row.lastSeenAt),
      }));
    },
    async account(token) {
      if (typeof token !== "string" || !token || token.length > 8192) throw new Error("SESSION_EXPIRED");
      const { plan, planExpiresAt } = await request("/api/auth/me", { method: "GET", token });
      if (!["free", "pro", "team"].includes(plan)
        || (planExpiresAt !== null && !Number.isSafeInteger(planExpiresAt))) {
        throw new Error("ORBIT_ACCOUNT_STATUS_UNAVAILABLE");
      }
      return { plan, planExpiresAt };
    },
    async logout(token) {
      if (typeof token === "string" && token) await request("/api/auth/logout", { token });
    },
  };
}

module.exports = { BACKUP_PATH, ORBIT_CLOUD_ORIGIN, createOrbitCloudAuth };
