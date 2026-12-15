const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { getTempFilePath } = require("../bridges/tempDirBridge.cjs");
const { createWorkspacePaths } = require("./workspaceHandoff.cjs");
const { createLockedReset } = require("./lockedReset.cjs");
const { createProfileReset } = require("./profileReset.cjs");

function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(getTempFilePath("fixture-reset") + "-"));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const paths = createWorkspacePaths(path.join(dir, "OrbitSSH Desktop"));
  for (const profile of [paths.primary, paths.cover, paths.handoffs]) {
    fs.mkdirSync(profile, {mode:0o700});
    fs.writeFileSync(path.join(profile, "app-lock-settings.json"), "fixture");
    fs.writeFileSync(path.join(profile, "mock-vault"), "test-only");
  }
  return {dir, paths, reset:createProfileReset(dir)};
}

function controller(answers, authenticate, prepare, state = {locked:true, version:1}) {
  const senderFrame = { url:"app://netcatty/index.html" };
  const sender = {mainFrame:senderFrame, isDestroyed:()=>false};
  const win = {webContents:sender, isDestroyed:()=>false};
  const request = createLockedReset({
    getState:()=>({...state}), getWindows:()=>[win], busy:()=>false,
    confirm:async (parent,options)=>{
      assert.equal(parent,win);
      assert.equal(options.defaultId,0);
      assert.equal(options.cancelId,0);
      assert.match(options.detail,/不可撤销/);
      return {response:answers.shift()};
    },
    authenticate, prepare, commit:stage=>stage(),
  });
  return () => request({sender,senderFrame}, "zh-CN");
}

test("either cancel, missing system authentication, error or stale lock leaves all data intact",async t=>{
  const {paths,reset}=fixture(t);
  let prompts=0;
  const prepare=()=>reset.prepare(paths.primary);
  for(const answers of [[0],[1,0]]) {
    assert.equal(await controller(answers,async()=>{prompts++;return true;},prepare)(),"cancel");
  }
  assert.equal(prompts,0);
  for(const auth of [async()=>false,async()=>{throw Error("unsupported");},async()=>undefined]){
    assert.equal(await controller([1,1],auth,prepare)(),"failed");
  }
  const state={locked:true,version:1};
  assert.equal(await controller([1,1],async()=>{state.version++;return true;},prepare,state)(),"failed");
  assert.equal(reset.recover(),null);
  assert.equal(fs.readFileSync(path.join(paths.primary,"mock-vault"),"utf8"),"test-only");
});

for (const slot of ["primary","cover"]) test("only confirmed current profile is cleared: "+slot,async t=>{
  const {paths,dir,reset}=fixture(t);
  const target=paths[slot], other=slot==="primary"?paths.cover:paths.primary;
  const external=path.join(dir,"external");
  fs.mkdirSync(external);
  for(const name of ["mock-keychain","external-backup","ssh-key"]) fs.writeFileSync(path.join(external,name),"protected");
  fs.symlinkSync(external,path.join(target,"external-link"));
  fs.mkdirSync(path.join(target,"Local Storage"));
  fs.writeFileSync(path.join(target,"Local Storage","mock-token"),"encrypted-fixture");
  fs.writeFileSync(path.join(paths.handoffs,"mock-protection"),"pending");
  const run=controller([1,1],async()=>true,()=>reset.prepare(target));
  assert.equal(await run(),"accepted");
  assert(fs.statSync(target).isFile());
  assert.equal(createProfileReset(dir).recover(),slot);
  assert(!fs.existsSync(target));
  assert.equal(reset.recover(),null);
  assert(fs.existsSync(path.join(other,"mock-vault")));
  assert(fs.existsSync(path.join(paths.handoffs,"mock-protection")));
  for(const name of ["mock-keychain","external-backup","ssh-key"]) assert.equal(fs.readFileSync(path.join(external,name),"utf8"),"protected");
});

test("an interrupted cleanup remains fenced and retries only its detached tree", t=>{
  const {paths,reset}=fixture(t);
  reset.prepare(paths.primary)();
  const retired=path.join(paths.handoffs,"local-reset-v1.retired");
  const actual=fs.unlinkSync;
  try {
    fs.unlinkSync=file=>{
      if(file===path.join(retired,"mock-vault")) throw Error("fixture-IO");
      return actual(file);
    };
    assert.throws(()=>reset.recover(),/fixture-IO/);
  } finally { fs.unlinkSync=actual; }
  assert(fs.statSync(paths.primary).isFile());
  assert.equal(reset.recover(),"primary");
  assert(!fs.existsSync(retired));
});

test("wrong root and changed or redirected profile cannot be staged", t=>{
  const {dir,paths,reset}=fixture(t);
  assert.throws(()=>reset.prepare(dir));
  const stage=reset.prepare(paths.primary);
  fs.renameSync(paths.primary,path.join(dir,"preserved"));
  fs.symlinkSync(paths.cover,paths.primary);
  assert.throws(stage);
  assert.throws(()=>reset.prepare(paths.primary));
  assert(fs.existsSync(path.join(paths.cover,"mock-vault")));
  assert.equal(reset.recover(),null);
});
