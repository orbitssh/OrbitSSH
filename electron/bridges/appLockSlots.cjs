const { createCipheriv, createDecipheriv, randomBytes, randomInt, scrypt } = require("node:crypto");
const { promisify } = require("node:util");

const derive = promisify(scrypt);
const SLOT_BYTES = 256;
const AAD = Buffer.from("orbitssh/workspace/1");
const KDF = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function field(bytes, size) {
  if (typeof bytes !== "string") return null;
  const decoded = Buffer.from(bytes, "base64");
  return decoded.length === size && decoded.toString("base64") === bytes ? decoded : null;
}

function normalizeSlots(input) {
  if (!Array.isArray(input) || input.length !== 2) return undefined;
  if (!input.every((entry) => entry && field(entry.s, 16) && field(entry.n, 12) && field(entry.c, SLOT_BYTES + 16))) {
    return undefined;
  }
  return input.map(({ s, n, c }) => ({ s, n, c }));
}

function blankSlot() {
  return {
    s: randomBytes(16).toString("base64"),
    n: randomBytes(12).toString("base64"),
    c: randomBytes(SLOT_BYTES + 16).toString("base64"),
  };
}

function blankSlots() {
  return [blankSlot(), blankSlot()];
}

async function seal(password, options) {
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const plaintext = randomBytes(SLOT_BYTES);
  const payload = Buffer.from(JSON.stringify(options));
  if (payload.length + 2 > plaintext.length) throw new Error("Invalid workspace options");
  plaintext.writeUInt16BE(payload.length);
  payload.copy(plaintext, 2);
  payload.fill(0);
  const key = await derive(password, salt, 32, KDF);
  try {
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(AAD);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
    return { s: salt.toString("base64"), n: nonce.toString("base64"), c: ciphertext.toString("base64") };
  } finally {
    plaintext.fill(0);
    key.fill(0);
  }
}

async function open(password, entry) {
  const salt = field(entry.s, 16);
  const nonce = field(entry.n, 12);
  const ciphertext = field(entry.c, SLOT_BYTES + 16);
  const key = await derive(password, salt, 32, KDF);
  let first;
  let plaintext;
  try {
    const cipher = createDecipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(AAD);
    cipher.setAuthTag(ciphertext.subarray(SLOT_BYTES));
    first = cipher.update(ciphertext.subarray(0, SLOT_BYTES));
    plaintext = Buffer.concat([first, cipher.final()]);
    const size = plaintext.readUInt16BE();
    if (!size || size > SLOT_BYTES - 2) return null;
    return JSON.parse(plaintext.toString("utf8", 2, 2 + size));
  } catch {
    return null;
  } finally {
    key.fill(0);
    first?.fill(0);
    plaintext?.fill(0);
  }
}

async function createWorkspaceSlots(primary, fallback, options) {
  const slots = await Promise.all([
    seal(primary, { kind: "primary" }),
    seal(fallback, { kind: "workspace", remove: options.remove === true, ...(options.cloudTicket ? { ticket: options.cloudTicket } : {}) }),
  ]);
  if (randomInt(2)) slots.reverse();
  return slots;
}

async function readWorkspaceSlot(password, input) {
  const slots = normalizeSlots(input);
  if (!slots || typeof password !== "string" || !password || password.length > 4096) return null;
  const matches = await Promise.all(slots.map((entry) => open(password, entry)));
  const index = matches.findIndex((value) => value?.kind === "workspace");
  return index < 0 ? null : { ...matches[index], index };
}

module.exports = { blankSlots, normalizeSlots, createWorkspaceSlots, readWorkspaceSlot };
