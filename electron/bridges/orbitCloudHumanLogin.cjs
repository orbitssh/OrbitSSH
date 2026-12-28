const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const SECRET = /^[A-Za-z0-9_-]{43}$/;
const MAX_LIFETIME = 11 * 60_000;
const fail = (code) => { throw new Error(code); };

function readCaptcha(raw, origin, now = Date.now()) {
  if (!raw || typeof raw.challengeId !== "string" || !ID.test(raw.challengeId) ||
      typeof raw.pollToken !== "string" || !SECRET.test(raw.pollToken) ||
      !Number.isSafeInteger(raw.expiresAt) || raw.expiresAt <= now || raw.expiresAt - now > MAX_LIFETIME) {
    return fail("ORBIT_CAPTCHA_UNAVAILABLE");
  }
  const url = new URL("/login-verification.html", origin);
  url.hash = raw.challengeId;
  if (url.protocol !== "https:" || url.username || url.password || raw.challengeUrl !== url.href) {
    return fail("ORBIT_CAPTCHA_UNAVAILABLE");
  }
  return { type: "human", challengeId: raw.challengeId, pollToken: raw.pollToken, expiresAt: raw.expiresAt, url: url.href };
}

// Private continuation tokens stay in the main process. Each flow belongs to one
// top-level renderer and login identity, and is retired on lock/navigation/close.
function createHumanLoginController({ auth, allowed, openExternal, now = Date.now }) {
  let owners = new WeakMap();
  const monitored = new WeakSet();
  const key = email => typeof email === "string" ? email.trim().toLowerCase() : "";
  const senderFor = (event) => {
    if (!allowed(event)) return fail("ORBIT_LOGIN_UNAVAILABLE");
    const s = event.sender;
    if (!monitored.has(s)) {
      monitored.add(s);
      s.once("destroyed", () => owners.delete(s));
      s.on("did-navigate", () => owners.delete(s));
    }
    return s;
  };
  const current = (s, tag) => owners.get(s) === tag;
  const get = (s, id) => {
    const tag = owners.get(s);
    if (!tag?.flow || tag.flow.challengeId !== id) return fail("ORBIT_CAPTCHA_EXPIRED");
    if (tag.flow.expiresAt <= now()) { owners.delete(s); return fail("ORBIT_CAPTCHA_EXPIRED"); }
    return tag;
  };
  return {
    clear() { owners = new WeakMap(); },
    async login(event, input) {
      const s = senderFor(event);
      const email = key(input?.email);
      let proof;
      if (input?.captchaId !== undefined) {
        const tag = get(s, input.captchaId);
        if (tag.email !== email) return fail("ORBIT_CAPTCHA_EXPIRED");
        if (!tag.ready) return fail("ORBIT_CAPTCHA_PENDING");
        proof = { challengeId: tag.flow.challengeId, pollToken: tag.flow.pollToken };
      }
      const tag = { email, pendingId: input?.captchaId };
      owners.set(s, tag); // consumes any prior proof once, before the network request
      let result;
      try {
        result = await auth.login({ email, password: input?.password, locale: input?.locale }, proof);
      } catch (err) {
        if (current(s, tag)) owners.delete(s);
        throw err;
      }
      if (!current(s, tag) || !allowed(event)) {
        if (result.type === "connected") void auth.logout(result.token).catch(() => {});
        return fail("ORBIT_LOGIN_UNAVAILABLE");
      }
      tag.pendingId = undefined;
      if (result.type === "challenge") { tag.mfa = result; return result; }
      if (result.type !== "human") { owners.delete(s); return result; }
      tag.flow = result;
      return { type: "human", challengeId: result.challengeId, expiresAt: result.expiresAt };
    },
    async verify(event, input) {
      const s = senderFor(event);
      const tag = owners.get(s);
      if (!tag?.mfa || tag.mfa.challenge !== input?.challenge ||
          !tag.mfa.methods.includes(input?.method)) return fail("CHALLENGE_EXPIRED");
      if (tag.verifying) return fail("ORBIT_LOGIN_UNAVAILABLE");
      tag.verifying = true;
      try {
        const result = await auth.verify(input);
        if (!current(s, tag) || !allowed(event)) {
          void auth.logout(result.token).catch(() => {});
          return fail("ORBIT_LOGIN_UNAVAILABLE");
        }
        owners.delete(s);
        return result;
      } catch (err) {
        if (current(s, tag) && ["CHALLENGE_EXPIRED", "CHALLENGE_USED"].includes(err?.message)) owners.delete(s);
        throw err;
      } finally {
        tag.verifying = false;
      }
    },
    async action(event, action, id) {
      const s = senderFor(event);
      if (action === "cancel") {
        const tag = owners.get(s);
        if (!tag || typeof id !== "string" ||
            ![tag.flow?.challengeId, tag.pendingId, tag.mfa?.challenge].includes(id)) {
          return fail("ORBIT_CAPTCHA_EXPIRED");
        }
        owners.delete(s);
        return "cancelled";
      }
      const tag = get(s, id);
      if (action === "open") {
        try { await openExternal(tag.flow.url); } catch { return fail("ORBIT_CAPTCHA_BROWSER_FAILED"); }
        return "opened";
      }
      if (action !== "poll") return fail("ORBIT_CAPTCHA_UNAVAILABLE");
      let status;
      try {
        status = await auth.pollCaptcha({ challengeId: id, pollToken: tag.flow.pollToken });
      } catch (err) {
        if (err?.message === "ORBIT_CAPTCHA_EXPIRED" && current(s, tag)) owners.delete(s);
        throw err;
      }
      if (!current(s, tag) || !allowed(event) || now() >= tag.flow.expiresAt) return fail("ORBIT_CAPTCHA_EXPIRED");
      tag.ready = status === "ready";
      return status;
    },
  };
}

module.exports = { readCaptcha, createHumanLoginController };
