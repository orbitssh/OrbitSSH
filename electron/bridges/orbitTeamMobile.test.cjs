const test=require('node:test');
const assert=require('node:assert/strict');
const {generateKeyPairSync,createDecipheriv}=require('node:crypto');
const {parseTeamMobilePairing,projectTeamMobileHosts,sealTeamMobileHosts,runTeamMobile}=require('./orbitTeamMobile.cjs');
const id='118181cf-f2c6-4a5d-9512-d1946b6628ab', teamId='t-'+'3'.repeat(32), grantId='A'.repeat(43);
const fp='SHA256:'+'A'.repeat(43);
const vault={hosts:[{id,label:'Ops',address:'private.example.test',username:'ops',port:22,protocol:'ssh',password:'synthetic-password'}]};
test('team display projection and AES-GCM expose no SSH login data',()=>{
 const {publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const pair=parseTeamMobilePairing(JSON.stringify({v:1,deviceProofSpki:publicKey.export({format:'der',type:'spki'}).toString('base64url'),projectionKey:Buffer.alloc(32,7).toString('base64url')}));
 const hosts=projectTeamMobileHosts(vault,{[id]:fp});
 assert.deepEqual(hosts,[{id,label:'Ops',address:'private.example.test',port:22,sshFingerprintSha256:fp}]);
 assert.throws(()=>projectTeamMobileHosts(vault,{[id]:'SHA256:spoof'}),/FINGERPRINT/);
 const enc=Buffer.from(sealTeamMobileHosts({...pair,teamId,grantId,baseProjectionRevision:0,hosts}),'base64url');
 const d=createDecipheriv('aes-256-gcm',pair.key,enc.subarray(0,12));
 d.setAAD(Buffer.from(['OrbitSSH Team Projection v1',teamId,grantId,pair.deviceKeyId,pair.recipientKeyId,'1'].join('\n')));
 d.setAuthTag(enc.subarray(-16));
 assert.deepEqual(JSON.parse(Buffer.concat([d.update(enc.subarray(12,-16)),d.final()])),{hosts});
 pair.key.fill(0);
});
test('viewer cannot list, publish or revoke through manager bridge',async()=>{
 for(const kind of ['mobileList','mobilePublish','mobileRevoke']) {
  await assert.rejects(runTeamMobile({command:{kind},teamId,envelope:{role:'viewer'},request:()=>assert.fail('network')}),/DENIED/);
 }
});
