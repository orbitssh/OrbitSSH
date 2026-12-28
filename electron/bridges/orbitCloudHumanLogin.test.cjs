const test = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes, randomInt, randomUUID } = require("node:crypto");
const opaque = () => randomBytes(32).toString("base64url");
const mockToken = opaque(), mfaChallenge = opaque();
const { EventEmitter } = require("node:events");
const { createOrbitCloudAuth } = require("./orbitCloudAuth.cjs");
const { readCaptcha, createHumanLoginController } = require("./orbitCloudHumanLogin.cjs");

const origin = "https://cloud.example.invalid";
const id = randomUUID();
const pollToken = opaque();
const expiresAt = Date.now() + 300_000;
const flow = { siteKey: opaque(), challengeId: id, pollToken, expiresAt, challengeUrl: origin + "/login-verification.html#" + id };
const challenge = { code: "captcha_required", captcha: flow };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
const input = { email: randomUUID() + "@example.invalid", password: opaque() };

function event() {
  const sender = Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false });
  return { sender, senderFrame: sender.mainFrame };
}

test("server contract yields only a public browser action, then password proof once and existing MFA", async () => {
  let phase = 0;
  let seenPassword = 0;
  let seenPoll = 0;
  const opened = [];
  const auth = createOrbitCloudAuth(async (url, req) => {
    const u = new URL(url);
    assert.equal(u.origin, origin);
    assert.equal(u.search, "");
    assert.equal(req.redirect, "error");
    assert.equal(req.credentials, "omit");
    const body = JSON.parse(req.body);
    assert.equal(Object.hasOwn(body, "password"), false);
    if (u.pathname === "/api/auth/login/captcha/poll") {
      seenPoll++;
      assert.deepEqual(body, { challengeId: id, pollToken });
      return json({ status: phase ? "ready" : "pending" });
    }
    assert.equal(u.pathname, "/api/auth/login");
    seenPassword++;
    if (body.captchaProof) {
      assert.deepEqual(body.captchaProof, { challengeId: id, pollToken });
      return json({ totpRequired: true, challenge: mfaChallenge, mfaMethods: ["totp", "yubiotp"] });
    }
    return json(challenge, 403);
  }, origin);
  const owner = event();
  const ctl = createHumanLoginController({ auth, allowed: ev => ev.senderFrame === ev.sender.mainFrame, openExternal: async u => opened.push(u) });
  const r = await ctl.login(owner, input);
  assert.deepEqual(r, { type:"human", challengeId:id, expiresAt });
  assert.equal(opened.length, 0);
  assert.equal(await ctl.action(owner, "open", id), "opened");
  assert.deepEqual(opened, [flow.challengeUrl]);
  assert.equal(await ctl.action(owner, "poll", id), "pending");
  await assert.rejects(ctl.login(owner, { ...input, captchaId:id }), /ORBIT_CAPTCHA_PENDING/);
  assert.equal(seenPassword, 1);
  phase = 1;
  assert.equal(await ctl.action(owner, "poll", id), "ready");
  assert.equal(seenPassword, 1); // browser + polling alone never signs in
  await assert.rejects(ctl.login(owner, { ...input, email: randomUUID() + "@example.invalid", captchaId:id }), /ORBIT_CAPTCHA_EXPIRED/);
  assert.deepEqual(await ctl.login(owner, { ...input, captchaId:id }), {type:"challenge",challenge:mfaChallenge,methods:["totp","yubiotp"]});
  await assert.rejects(ctl.login(owner, { ...input, captchaId:id }), /ORBIT_CAPTCHA_EXPIRED/);
  assert.deepEqual([seenPassword,seenPoll], [2,2]);
});

test("noncanonical links, malformed tokens, expired and overlong server flow lifetime are refused", () => {
  for (const challengeUrl of [
    "http://cloud.example.invalid/login-verification.html#" + id,
    "https://elsewhere.example.invalid/login-verification.html#" + id,
    origin + "/login-verification.html?next=elsewhere#" + id,
    origin + "/other.html#" + id, origin + "/login-verification.html#" + pollToken,
    "https://" + randomUUID() + "@cloud.example.invalid/login-verification.html#" + id,
  ]) assert.throws(()=>readCaptcha({...flow,challengeUrl},origin), /ORBIT_CAPTCHA_UNAVAILABLE/);
  for(const extra of [{challengeId:opaque().slice(0,2)},{pollToken:opaque().slice(0,2)},{expiresAt:1},{expiresAt:Date.now()+86400000}]) {
    assert.throws(()=>readCaptcha({...flow,...extra},origin), /ORBIT_CAPTCHA_UNAVAILABLE/);
  }
});

test("malformed error/ok bodies cannot drive system browser; poll expiry and unexpected status mapped safely", async () => {
  const responses = [json({type:"human",url:"file:///not-used"}), json({code:"captcha_required",captcha:{...flow,challengeUrl:"https://elsewhere.example.invalid/"}},403),json({},410),json({status:"unknown"})];
  const auth = createOrbitCloudAuth(async()=>responses.shift(),origin);
  await assert.rejects(auth.login(input),/ORBIT_LOGIN_FAILED/);
  await assert.rejects(auth.login(input),/ORBIT_CAPTCHA_UNAVAILABLE/);
  await assert.rejects(auth.pollCaptcha({challengeId:id,pollToken}), /ORBIT_CAPTCHA_EXPIRED/);
  await assert.rejects(auth.pollCaptcha({challengeId:id,pollToken}), /ORBIT_CAPTCHA_UNAVAILABLE/);
});

