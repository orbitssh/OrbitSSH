"use strict";
const pool = require("../sshConnectionPool.cjs");
const verifier = require("../hostKeyVerifier.cjs");
const observed = new WeakMap();
const adoptionKeys = new WeakMap();
const manual = () => Object.assign(new Error("Interactive SSH login required"), {code:"FLEET_LOGIN"});
const route = options => [...(options.jumpHosts || []), options];
// Only a digest of route/auth policy and actually observed public fingerprints survive.
function noteAcceptedKeys(conn, keys, profile) {
  if (conn && profile) adoptionKeys.set(conn,pool.buildChannelAdoptionKey(pool.buildConnectionReuseEndpoint(profile)));
  if (conn && Array.isArray(keys) && keys.length) observed.set(conn,keys.map(({hostname,port,keyType,fingerprint})=>({hostname,port,keyType,fingerprint})));
}
function canBorrow(transport, options) {
  const accepted=observed.get(transport?.conn);
  return !!accepted && route(options).every(h=>accepted.some(k=>String(k.hostname).trim().toLowerCase()===String(h.hostname).trim().toLowerCase()
    && (k.port||22)===(h.port||22) && verifier.classifyHostKey({...k,knownHosts:options.knownHosts}).status==="trusted"));
}
function findActiveTerminal(sessions,options) {
  if(!sessions?.size || options.singleChannelSsh || options.agentForwarding)return null;
  const expected=pool.buildChannelAdoptionKey(pool.buildConnectionReuseEndpoint(options));
  for(const session of sessions.values()){
    const t=session?.connRef;
    if(!t||t.state!=="live"||t.endpoint?.singleChannelSsh||!expected||adoptionKeys.get(t.conn)!==expected||!canBorrow(t,options))continue;
    if(pool.findTransportById(t.id)===t)return t;
  }return null;
}
function nonInteractiveFactor(h) {
  if(h.requiresMfa||h.totp||h.certificate||h.authMethod==="certificate"||h.keySource==="reference"||h.identityFilePaths?.length||h.identityAgent||h.useSshAgent===true)throw manual();
  if(h.authMethod!=="password" && h.privateKey)return {type:"publickey",key:h.privateKey,passphrase:h.passphrase||undefined};
  if((h.authMethod==="auto"||h.authMethod==="password"||!h.authMethod)&&typeof h.password==="string"&&h.password)return {type:"password",password:h.password};
  throw manual();
}
// No shell, default key discovery, command proxy, MFA submission, or password retries.
// Explicit jumps use the previous authenticated hop; never fall back to direct TCP.
async function dialFleetTransport(_event,options,deps) {
 const signal=options._passphraseSignal,hops=route(options);
 if(hops.length>12 || !Array.isArray(options.knownHosts)||!options.knownHosts.length)throw manual();
 const factors=hops.map(nonInteractiveFactor),proxy=hops[0].proxy || options.proxy;
 if((proxy&&!["http","socks5"].includes(proxy.type))||hops.slice(1,-1).some(h=>h.proxy))throw manual();
 const owned=new Set(),accepted=[];
 let successful=false,closed=false;
 const destroy=()=>{for(const obj of owned){try{obj.destroy?.();}catch{}}};
 const track=obj=>{if(!closed&&!signal?.aborted)owned.add(obj);else obj.destroy?.();};
 const watch=(work,ms)=>new Promise((resolve,reject)=>{
   let done=false;
   const end=(fn,v)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener("abort",abort);fn(v);};
   const abort=()=>end(reject,new Error("Monitor stopped"));
   const timer=setTimeout(()=>end(reject,Object.assign(new Error("SSH route timed out"),{code:"ETIMEDOUT"})),ms);timer.unref?.();
   signal?.addEventListener("abort",abort,{once:true});
   if(signal?.aborted){abort();return;}
   Promise.resolve().then(()=>{if(done)throw new Error("Monitor stopped");return work();}).then(v=>end(resolve,v),e=>end(reject,e));
 });
 signal?.addEventListener("abort",destroy,{once:true});
 try{
   let previous=null,sock=null;const chain=[];
   for(let i=0;i<hops.length;i++){
     const h=hops[i],port=h.port||22,username=h.username||"root",factor=factors[i];
     let sent=false;
     if(previous)sock=await watch(()=>new Promise((resolve,reject)=>previous.forwardOut("127.0.0.1",0,h.hostname,port,(err,s)=>{if(err)reject(err);else{track(s);resolve(s);}})),10000);
     else if(proxy)sock=await watch(()=>deps.createProxySocket(proxy,h.hostname,port,{timeoutMs:10000,onSocket:track}),10000);
     const conn=new deps.Client();track(conn);
     const cfg={...(sock?{sock}:{host:h.hostname,port}),username,readyTimeout:15000,tryKeyboard:false,
       keepaliveInterval:Math.max(0,Number(h.keepaliveInterval??options.keepaliveInterval)||0)*1000,
       keepaliveCountMax:h.keepaliveCountMax??options.keepaliveCountMax??10,
       algorithms:deps.buildAlgorithms(h.legacyAlgorithms??options.legacyAlgorithms,{skipEcdsaHostKey:h.skipEcdsaHostKey,algorithmOverrides:h.algorithmOverrides}),
       hostVerifier:verifier.createHostVerifier({hostname:h.hostname,port,knownHosts:options.knownHosts,verifyHostKeys:true,unattended:true,onAccepted:k=>accepted.push(k)}),
       authHandler:(available,partial,cb)=>{if(available===null)return cb("none");
         if(partial||sent||!available?.includes(factor.type))return cb(false);sent=true;return cb({...factor,username});}
     };
     await watch(()=>new Promise((resolve,reject)=>{
       const err=e=>reject(e),close=()=>reject(Object.assign(new Error("SSH closed"),{code:sent?"FLEET_LOGIN":"ECONNRESET"}));
       conn.once("ready",()=>{conn.removeListener("error",err);conn.removeListener("close",close);resolve();});
       conn.on("error",()=>{});conn.once("error",err);conn.once("close",close);conn.connect(cfg);
     }),16000).catch(e=>{if(sent||/host verification|authentication|privatekey|passphrase/i.test(e.message||""))throw manual();throw e;});
     previous=conn;chain.push(conn);
   }
   if(signal?.aborted)throw new Error("Monitor stopped");
   const conn=chain.pop();noteAcceptedKeys(conn,accepted,options);
   const transport=pool.createTransport({conn,chainConnections:chain,endpoint:pool.buildConnectionReuseEndpoint(options)});
   transport.allowIdlePark=false;successful=true;return {transport};
 }finally{closed=true;signal?.removeEventListener("abort",destroy);if(!successful)destroy();owned.clear();}
}
module.exports={findActiveTerminal,canBorrow,noteAcceptedKeys,dialFleetTransport,nonInteractiveFactor};
