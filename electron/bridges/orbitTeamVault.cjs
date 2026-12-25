"use strict";

const { randomUUID } = require("node:crypto");
const { seal, unseal } = require("./orbitTeamCrypto.cjs");

const CREDENTIAL_FIELDS = [["hosts", "password"], ["identities", "password"], ["keys", "privatePem"]];
const MAX_VAULT_CIPHERTEXT = 16 * 1024 * 1024;
const EMPTY_VAULT = '{"schema":3,"hosts":[],"keys":[],"groups":[],"identities":[],"portForwards":[],"snippets":[],"knownHosts":[],"credsProtected":true}';

function openVault(key, ciphertext, version) {
  if (ciphertext === null && version === 0) return JSON.parse(EMPTY_VAULT);
  if (typeof ciphertext !== "string" || !ciphertext || ciphertext.length > MAX_VAULT_CIPHERTEXT) {
    throw new Error("TEAM_INVALID_VAULT");
  }
  const plain = unseal(key, ciphertext);
  try {
    const vault = JSON.parse(plain.toString("utf8"));
    if (!vault || typeof vault !== "object" || Array.isArray(vault) ||
      (vault.hosts !== undefined && !Array.isArray(vault.hosts))) {
      throw new Error("TEAM_INVALID_VAULT");
    }
    return vault;
  } finally {
    plain.fill(0);
  }
}

function sealVault(key, vault) {
  const plaintext = Buffer.from(JSON.stringify(vault));
  try {
    const ciphertext = seal(key, plaintext);
    if (ciphertext.length > MAX_VAULT_CIPHERTEXT) throw new Error("TEAM_VAULT_TOO_LARGE");
    return ciphertext;
  } finally {
    plaintext.fill(0);
  }
}

function protectCredentials(vault, newKey, oldKey) {
  const wasProtected = vault.credsProtected === true;
  for (const [collection, field] of CREDENTIAL_FIELDS) {
    const rows = vault[collection];
    if (rows == null) continue;
    if (!Array.isArray(rows)) throw new Error("TEAM_INVALID_VAULT");
    for (const row of rows) {
      if (typeof row?.[field] !== "string" || !row[field]) continue;
      const plain = wasProtected ? unseal(oldKey, row[field]) : Buffer.from(row[field]);
      try {
        row[field] = seal(newKey, plain);
      } finally {
        plain.fill(0);
      }
    }
  }
  vault.credsProtected = true;
}

function hostSummary(host) {
  if (typeof host?.id !== "string" || !host.id ||
    typeof host.address !== "string" || !host.address ||
    typeof host.label !== "string") return null;
  return {
    id: host.id,
    label: host.label,
    address: host.address,
    username: typeof host.username === "string" ? host.username : "",
    port: typeof host.port === "number" ? host.port : 22,
    protocol: typeof host.protocol === "string" ? host.protocol : "ssh",
  };
}

function listHosts(vault) {
  return (vault.hosts ?? []).map(hostSummary).filter(Boolean);
}

