const assert = require("node:assert/strict");
const { pbkdf2Sync, randomBytes, randomInt, randomUUID } = require("node:crypto");
const { test } = require("node:test");
const { EventEmitter } = require("node:events");
const { createOrbitCloudAuth, ORBIT_CLOUD_ORIGIN, BACKUP_PATH } = require("./orbitCloudAuth.cjs");

// All authentication-looking input is generated in memory. These tests inject
// an inert response handler; no network, real provider or stored credential.
const fresh = () => randomBytes(32).toString("base64url");
const email = randomUUID() + "@example.invalid";
const password = fresh(), token = fresh(), mfaChallenge = fresh();
const totpResponse = String(randomInt(100000, 1000000)), yubiResponse = fresh();
const account = { token, user: { id: randomUUID(), email } };
const input = { email, password };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status });

test("Orbit login and MFA recheck secure storage before any provider call", async () => {
  const handlers = new Map();
  let ready = true, backend = "gnome_libsecret", calls = 0;
  require("./cloudSyncBridge.cjs").registerHandlers({ handle: (name, fn) => handlers.set(name, fn) }, {
    safeStorage: { isEncryptionAvailable: () => ready, getSelectedStorageBackend: () => backend },
    net: { fetch: async url => {
      calls++;
      return new URL(url).pathname === "/api/auth/login"
        ? json({totpRequired: true, challenge: mfaChallenge, mfaMethods: ["totp"]})
        : json(account);
    } }
  }, {isTrustedWindow: () => true, isLocked: () => false});
  const frame = {url: "app://netcatty"};
  const sender = Object.assign(new EventEmitter(), {mainFrame: frame, isDestroyed: () => false});
  const event = {sender,senderFrame:frame};
  const login = handlers.get("netcatty:cloudSync:orbit:login");
  const verify = handlers.get("netcatty:cloudSync:orbit:verify");
  const challenge = await login(event,input);
  const answer = {...challenge,method:"totp",code:totpResponse};
  ready = false;
  assert.throws(() => login(event,input), /ORBIT_STORAGE_UNAVAILABLE/);
  assert.throws(() => verify(event,answer), /ORBIT_STORAGE_UNAVAILABLE/);
  ready = true;
  if (process.platform === "linux") {
    for (backend of ["unknown","basic_text","unrecognized"]) {
      assert.throws(() => login(event,input), /ORBIT_STORAGE_UNAVAILABLE/);
      assert.throws(() => verify(event,answer), /ORBIT_STORAGE_UNAVAILABLE/);
    }
    backend = "gnome_libsecret";
  }
  assert.equal(calls,1);
  assert.equal((await verify(event,answer)).token,token);
  assert.equal(calls,2);
});

test("login derives the Orbit auth key and only sends it to the configured origin", async () => {
  const auth = createOrbitCloudAuth(async (url, request) => {
    assert.equal(url, ORBIT_CLOUD_ORIGIN + "/api/auth/login");
    assert.equal(request.redirect, "error");
    assert.equal(request.credentials, "omit");
    const body = JSON.parse(request.body);
    assert.equal(body.email,email);
    assert.equal(body.authKey,pbkdf2Sync(password,"auth:"+email,210000,32,"sha256").toString("base64"));
    assert.equal(Object.hasOwn(body,"password"),false);
    return json(account);
  });
  assert.deepEqual(await auth.login({email:" "+email.toUpperCase()+" ",password}), {
    type:"connected",token,endpoint:ORBIT_CLOUD_ORIGIN+BACKUP_PATH,email
  });
});

test("the password phase issues a challenge and both second factors use their correct endpoints", async () => {
  const seen=[];
  const auth=createOrbitCloudAuth(async(url, request)=>{
    const path=new URL(url).pathname;
    seen.push([path,JSON.parse(request.body)]);
    if(path==="/api/auth/login") return json({totpRequired:true,challenge:mfaChallenge,mfaMethods:["totp","yubiotp","unknown"]});
    return json(account);
  });
  const challenge=await auth.login(input);
  assert.deepEqual(challenge,{type:"challenge",challenge:mfaChallenge,methods:["totp","yubiotp"]});
  assert.equal((await auth.verify({...challenge,method:"totp",code:" "+totpResponse+" "})).token,token);
  assert.equal((await auth.verify({...challenge,method:"yubiotp",code:yubiResponse})).token,token);
  assert.deepEqual(seen.slice(1),[
    ["/api/auth/login/totp",{challenge:mfaChallenge,code:totpResponse}],
    ["/api/auth/login/yubiotp",{challenge:mfaChallenge,otp:yubiResponse}],
  ]);
});

test("API and network errors expose a safe stable code and logout revokes only the session token", async () => {
  const denied=createOrbitCloudAuth(async()=>json({code:"BAD_CREDENTIALS",error:fresh()},401));
  await assert.rejects(denied.login(input),{message:"BAD_CREDENTIALS"});
  const offline=createOrbitCloudAuth(async()=>{throw new Error(fresh());});
  await assert.rejects(offline.login(input),{message:"ORBIT_NETWORK_ERROR"});
  const logout=createOrbitCloudAuth(async(url,request)=>{
    assert.equal(url,ORBIT_CLOUD_ORIGIN+"/api/auth/logout");
    assert.equal(request.headers.Authorization,"Bearer "+token);
    assert.equal(request.body,undefined);
    return new Response(null,{status:204});
  });
  await logout.logout(token);
});

test("loads backup entitlement from the existing OrbitSSH account endpoint",async()=>{
 const expiry=Date.now()+86400000;
 const auth=createOrbitCloudAuth(async(url,request)=>{
   assert.equal(url,ORBIT_CLOUD_ORIGIN+"/api/auth/me"); assert.equal(request.method,"GET");
   assert.equal(request.headers.Authorization,"Bearer "+token);assert.equal(request.body,undefined);
   return json({plan:"pro",planExpiresAt:expiry,email});
 });
 assert.deepEqual(await auth.account(token),{plan:"pro",planExpiresAt:expiry});
});

test("distinguishes revoked sessions from unverified subscription data",async()=>{
 const revoked=createOrbitCloudAuth(async()=>json({code:"SESSION_REVOKED"},401));
 const partial=createOrbitCloudAuth(async()=>json({plan:"pro"}));
 await assert.rejects(revoked.account(token),{message:"SESSION_EXPIRED"});
 await assert.rejects(partial.account(token),{message:"ORBIT_ACCOUNT_STATUS_UNAVAILABLE"});
});

test("device summary excludes web sessions and does not expose session IDs",async()=>{
 const desktopName="Desktop",webName="Browser",desktopId=randomUUID(),webId=randomUUID();
 const auth=createOrbitCloudAuth(async(url,request)=>{
   assert.equal(url,ORBIT_CLOUD_ORIGIN+"/api/auth/sessions");
   assert.equal(request.headers.Authorization,"Bearer "+token);
   return json({sessions:[{kind:"desktop",deviceName:desktopName,id:desktopId,current:true,lastSeenAt:123},
      {kind:"web",deviceName:webName,id:webId}]});
 });
 assert.deepEqual(await auth.devices(token),[{name:desktopName,current:true,lastSeenAt:123}]);
});
