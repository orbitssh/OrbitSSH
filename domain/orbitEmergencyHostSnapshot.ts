/** Personal Android emergency exports are deliberately unrelated to the full vault. */
export const EMERGENCY_HOST_SNAPSHOT_VERSION = 1;
export const EMERGENCY_HOST_SNAPSHOT_KDF = 'PBKDF2-HMAC-SHA256';
export const EMERGENCY_HOST_SNAPSHOT_ITERATIONS = 600_000;
export const EMERGENCY_HOST_SNAPSHOT_AAD = 'OrbitSSH Android emergency hosts v1';
export const EMERGENCY_HOST_SNAPSHOT_MAX_HOSTS = 250;
export const EMERGENCY_HOST_SNAPSHOT_MAX_BYTES = 512 * 1024;

export interface EmergencyHostRecord {
  id: string;
  label: string;
  hostname: string;
  port: number;
  username: string;
}

/**
 * The eventual desktop caller must resolve group/global defaults and proxies
 * before constructing this record, and derive provenance from the workspace's
 * personal host store (never from a user-supplied Host field or team view).
 */
export interface EmergencyHostCandidate {
  source: 'personal' | 'team' | 'shared' | 'unknown';
  route: 'direct' | 'jump' | 'proxy' | 'unknown';
  host: {
    id: string;
    label: string;
    hostname: string;
    port?: number;
    username: string;
    protocol?: string;
    ephemeral?: boolean;
    ephemeralSshKey?: unknown;
    pluginConnection?: unknown;
    hostChain?: unknown;
    hostChaining?: unknown;
    proxy?: unknown;
    proxyProfileId?: unknown;
    proxyConfig?: unknown;
    moshEnabled?: boolean;
    etEnabled?: boolean;
  };
}

export interface EmergencyHostSnapshotPlaintext {
  version: typeof EMERGENCY_HOST_SNAPSHOT_VERSION;
  hosts: EmergencyHostRecord[];
}

export interface EmergencyHostSnapshotEnvelope {
  version: typeof EMERGENCY_HOST_SNAPSHOT_VERSION;
  kdf: typeof EMERGENCY_HOST_SNAPSHOT_KDF;
  iterations: typeof EMERGENCY_HOST_SNAPSHOT_ITERATIONS;
  salt: string;
  iv: string;
  ciphertext: string;
}

const INVALID_ID = /[^A-Za-z0-9._:-]/;
const INVALID_VISIBLE_TEXT = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const DNS_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

function validText(value: string, max: number): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= max
    && value.trim() === value && !INVALID_VISIBLE_TEXT.test(value);
}

function normalizeHostname(value: string): string | null {
  if (typeof value !== 'string' || !value || value.length > 253 || value.trim() !== value) return null;
  const bracketed = value.startsWith('[') && value.endsWith(']');
  const host = bracketed ? value.slice(1, -1) : value;
  if (host.includes(':')) {
    // The URL parser is a syntactic IPv6 validator; no DNS/network activity.
    // Do not carry scoped IPv6 (zones only make sense on the originating device).
    if (!/^[0-9A-Fa-f:.]+$/.test(host)) return null;
    try {
      return new URL(`http://[${host}]/`).hostname.slice(1, -1);
    } catch {
      return null;
    }
  }
  if (bracketed || /[^A-Za-z0-9.-]/.test(host)) return null;
  const labels = host.split('.');
  if (/^[0-9.]+$/.test(host)) {
    if (labels.length !== 4 || labels.some(label => !/^(?:0|[1-9]\d{0,2})$/.test(label) || Number(label) > 255)) return null;
  } else if (!labels.every(label => DNS_LABEL.test(label))
    || labels.every(label => /^(?:0[xX][0-9A-Fa-f]+|[0-9]+)$/.test(label))) return null;
  return host.toLowerCase();
}

function hasNontrivialJump(value: unknown): boolean {
  if (value === undefined) return false;
  if (value === null || typeof value !== 'object' || !('hostIds' in value)) return true;
  return !Array.isArray(value.hostIds) || value.hostIds.length > 0;
}