test("owner isolation, browser failure, cancel, navigation, destruction, global lock and TTL discard proof", async () => {
  let now = Date.now(), trusted = true;
  const auth = { login:async()=>readCaptcha(flow,origin), pollCaptcha:async()=>"ready" };
  const ctl=createHumanLoginController({auth,allowed:()=>trusted,now:()=>now,openExternal:async()=>{throw Error("unsafe details");}});
  const a=event(), b=event();
  await ctl.login(a,input);
  await assert.rejects(ctl.action(b,"poll",id),/ORBIT_CAPTCHA_EXPIRED/);
  await assert.rejects(ctl.action(a,"open",id),/ORBIT_CAPTCHA_BROWSER_FAILED/);
  trusted=false;
  await assert.rejects(ctl.action(a,"poll",id),/ORBIT_LOGIN_UNAVAILABLE/);
  trusted=true;
  for (const invalidate of [()=>ctl.action(a,"cancel",id),()=>a.sender.emit("did-navigate"),()=>ctl.clear(),()=>a.sender.emit("destroyed"),()=>{now=expiresAt;}]) {
    await ctl.login(a,input);
    await invalidate();
    await assert.rejects(ctl.action(a,"poll",id),/ORBIT_CAPTCHA_EXPIRED/);
  }
});

test("late poll and login responses discarded after cancel/lock, and a late session is revoked", async () => {
  let deliver, mode = "challenge"; const revoked=[];
  const auth={ login:async()=>mode==="challenge"?readCaptcha(flow,origin):new Promise(r=>{deliver=r;}),
    pollCaptcha:async()=>new Promise(r=>{deliver=r;}),logout:async t=>{revoked.push(t);} };
  const ctl=createHumanLoginController({auth,allowed:()=>true,openExternal:async()=>{}});
  const e=event();await ctl.login(e,input);
  const wait=ctl.action(e,"poll",id);
  await ctl.action(e,"cancel",id);
  deliver("ready");
  await assert.rejects(wait,/ORBIT_CAPTCHA_EXPIRED/);
  mode="late";
  const login=ctl.login(e,input);
  ctl.clear();
  deliver({type:"connected",token:mockToken});
  await assert.rejects(login,/ORBIT_LOGIN_UNAVAILABLE/);
  assert.deepEqual(revoked,[mockToken]);
});

test("consumed proof cannot be replayed after a failed password; a new login can acquire a new challenge", async () => {
  let attempt = 0;
  const next = { ...flow, challengeId: randomUUID() };
  next.challengeUrl = origin + "/login-verification.html#" + next.challengeId;
  const auth = {
    login: async (_input, proof) => {
      attempt++;
      if (proof) throw new Error("BAD_CREDENTIALS");
      return readCaptcha(attempt === 1 ? flow : next, origin);
    },
    pollCaptcha: async () => "ready",
  };
  const ctl=createHumanLoginController({ auth, allowed: () => true, openExternal: async () => {} });
  const e=event();
  assert.equal((await ctl.login(e,input)).challengeId,id);
  await ctl.action(e,"poll",id);
  await assert.rejects(ctl.login(e,{...input,captchaId:id}),/BAD_CREDENTIALS/);
  await assert.rejects(ctl.login(e,{...input,captchaId:id}),/ORBIT_CAPTCHA_EXPIRED/);
  assert.equal((await ctl.login(e,input)).challengeId,next.challengeId);
  assert.equal(attempt,3);
});

test("MFA challenge stays bound to the initiating window and can retry failed codes, but not after close/lock", async () => {
  let finish;
  let failNext = true;
  const revoked = [];
  const auth = {
    login: async () => ({type:"challenge",challenge:mfaChallenge,methods:["totp","yubiotp"]}),
    verify: async () => {
      if(failNext) { failNext=false;throw new Error("BAD_CODE"); }
      return new Promise(resolve => {finish=resolve;});
    },
    logout: async token => {revoked.push(token);},
  };
  const ctl=createHumanLoginController({auth, allowed:()=>true,openExternal:async()=>{}});
  const a=event(), b=event();
  const answer={challenge:mfaChallenge,method:"totp",code:String(randomInt(100000,1000000))};
  await assert.rejects(ctl.verify(a,answer),/CHALLENGE_EXPIRED/);
  await ctl.login(a,input);
  await assert.rejects(ctl.verify(b,answer),/CHALLENGE_EXPIRED/);
  await assert.rejects(ctl.verify(a,answer),/BAD_CODE/);
  const verifying=ctl.verify(a,{...answer,method:"yubiotp"});
  await assert.rejects(ctl.verify(a,answer),/ORBIT_LOGIN_UNAVAILABLE/);
  await ctl.action(a,"cancel",mfaChallenge);
  finish({type:"connected",token:mockToken});
  await assert.rejects(verifying,/ORBIT_LOGIN_UNAVAILABLE/);
  assert.deepEqual(revoked,[mockToken]);
  await assert.rejects(ctl.verify(a,answer),/CHALLENGE_EXPIRED/);
  await ctl.login(a,input);
  ctl.clear();
  await assert.rejects(ctl.verify(a,answer),/CHALLENGE_EXPIRED/);
});
