const assert = require("node:assert/strict");
const { test } = require("node:test");
const { randomBytes, randomUUID } = require("node:crypto");
const { createOrbitTeams } = require("./orbitTeams.cjs");
const { createIdentity, deriveAccountKey } = require("./orbitTeamCrypto.cjs");

const opaque = () => randomBytes(32).toString("base64url");
const email = randomUUID() + "@example.invalid";
const password = opaque(), token = opaque();
const owner = { id: randomUUID(), email };
const json = (data,status=200) => new Response(JSON.stringify(data),{status});

test("first team identity enrollment completes the browser gate before creating any identity", async () => {
  const id=randomUUID(),pollToken=opaque(),expiresAt=Date.now()+300000;
  const origin="https://example.invalid";const url=origin+"/login-verification.html#"+id;
  const flow={challengeId:id,challengeUrl:url,pollToken,expiresAt,siteKey:opaque()};
  let ready=false,checks=0,writes=0;const opened=[],shortSession=opaque();
  const teams=createOrbitTeams({origin,openExternal:async u=>opened.push(u),fetch:async(u,opts)=>{
    assert.equal(new URL(u).origin,origin);
    const p=new URL(u).pathname;
    if(p==="/api/auth/me") return json(owner);
    if(p==="/api/identity" && opts.method==="GET") return json({});
    if(p==="/api/auth/login/captcha/poll") {
      assert.deepEqual(JSON.parse(opts.body),{challengeId:id,pollToken});
      return json({status:ready?"ready":"pending"});
    }
    if(p==="/api/auth/login"){
      checks++;const b=JSON.parse(opts.body);
      if(!b.captchaProof) return json({code:"captcha_required",captcha:flow},403);
      assert.deepEqual(b.captchaProof,{challengeId:id,pollToken});
      return json({token:shortSession,user:owner});
    }
    if(p==="/api/auth/logout"){assert.equal(opts.headers.Authorization,"Bearer "+shortSession);return json({});}
    if(p==="/api/identity" && opts.method==="PUT"){writes++;return json({});}
    assert.fail("unexpected mock endpoint");
  }});
  try{
    const start={kind:"unlock",password};
    assert.deepEqual(await teams.run(3,token,start),{type:"human",challengeId:id,expiresAt});
    await assert.rejects(teams.run(4,token,{kind:"openUnlockVerification",captchaId:id}),/TEAM_CAPTCHA_EXPIRED/);
    await teams.run(3,token,{kind:"openUnlockVerification",captchaId:id});
    assert.deepEqual(opened,[url]);
    await assert.rejects(teams.run(3,token,{...start,captchaId:id}),/TEAM_CAPTCHA_PENDING/);
    assert.deepEqual([checks,writes],[1,0]);
    ready=true;
    await teams.run(3,token,{...start,captchaId:id});
    assert.deepEqual([checks,writes],[2,1]);
    await assert.rejects(teams.run(3,token,{...start,captchaId:id}),/TEAM_CAPTCHA_EXPIRED/);
  }finally{teams.lockAll();}
});

test("team creation distinguishes a verified-email requirement from missing role permissions", async () => {
  const sync=await deriveAccountKey(password,email,"sync");
  const fixture=createIdentity(sync);sync.fill(0);
  const teams=createOrbitTeams({fetch:async(url,opts)=>{
    const p=new URL(url).pathname;
    if(p==="/api/auth/me") return json(owner);
    if(p==="/api/identity" && opts.method==="GET") {
      return json({publicKey:fixture.identity.publicKey,encPrivateKey:fixture.encPrivateKey});
    }
    if(p==="/api/teams" && opts.method==="POST") return json({code:"EMAIL_VERIFICATION_REQUIRED"},403);
    assert.fail("unexpected mock endpoint");
  }});
  try{
    await teams.run(1,token,{kind:"unlock",password});
    await assert.rejects(teams.run(1,token,{kind:"create",name:"Demo"}),/TEAM_EMAIL_VERIFICATION_REQUIRED/);
  }finally{teams.lockAll();}
});