/** Fail closed before encryption; never silently coerce a routed host to direct SSH. */
export function projectEmergencyHostSnapshot(
  candidates: readonly EmergencyHostCandidate[],
): EmergencyHostSnapshotPlaintext {
  if (!Array.isArray(candidates) || candidates.length > EMERGENCY_HOST_SNAPSHOT_MAX_HOSTS) {
    throw new Error('Too many emergency hosts');
  }
  const ids = new Set<string>();
  const hosts: EmergencyHostRecord[] = [];
  const count = candidates.length;
  for (let index = 0; index < count; index++) {
    const candidate = candidates[index];
    if (candidate?.source !== 'personal' || candidate.route !== 'direct' || !candidate.host) {
      throw new Error(`Emergency host ${index + 1} is not a personal direct SSH host`);
    }
    const host = candidate.host;
    if ((host.protocol !== undefined && host.protocol !== 'ssh')
      || host.ephemeral || host.ephemeralSshKey != null || host.pluginConnection != null
      || host.moshEnabled || host.etEnabled || hasNontrivialJump(host.hostChain)
      || host.hostChaining || host.proxy || host.proxyProfileId || host.proxyConfig != null) {
      throw new Error(`Emergency host ${index + 1} is not a personal direct SSH host`);
    }
    const { id, label, username } = host;
    const hostname = normalizeHostname(host.hostname);
    const port = host.port === undefined ? 22 : host.port;
    if (typeof id !== 'string' || !id || id.length > 128 || INVALID_ID.test(id) || ids.has(id)
      || !hostname || !Number.isInteger(port) || port < 1 || port > 65535
      || !validText(label, 120) || !validText(username, 128) || /[\s@]/u.test(username)) {
      throw new Error(`Emergency host ${index + 1} has invalid or duplicate connection metadata`);
    }
    ids.add(id);
    // Never spread, serialize, or return the original host object.
    hosts.push({ id, label, hostname, port, username });
  }
  return { version: EMERGENCY_HOST_SNAPSHOT_VERSION, hosts };
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

/** Build client-side ciphertext; performs no upload, storage, or enrollment. */
export async function encryptEmergencyHostSnapshot({
  scope,
  candidates,
  passphrase,
}: {
  scope: 'personal-primary-unlocked';
  candidates: readonly EmergencyHostCandidate[];
  passphrase: string;
}): Promise<EmergencyHostSnapshotEnvelope> {
  if (scope !== 'personal-primary-unlocked') {
    throw new Error('Emergency snapshots require the unlocked primary personal workspace');
  }
  if (typeof passphrase !== 'string' || !passphrase || passphrase.length > 4096 || /\p{Cs}/u.test(passphrase)) {
    throw new Error('Invalid emergency snapshot passphrase');
  }
  const payload = projectEmergencyHostSnapshot(candidates);
  const encoder = new TextEncoder();
  const password = encoder.encode(passphrase);
  const cleartext = encoder.encode(JSON.stringify(payload));
  try {
    const salt = crypto.getRandomValues(new Uint8Array(32));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const passwordKey = await crypto.subtle.importKey('raw', password, 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({
      name: 'PBKDF2', hash: 'SHA-256', salt, iterations: EMERGENCY_HOST_SNAPSHOT_ITERATIONS,
    }, passwordKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
    const ciphertext = await crypto.subtle.encrypt({
      name: 'AES-GCM', iv, additionalData: encoder.encode(EMERGENCY_HOST_SNAPSHOT_AAD), tagLength: 128,
    }, key, cleartext);
    const envelope: EmergencyHostSnapshotEnvelope = {
      version: EMERGENCY_HOST_SNAPSHOT_VERSION, kdf: EMERGENCY_HOST_SNAPSHOT_KDF,
      iterations: EMERGENCY_HOST_SNAPSHOT_ITERATIONS,
      salt: toBase64(salt), iv: toBase64(iv), ciphertext: toBase64(new Uint8Array(ciphertext)),
    };
    if (encoder.encode(JSON.stringify(envelope)).byteLength > EMERGENCY_HOST_SNAPSHOT_MAX_BYTES) {
      throw new Error('Emergency snapshot exceeds its size limit');
    }
    return envelope;
  } finally {
    password.fill(0);
    cleartext.fill(0);
  }
}
