"use strict";

const {
  createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey,
  createPublicKey, diffieHellman, hkdfSync, pbkdf2, randomBytes, timingSafeEqual,
} = require("node:crypto");
const { promisify } = require("node:util");

const derive = promisify(pbkdf2);
const PKCS8_PREFIX = Buffer.from("302e020100300506032b656e04220420", "hex");
const SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");
const EMPTY = Buffer.alloc(0);
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const INVITE_SALT = Buffer.from("orbitssh-invite-v1");

function decodeBase64(value) {
  if (typeof value !== "string" || !value) throw new Error("TEAM_INVALID_CIPHERTEXT");
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) throw new Error("TEAM_INVALID_CIPHERTEXT");
  return bytes;
}

function seal(key, plain, aad = EMPTY) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  return Buffer.concat([nonce, ciphertext]).toString("base64");
}

function unseal(key, ciphertext, aad = EMPTY) {
  try {
    const bytes = decodeBase64(ciphertext);
    if (bytes.length < 28) throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    decipher.setAAD(aad);
    decipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
  } catch {
    throw new Error("TEAM_DECRYPT_FAILED");
  }
}

function buildIdentity(seed) {
  if (seed.length !== 32) throw new Error("TEAM_IDENTITY_INVALID");
  const der = Buffer.concat([PKCS8_PREFIX, seed]);
  try {
    const privateKey = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
    const rawPublic = createPublicKey(privateKey).export({ format: "der", type: "spki" }).subarray(-32);
    return { privateKey, publicKey: rawPublic.toString("base64") };
  } finally {
    der.fill(0);
  }
}

async function deriveAccountKey(password, email, purpose) {
  if (typeof password !== "string" || password.length < 1 || password.length > 4096) {
    throw new Error("TEAM_BAD_PASSWORD");
  }
  return derive(password, purpose + ":" + email.trim().toLowerCase(), 210_000, 32, "sha256");
}

function restoreIdentity(syncKey, remote) {
  let seed;
  try {
    seed = unseal(syncKey, remote.encPrivateKey);
    const identity = buildIdentity(seed);
    if (identity.publicKey !== remote.publicKey) throw new Error("TEAM_IDENTITY_INVALID");
    return identity;
  } catch (error) {
    if (error.message === "TEAM_DECRYPT_FAILED") throw new Error("TEAM_BAD_PASSWORD");
    throw error;
  } finally {
    seed?.fill(0);
  }
}

function createIdentity(syncKey) {
  const seed = randomBytes(32);
  try {
    const identity = buildIdentity(seed);
    return { identity, encPrivateKey: seal(syncKey, seed) };
  } finally {
    seed.fill(0);
  }
}

function publicBytes(key) {
  const raw = decodeBase64(key);
  if (raw.length !== 32) throw new Error("TEAM_PEER_KEY_INVALID");
  return raw;
}

function envelopeKey(privateKey, counterpart, ephemeral, recipient) {
  const publicKey = createPublicKey({
    key: Buffer.concat([SPKI_PREFIX, counterpart]), format: "der", type: "spki",
  });
  const shared = diffieHellman({ privateKey, publicKey });
  try {
    const info = Buffer.concat([Buffer.from("orbitssh-seal-v1"), ephemeral, recipient]);
    return Buffer.from(hkdfSync("sha256", shared, EMPTY, info, 32));
  } finally {
    shared.fill(0);
  }
}

function sealFor(publicKey, plain) {
  const seed = randomBytes(32);
  let key;
  try {
    const recipient = publicBytes(publicKey);
    const ephemeral = buildIdentity(seed);
    const rawEphemeral = publicBytes(ephemeral.publicKey);
    key = envelopeKey(ephemeral.privateKey, recipient, rawEphemeral, recipient);
    return Buffer.concat([rawEphemeral, decodeBase64(seal(key, plain))]).toString("base64");
  } finally {
    seed.fill(0);
    key?.fill(0);
  }
}

function openTeamKey(identity, ciphertext) {
  const blob = decodeBase64(ciphertext);
  if (blob.length !== 92) throw new Error("TEAM_INVALID_CIPHERTEXT");
  const ephemeral = blob.subarray(0, 32);
  const key = envelopeKey(identity.privateKey, ephemeral, ephemeral, publicBytes(identity.publicKey));
  try {
    return unseal(key, blob.subarray(32).toString("base64"));
  } finally {
    key.fill(0);
  }
}

function newInviteCode() {
  let packed = BigInt("0x" + randomBytes(10).toString("hex"));
  let code = "";
  for (let index = 0; index < 16; index++) {
    code = ALPHABET[Number(packed & 31n)] + code;
    packed >>= 5n;
  }
  return code.match(/.{4}/g).join("-");
}

function inviteSecrets(value) {
  if (typeof value !== "string" || value.length > 128) throw new Error("TEAM_INVALID_INVITE");
  const code = value.trim().toLowerCase().replace(/^orbitssh:\/\/join\/?/, "")
    .replace(/[- _./·\u3000]/g, "").replace(/o/g, "0").replace(/[il]/g, "1").replace(/u/g, "v");
  if (code.length !== 16 || [...code].some(char => !ALPHABET.includes(char))) {
    throw new Error("TEAM_INVALID_INVITE");
  }
  const expand = (info, len) => Buffer.from(hkdfSync("sha256", Buffer.from(code), INVITE_SALT, Buffer.from(info), len));
  return { id: expand("id", 16).toString("hex"), key: expand("key", 32) };
}

const inviteAad = (teamId, role) => Buffer.from(["orbitssh-invite-keys-v1", teamId, role].join("\0"));

function sealInvite(key, teamId, role, team, credential) {
  if (role !== "viewer" && !credential) throw new Error("TEAM_PERMISSION_DENIED");
  const plain = role === "viewer" ? Buffer.from(team) : Buffer.concat([team, credential]);
  try {
    return seal(key, plain, inviteAad(teamId, role));
  } finally {
    plain.fill(0);
  }
}

function openInvite(key, teamId, role, ciphertext) {
  const plain = unseal(key, ciphertext, inviteAad(teamId, role));
  try {
    if (plain.length !== (role === "viewer" ? 32 : 64)) throw new Error("TEAM_INVALID_INVITE");
    return {
      team: Buffer.from(plain.subarray(0, 32)),
      credential: role === "viewer" ? null : Buffer.from(plain.subarray(32)),
    };
  } finally {
    plain.fill(0);
  }
}

function inviteTag(key, teamId, codeId, userId, publicKey) {
  const message = ["orbitssh-join-tag-v1", teamId, codeId, userId, publicKey].join("\0");
  return createHmac("sha256", key).update(message).digest("base64");
}

function verifyInviteTag(key, teamId, codeId, userId, publicKey, tag) {
  const expected = Buffer.from(inviteTag(key, teamId, codeId, userId, publicKey), "base64");
  const actual = Buffer.from(typeof tag === "string" && tag.length < 128 ? tag : "", "base64");
  return actual.length === expected.length && timingSafeEqual(expected, actual);
}

function fingerprint(publicKey) {
  return createHash("sha256").update(publicBytes(publicKey)).digest("hex").slice(0, 20).match(/.{4}/g).join("-");
}

module.exports = {
  createIdentity, restoreIdentity, deriveAccountKey, seal, unseal, sealFor, openTeamKey,
  newInviteCode, inviteSecrets, sealInvite, openInvite, inviteTag, verifyInviteTag, fingerprint,
};
