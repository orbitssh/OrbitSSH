import type { Host } from "./models";
import { sanitizeHost } from "./host";

/** Host connection and auth are an atomic group: never mix a changed endpoint,
 * route or protocol with concurrently changed credentials. */
const CONNECTION_FIELDS: readonly (keyof Host)[] = [
  "hostname", "port", "protocol", "protocols", "connectProtocolBehavior",
  "group", "managedSourceId", "username", "password", "identityId",
  "identityFileId", "identityFilePaths", "savePassword", "authMethod", "authPolicyVersion",
  "requiresMfa", "totp", "useSshAgent", "identityAgent", "identitiesOnly",
  "addKeysToAgent", "useKeychain", "agentForwarding", "x11Forwarding",
  "hostChaining", "hostChain", "proxy", "proxyProfileId", "proxyConfig", "directProxy",
  "moshEnabled", "moshServerPath", "etEnabled", "etPort", "telnetEnabled",
  "telnetPort", "telnetIdentityId", "telnetUsername", "telnetPassword",
  "rdpConfig", "vncConfig", "serialConfig", "pluginConnection",
  "localShell", "localShellArgs", "localShellName", "localShellIcon", "localStartDir",
];
const SCRIPT_FIELDS: readonly (keyof Host)[] = [
  "startupCommand", "startupCommandRunMode", "connectScriptIds", "loginScriptId", "outputTriggers",
];

const FIELD_GROUPS = [
  { name: "connection", fields: CONNECTION_FIELDS },
  { name: "automation", fields: SCRIPT_FIELDS },
] as const;

function equal(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right)
      && left.length === right.length && left.every((value, index) => equal(value, right[index]));
  }
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  // Undefined and omitted optional fields have identical persistence semantics.
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((key) => equal(
    Object.hasOwn(a, key) ? a[key] : undefined,
    Object.hasOwn(b, key) ? b[key] : undefined,
  ));
}

/** Compare the actual persisted draft, not only its ID. Ignore vault-assigned order. */
export function matchesPersistedHostDraft(expected: Host, saved: Host): boolean {
  return equal(sanitizeHost({...expected, order:saved.order}), sanitizeHost(saved));
}

export type HostEditorSaveResult =
  | { status: "saved"; hosts: Host[] }
  | { status: "deleted" | "conflict"; hosts: Host[]; conflicts: string[] };

/**
 * Merge an editor snapshot against the mutation-time vault array. A new host
 * must never replace a colliding ID, and a previously deleted edit target
 * must never be re-created by a stale editor.
 */
export function saveHostEditorDraft(
  hosts: Host[],
  openedHost: Host | null,
  draft: Host,
): HostEditorSaveResult {
  if (!openedHost) {
    return hosts.some((host) => host.id === draft.id)
      ? { status: "conflict", hosts, conflicts: ["id"] }
      : { status: "saved", hosts: [...hosts, draft] };
  }
  const latest = hosts.find((host) => host.id === openedHost.id);
  if (!latest) return { status: "deleted", hosts, conflicts: [] };
  if (draft.id !== openedHost.id) return { status: "conflict", hosts, conflicts: ["id"] };

  const merged = { ...latest } as Record<string, unknown>;
  const original = openedHost as unknown as Record<string, unknown>;
  const draftValues = draft as unknown as Record<string, unknown>;
  const latestValues = latest as unknown as Record<string, unknown>;
  const conflicts: string[] = [];
  const grouped = new Set<string>();

  const copyDraftValue = (key: string) => {
    if (draftValues[key] === undefined) delete merged[key];
    else Object.defineProperty(merged, key, {
      value: draftValues[key], enumerable: true, configurable: true, writable: true,
    });
  };
  for (const { name, fields } of FIELD_GROUPS) {
    fields.forEach((key) => grouped.add(key));
    const ownChange = fields.some((key) => !equal(original[key], draftValues[key]));
    const otherChange = fields.some((key) => !equal(original[key], latestValues[key]));
    if (!ownChange) continue;
    if (otherChange && fields.some((key) => !equal(draftValues[key], latestValues[key]))) {
      conflicts.push(name);
      continue;
    }
    fields.forEach(copyDraftValue);
  }

  for (const key of new Set([...Object.keys(original), ...Object.keys(draftValues), ...Object.keys(latestValues)])) {
    if (key === "id" || grouped.has(key)) continue;
    if (equal(original[key], draftValues[key])) continue;
    if (!equal(original[key], latestValues[key]) && !equal(draftValues[key], latestValues[key])) {
      conflicts.push(key);
    } else {
      copyDraftValue(key);
    }
  }
  if (conflicts.length > 0) return { status: "conflict", hosts, conflicts };
  const result = merged as unknown as Host;
  return { status: "saved", hosts: hosts.map((host) => host.id === result.id ? result : host) };
}
