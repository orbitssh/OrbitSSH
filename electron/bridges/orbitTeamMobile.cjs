const { createCipheriv, createHash, createPublicKey, randomBytes } = require("node:crypto");
const fields = new Set(["id","label","address","username","port","protocol","password","keyId","privateKey","tags","groupId","createdAt"]);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const mobileId = /^[A-Za-z0-9_-]{43}$/;
const fits = (x,n) => typeof x === "string" && x.length > 0 && x.length <= n && x.trim() === x && !/[\x00-\x1f\x7f]/.test(x);
const fail = (code) => { throw new Error(code); };
const hash = b => createHash("sha256").update(b).digest("base64url");
const safeRevision = n => Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER;
const MOBILE_TEAM_COMMANDS = new Set(["mobileList", "mobilePublish", "mobileRevoke"]);
const base = "/api/sync/mobile/v1/team-hosts";

function bytes(s,max) {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]+$/.test(s) || s.length > max*2) fail("TEAM_MOBILE_BAD_PAIRING");
  const b = Buffer.from(s,"base64url");
  if (b.length > max || b.toString("base64url") !== s) { b.fill(0); fail("TEAM_MOBILE_BAD_PAIRING"); }
  return b;
}
function identifier(s, pattern) {
  if (typeof s !== "string" || !pattern.test(s)) fail("TEAM_INVALID_REQUEST");
  return s;
}
function parseTeamMobilePairing(s) {
  if (typeof s !== "string" || s.length > 1024) fail("TEAM_MOBILE_BAD_PAIRING");
  let d;
  try { d = JSON.parse(s); } catch { fail("TEAM_MOBILE_BAD_PAIRING"); }
  if (!d || Object.getPrototypeOf(d) !== Object.prototype || Object.keys(d).sort().join(",") !== "deviceProofSpki,projectionKey,v" || d.v !== 1) fail("TEAM_MOBILE_BAD_PAIRING");
  const spki = bytes(d.deviceProofSpki,128);
  try {
    const p = createPublicKey({key:spki,format:"der",type:"spki"});
    if (p.asymmetricKeyType !== "ec" || p.asymmetricKeyDetails?.namedCurve !== "prime256v1" || !p.export({format:"der",type:"spki"}).equals(spki)) fail("TEAM_MOBILE_BAD_PAIRING");
  } catch { fail("TEAM_MOBILE_BAD_PAIRING"); }
  const key = bytes(d.projectionKey,32);
  if (key.length !== 32) { key.fill(0); fail("TEAM_MOBILE_BAD_PAIRING"); }
  return {key,deviceProofSpki:d.deviceProofSpki,deviceKeyId:hash(spki),recipientKeyId:hash(key)};
}
function projectTeamMobileHosts(vault,fingerprints) {
  const rows = vault?.hosts ?? [];
  if (!Array.isArray(rows) || rows.length > 500) fail("TEAM_MOBILE_UNSUPPORTED_VAULT");
  if (!fingerprints || Object.getPrototypeOf(fingerprints) !== Object.prototype || Object.keys(fingerprints).length > 100) fail("TEAM_MOBILE_BAD_FINGERPRINT");
  const selected = new Map();
  for (const [id,input] of Object.entries(fingerprints)) {
    if (!uuid.test(id) || typeof input !== "string") fail("TEAM_MOBILE_BAD_FINGERPRINT");
    const f = input.trim(), b64 = f.slice(7);
    if (!/^SHA256:[A-Za-z0-9+/]{43}$/.test(f) || Buffer.from(b64,"base64").toString("base64").replace(/=$/,"") !== b64 ||
        selected.has(id.toLowerCase())) fail("TEAM_MOBILE_BAD_FINGERPRINT");
    selected.set(id.toLowerCase(),f);
  }
  const hosts = [], ids = new Set();
  for (const x of rows) {
    if (!x || typeof x !== "object" || Array.isArray(x) || Object.keys(x).some(k=>!fields.has(k)) ||
        (x.protocol != null && x.protocol !== "ssh") || x.groupId != null || typeof x.id !== "string" || !uuid.test(x.id) ||
        !fits(x.label,120) || !fits(x.address,255) || !/^[A-Za-z0-9.:-]+$/.test(x.address) ||
        !Number.isInteger(x.port) || x.port < 1 || x.port > 65535) continue;
    const id = x.id.toLowerCase();
    if (ids.has(id)) fail("TEAM_MOBILE_UNSUPPORTED_VAULT");
    ids.add(id);
    if (selected.has(id)) hosts.push({id,label:x.label,address:x.address,port:x.port,sshFingerprintSha256:selected.get(id)});
  }
  if (!hosts.length || hosts.length !== selected.size) fail("TEAM_MOBILE_UNSUPPORTED_VAULT");
  return hosts;
}
function sealTeamMobileHosts({teamId,grantId,deviceKeyId,recipientKeyId,baseProjectionRevision,hosts,key}) {
  const nonce = randomBytes(12), plain = Buffer.from(JSON.stringify({hosts}));
  try {
    const c = createCipheriv("aes-256-gcm",key,nonce);
    c.setAAD(Buffer.from(["OrbitSSH Team Projection v1",teamId,grantId,deviceKeyId,recipientKeyId,String(baseProjectionRevision+1)].join("\n")));
    return Buffer.concat([nonce,c.update(plain),c.final(),c.getAuthTag()]).toString("base64url");
  } finally { plain.fill(0); }
}
async function runTeamMobile({request,command,teamId,envelope,check,load,now=Date.now}) {
  if (envelope?.role !== "owner" && envelope?.role !== "admin") fail("TEAM_PERMISSION_DENIED");
  const path = base+"/teams/"+teamId+"/grants";
  if (command.kind === "mobileList") return request(path);
  if (command.kind === "mobileRevoke") { await request(path+"/"+identifier(command.grantId,mobileId),"DELETE"); return null; }
  if (command.kind !== "mobilePublish") fail("TEAM_INVALID_REQUEST");
  const recipientUserId = identifier(command.recipientUserId,uuid);
  const paired = parseTeamMobilePairing(command.pairing);
  try {
    const snapshot = await load();
    if (!safeRevision(command.baseVersion) || snapshot.version !== command.baseVersion) fail("TEAM_CONFLICT");
    const hosts = projectTeamMobileHosts(snapshot.vault,command.fingerprints);
    check();
    let grantId, expiresAtMs, baseProjectionRevision = 0;
    if (command.grantId !== undefined) {
      grantId = identifier(command.grantId,mobileId);
      const status = await request(path);
      const row = Array.isArray(status?.grants) && status.grants.find(x=>x?.grantId === grantId);
      if (!row || row.teamId !== teamId || row.recipientUserId !== recipientUserId || row.deviceKeyId !== paired.deviceKeyId ||
          row.recipientKeyId !== paired.recipientKeyId || row.revokedAtMs != null || !Number.isSafeInteger(row.expiresAtMs) ||
          row.expiresAtMs <= now() || !safeRevision(row.projectionRevision)) fail("TEAM_MOBILE_BAD_PAIRING");
      baseProjectionRevision = row.projectionRevision;
      expiresAtMs = row.expiresAtMs;
    } else {
      const row = await request(base+"/grants","POST",{teamId,recipientUserId,deviceProofSpki:paired.deviceProofSpki,
        recipientKeyId:paired.recipientKeyId,expiresAtMs:now()+86400000});
      if (row?.teamId !== teamId || row?.deviceKeyId !== paired.deviceKeyId || !Number.isSafeInteger(row.expiresAtMs)) fail("TEAM_REQUEST_FAILED");
      grantId = identifier(row.grantId,mobileId);
      expiresAtMs = row.expiresAtMs;
    }
    check();
    const ciphertext = sealTeamMobileHosts({...paired,teamId,grantId,baseProjectionRevision,hosts});
    const receipt = await request(base+"/projection","PUT",{teamId,grantId,baseProjectionRevision,sourceVaultVersion:snapshot.version,
      sourceVaultUpdatedAtMs:snapshot.updatedAt??null,recipientKeyId:paired.recipientKeyId,ciphertext});
    if (receipt?.projectionRevision !== baseProjectionRevision+1) fail("TEAM_REQUEST_FAILED");
    check();
    return { grantId, projectionRevision:receipt.projectionRevision, publishedCount:hosts.length,
        grant: { teamId, grantId, deviceKeyId:paired.deviceKeyId, expiresAtMs } };
  } finally { paired.key.fill(0); }
}
module.exports={MOBILE_TEAM_COMMANDS,runTeamMobile,projectTeamMobileHosts,parseTeamMobilePairing,sealTeamMobileHosts};