function checkHostInput(input) {
  const label = typeof input?.label === "string" ? input.label.trim() : "";
  const address = typeof input?.address === "string" ? input.address.trim() : "";
  const username = typeof input?.username === "string" ? input.username.trim() : "";
  const { port, password } = input ?? {};
  if (!label || label.length > 120 || !address || address.length > 255 || /[\s\/\\@?#\x00-\x1f]/.test(address) ||
    !username || username.length > 120 || /[\x00-\x1f]/.test(username) ||
    !Number.isInteger(port) || port < 1 || port > 65535 ||
    (password !== undefined && (typeof password !== "string" || password.length > 4096))) {
    throw new Error("TEAM_INVALID_HOST");
  }
  return { label, address, username, port, password };
}

// Only keys created by the dedicated host editor carry this marker. Existing
// vault keys without provenance are never automatically deleted. Treat any
// exact reference anywhere else in the vault (including unknown legacy fields)
// as shared; this is deliberately conservative rather than guessing schema.
function removeUnreferencedManagedKey(vault, keyId) {
  if (typeof keyId !== "string" || !keyId || !Array.isArray(vault.keys)) return;
  const matches = vault.keys.filter(key => key?.id === keyId);
  if (matches.length !== 1 || typeof matches[0].orbitManagedForHostId !== "string") return;
  const managed = matches[0];
  const stack = Object.entries(vault)
    .filter(([field]) => field !== "keys")
    .map(([, value]) => value);
  for (const key of vault.keys) if (key !== managed) stack.push(key);
  while (stack.length) {
    const value = stack.pop();
    if (value === keyId) return;
    if (value && typeof value === "object") {
      for (const [field, child] of Object.entries(value)) {
        if (field === keyId) return;
        stack.push(child);
      }
    }
  }
  vault.keys.splice(vault.keys.indexOf(managed), 1);
}

function writeHost(vault, input, credentialKey) {
  const { password, ...host } = checkHostInput(input);
  const rows = vault.hosts ??= [];
  const existing = input.id === undefined ? undefined : rows.find(item => item?.id === input.id);
  if (input.id !== undefined && (!existing || (existing.protocol && existing.protocol !== "ssh"))) {
    throw new Error("TEAM_HOST_NOT_FOUND");
  }
  const hostId = existing?.id ?? randomUUID();
  const previousKeyId = existing?.keyId;
  const { privateKey } = input;
  let keyId;
  if (privateKey !== undefined) {
    if (typeof privateKey !== "string" || privateKey.length > 128 * 1024 ||
      (privateKey && !/^-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----\r?\n[\s\S]+-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----\s*$/.test(privateKey))) {
      throw new Error("TEAM_INVALID_SSH_KEY");
    }
    keyId = privateKey ? randomUUID() : null;
    if (keyId) {
      (vault.keys ??= []).push({
        id: keyId, label: host.label, privatePem: seal(credentialKey, privateKey),
        publicKey: "", fingerprint: "", createdAt: Date.now(), orbitManagedForHostId: hostId,
      });
    }
  }
  const sealedPassword = password === undefined ? undefined : password ? seal(credentialKey, password) : null;
  if (existing) {
    Object.assign(existing, host, sealedPassword === undefined ? {} : { password: sealedPassword },
      keyId === undefined ? {} : { keyId });
    if (keyId !== undefined && keyId !== previousKeyId) removeUnreferencedManagedKey(vault, previousKeyId);
    return;
  }
  rows.push({
    ...host, id: hostId, protocol: "ssh", password: sealedPassword ?? null, keyId: keyId ?? null,
    tags: [], groupId: null, createdAt: Date.now(),
  });
}

function removeHost(vault, id) {
  const index = vault.hosts?.findIndex(host => host?.id === id) ?? -1;
  if (index < 0) throw new Error("TEAM_HOST_NOT_FOUND");
  const [removed] = vault.hosts.splice(index, 1);
  removeUnreferencedManagedKey(vault, removed?.keyId);
}

function readHostCredentials(vault, id, credentialKey) {
  const row = vault.hosts?.find(host => host?.id === id);
  const host = hostSummary(row);
  if (!host || host.protocol !== "ssh" || row.jumpHostId || row.jumpMode === "interactive") {
    throw new Error("TEAM_HOST_UNSUPPORTED");
  }
  if (!credentialKey) throw new Error("TEAM_PERMISSION_DENIED");

  const openSecret = (value) => {
    if (typeof value !== "string" || !value) return undefined;
    if (vault.credsProtected !== true) return value;
    const data = unseal(credentialKey, value);
    try {
      return data.toString("utf8");
    } finally {
      data.fill(0);
    }
  };
  const identity = vault.identities?.find(item => row.identityId && item?.id === row.identityId);
  const keyId = row.keyId || identity?.keyId;
  const key = vault.keys?.find(item => keyId && item?.id === keyId);
  const username = identity?.username || host.username;
  checkHostInput({ ...host, username });
  const publicKeyType = typeof key?.publicKey === "string" ? key.publicKey.split(" ")[0] : "";
  return {
    ...host,
    username,
    password: openSecret(row.password) ?? openSecret(identity?.password),
    privateKey: openSecret(key?.privatePem),
    keyType: publicKeyType === "ssh-rsa" ? "RSA" : publicKeyType.startsWith("ecdsa-") ? "ECDSA" : "ED25519",
  };
}

module.exports = { openVault, sealVault, protectCredentials, listHosts, writeHost, removeHost, readHostCredentials };
