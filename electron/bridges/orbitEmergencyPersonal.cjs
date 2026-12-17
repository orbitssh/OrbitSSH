const { ORBIT_CLOUD_ORIGIN } = require('./orbitCloudAuth.cjs');
const BASE = '/api/sync/mobile/v1/personal-hosts';
const ETAG = /^"[A-Za-z0-9_-]{1,128}"$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const LABEL = /^[A-Za-z0-9 ._()-]{1,64}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const PAIR = /^opep1_[A-Za-z0-9_-]{43}$/;
const fail = (code = 'UNAVAILABLE') => { throw new Error('ORBIT_EMERGENCY_' + code); };
function createOrbitEmergencyPersonal(fetchCloud) {
  return async (token, cmd, signal) => {
    if (typeof token !== 'string' || !/^[A-Za-z0-9._-]{1,8192}$/.test(token) || token.startsWith('oper1_')) fail('DENIED');
    const headers = { Authorization: `Bearer ${token}` };
    let path = BASE, method, body;
    const json = (value) => { headers['Content-Type'] = 'application/json'; body = JSON.stringify(value); };
    switch (cmd?.kind) {
      case 'status': path += '/manage'; method = 'HEAD'; break;
      case 'publish': {
        method = 'PUT';
        if (cmd.etag === null) headers['If-None-Match'] = '*';
        else if (typeof cmd.etag === 'string' && ETAG.test(cmd.etag)) headers['If-Match'] = cmd.etag;
        else fail('INVALID');
        if (!cmd.envelope || Object.keys(cmd.envelope).sort().join(',') !== 'ciphertext,iterations,iv,kdf,salt,version') fail('INVALID');
        const {version,kdf,iterations,salt,iv,ciphertext} = cmd.envelope;
        const b64 = (s, limit) => typeof s === 'string' && s.length <= limit && s.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(s);
        if (version !== 1 || kdf !== 'PBKDF2-HMAC-SHA256' || iterations !== 600000 || !b64(salt,44) || salt.length !== 44 || !b64(iv,16) || iv.length !== 16 || !b64(ciphertext,512*1024)) fail('INVALID');
        json({version,kdf,iterations,salt,iv,ciphertext});
        if (Buffer.byteLength(body) > 512*1024) fail('INVALID');
        break;
      }
      case 'remove':
        method = 'DELETE'; if (!ETAG.test(cmd.etag ?? '')) fail('INVALID'); headers['If-Match'] = cmd.etag; break;
      case 'pair':
        method = 'POST'; path += '/grants';
        if (typeof cmd.label !== 'string' || !LABEL.test(cmd.label) || cmd.label !== cmd.label.trim() || typeof cmd.challenge !== 'string' || !CHALLENGE.test(cmd.challenge)) fail('INVALID');
        json({device_label:cmd.label,challenge:cmd.challenge}); break;
      case 'devices': method = 'GET'; path += '/grants'; break;
      case 'revoke':
        method = 'DELETE'; if (typeof cmd.id !== 'string' || !UUID.test(cmd.id)) fail('INVALID'); path += '/grants/'+cmd.id; break;
      default: fail('INVALID');
    }
    const deadline = AbortSignal.timeout(12000);
    const active = signal ? AbortSignal.any([deadline,signal]) : deadline;
    let response;
    try { response = await fetchCloud(ORBIT_CLOUD_ORIGIN+path,{method,headers,body,credentials:'omit',redirect:'error', cache:'no-store',signal:active}); }
    catch { fail(active.aborted ? 'CANCELLED' : 'UNAVAILABLE'); }
    const cancel = () => { try { Promise.resolve(response.body?.cancel()).catch(() => {}); } catch {} };
    if (active.aborted) { cancel(); fail('CANCELLED'); }
    const status = response.status;
    if (cmd.kind === 'status' && (status === 200 || status === 404) && response.headers.get('x-orbit-emergency') !== 'personal-v1') { cancel(); fail(); }
    if (cmd.kind === 'status' && status === 404) { cancel(); return {etag:null}; }
    if (status === 401 || status === 403) { cancel(); fail('MFA'); }
    if (status === 412) { cancel(); fail('CONFLICT'); }
    if ((cmd.kind === 'remove' || cmd.kind === 'revoke') && status === 204) { cancel(); return {ok:true}; }
    if ((cmd.kind === 'status' && status === 200) || (cmd.kind === 'publish' && status === (cmd.etag === null ? 201 : 204))) {
      const etag = response.headers.get('etag'); cancel(); if (!ETAG.test(etag ?? '')) fail(); return {etag};
    }
    if (!((cmd.kind === 'devices' && status === 200) || (cmd.kind === 'pair' && status === 201))) { cancel(); fail(); }
    let reader, value;
    try {
      reader = response.body.getReader(); const parts = []; let size = 0;
      for (;;) { const p = await reader.read(); if (p.done) break; size += p.value.byteLength; if (size > 16384) fail(); parts.push(Buffer.from(p.value)); }
      value = JSON.parse(Buffer.concat(parts).toString('utf8'));
    } catch { fail(active.aborted ? 'CANCELLED' : 'UNAVAILABLE'); }
    finally { if (reader) void reader.cancel().catch(()=>{}); }
    if (active.aborted) fail('CANCELLED');
    const valid = (v) => v && typeof v.id === 'string' && UUID.test(v.id) && Number.isSafeInteger(v.expires_at_ms);
    if (cmd.kind === 'pair') {
      if (!valid(value) || typeof value.pairing_code !== 'string' || !PAIR.test(value.pairing_code)) fail();
      return {id:value.id, code:value.pairing_code, expiresAt:value.expires_at_ms};
    }
    if (!Array.isArray(value) || value.length > 8 || !value.every(v=>valid(v) && typeof v.device_label === 'string' && LABEL.test(v.device_label) && typeof v.pending === 'boolean')) fail();
    return {devices:value.map(v=>({id:v.id,label:v.device_label,pending:v.pending,expiresAt:v.expires_at_ms}))};
  };
}
module.exports = { createOrbitEmergencyPersonal };
