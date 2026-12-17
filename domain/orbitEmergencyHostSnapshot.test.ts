import test from 'node:test';
import assert from 'node:assert/strict';
import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import {
  encryptEmergencyHostSnapshot,
  projectEmergencyHostSnapshot,
  type EmergencyHostCandidate,
  type EmergencyHostSnapshotEnvelope,
} from './orbitEmergencyHostSnapshot.ts';

const host = {
  id: 'example-1', label: '应急 🗝️', hostname: 'DB.Example.Test', username: '运维',
  password: 'never serialize', identityFileId: 'key-ref', startupCommand: 'never copy',
  totp: { uri: 'never copy' }, forwardings: ['never copy'],
};
const candidate = { source: 'personal', route: 'direct', host } satisfies EmergencyHostCandidate;
const passphrase = 'e\u0301mergency 🗝️ 备份𠮷';
const scope = 'personal-primary-unlocked' as const;

function decrypt(envelope: EmergencyHostSnapshotEnvelope, password = passphrase, aad = 'OrbitSSH Android emergency hosts v1') {
  // Independent from WebCrypto encryption; matches the Android GCM tag split.
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
  const key = pbkdf2Sync(Buffer.from(password, 'utf8'), Buffer.from(envelope.salt, 'base64'), 600_000, 32, 'sha256');
  try {
    const reader = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'));
    reader.setAAD(Buffer.from(aad, 'utf8'));
    reader.setAuthTag(ciphertext.subarray(-16));
    return Buffer.concat([reader.update(ciphertext.subarray(0, -16)), reader.final()]).toString('utf8');
  } finally {
    key.fill(0);
  }
}

test('projects only approved host metadata, resolves default port and normalizes IPv6', () => {
  const out = projectEmergencyHostSnapshot([candidate, { ...candidate, host: {
    ...host, id: 'ipv6:1', hostname: '[2001:0DB8:0000::1]', port: 2222,
  }}]);
  assert.deepEqual(out, { version: 1, hosts: [
    { id: 'example-1', label: '应急 🗝️', hostname: 'db.example.test', port: 22, username: '运维' },
    { id: 'ipv6:1', label: '应急 🗝️', hostname: '2001:db8::1', port: 2222, username: '运维' },
  ] });
  assert.equal(host.hostname, 'DB.Example.Test');
});

test('rejects team/shared, uncertain routes, jump/proxy and nonstandard SSH records', () => {
  for (const source of ['team', 'shared', 'unknown'] as const) {
    assert.throws(() => projectEmergencyHostSnapshot([{ ...candidate, source }]), /not a personal direct SSH host/);
  }
  for (const route of ['jump', 'proxy', 'unknown'] as const) {
    assert.throws(() => projectEmergencyHostSnapshot([{ ...candidate, route }]), /not a personal direct SSH host/);
  }
  for (const fields of [{ hostChain: { hostIds: ['bastion'] } }, { hostChaining: 'legacy' }, { proxy: 'legacy' },
    { proxyProfileId: 'inherited' }, { proxyConfig: {} }, { ephemeral: true }, { ephemeralSshKey: {} },
    { protocol: 'telnet' }, { protocol: 'plugin:example' }, { moshEnabled: true }, { etEnabled: true }]) {
    assert.throws(() => projectEmergencyHostSnapshot([{ ...candidate, host: { ...host, ...fields } }]), /not a personal direct SSH host/);
  }
});

test('rejects ambiguous DNS/IP, invalid port/usernames/identifiers, duplicates and excessive counts', () => {
  for (const hostname of ['machine.example.','host\n.example','root@box', '0x01000001', '012.1.1.1', '127.1',
    '123', '127.0.0.256', '[fe80::1%eth0]', '::::', '::ffff:012.1.1.1', '测.example', 'x'.repeat(64)]) {
    assert.throws(() => projectEmergencyHostSnapshot([{ ...candidate, host: { ...host, hostname } }]), /invalid or duplicate/, hostname);
  }
  for (const fields of [{ port: 0 }, { port: 65536 }, { port: 1.5 }, { label: 'a\u0085b' }, { label: 'leading\u00a0' },
    { label: 'a\u202eb' }, { username: 'u\u00a0v' }, { username: 'a@b' }, { username: 'a\ud800' }, { id: 'ok\n' }]) {
    assert.throws(() => projectEmergencyHostSnapshot([{ ...candidate, host: { ...host, ...fields } }]), /invalid or duplicate/);
  }
  assert.throws(() => projectEmergencyHostSnapshot([candidate, candidate]), /invalid or duplicate/);
  assert.throws(() => projectEmergencyHostSnapshot(Array.from({ length: 251 }, () => candidate)), /Too many/);
  assert.throws(() => projectEmergencyHostSnapshot(Array(1)), /not a personal direct SSH host/);
});

test('emits exact personal v1 envelope, interoperates with Node/OpenSSL and cryptographically binds AAD', async () => {
  const envelope = await encryptEmergencyHostSnapshot({ scope, candidates: [candidate], passphrase });
  assert.deepEqual(Object.keys(envelope), ['version', 'kdf', 'iterations', 'salt', 'iv', 'ciphertext']);
  assert.equal(envelope.version, 1);
  assert.equal(envelope.kdf, 'PBKDF2-HMAC-SHA256');
  assert.equal(envelope.iterations, 600_000);
  assert.equal(Buffer.from(envelope.salt, 'base64').length, 32);
  assert.equal(Buffer.from(envelope.iv, 'base64').length, 12);
  for (const encoded of [envelope.salt, envelope.iv, envelope.ciphertext]) {
    assert.equal(Buffer.from(encoded, 'base64').toString('base64'), encoded);
  }
  const plaintext = decrypt(envelope);
  assert.equal(Buffer.from(envelope.ciphertext, 'base64').length, Buffer.byteLength(plaintext, 'utf8') + 16);
  assert.deepEqual(JSON.parse(plaintext), projectEmergencyHostSnapshot([candidate]));
  assert.doesNotMatch(plaintext, /never|startupCommand|totp|password|identityFileId/);
  assert.throws(() => decrypt(envelope, passphrase.normalize('NFC')));
  assert.throws(() => decrypt(envelope, passphrase, 'not OrbitSSH emergency'));
  const tampered = Buffer.from(envelope.ciphertext, 'base64');
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => decrypt({ ...envelope, ciphertext: tampered.toString('base64') }));
  const other = await encryptEmergencyHostSnapshot({ scope, candidates: [candidate], passphrase });
  assert.notEqual(other.salt, envelope.salt);
  assert.notEqual(other.iv, envelope.iv);
  assert.notEqual(other.ciphertext, envelope.ciphertext);
});

test('refuses non-primary workspace context and invalid Unicode passphrases', async () => {
  await assert.rejects(encryptEmergencyHostSnapshot({
    // @ts-expect-error alternate is never part of the producer API
    scope: 'alternate', candidates: [candidate], passphrase,
  }), /primary personal workspace/);
  for (const invalid of ['', '\ud800', 'x'.repeat(4097)]) {
    await assert.rejects(encryptEmergencyHostSnapshot({ scope, candidates: [candidate], passphrase: invalid }), /Invalid emergency snapshot passphrase/);
  }
});
