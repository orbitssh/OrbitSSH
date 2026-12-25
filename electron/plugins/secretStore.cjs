"use strict";

const { randomBytes } = require("node:crypto");

const { PluginRpcError, RPC_ERRORS } = require("./rpcRouter.cjs");

const MAX_SECRET_BYTES = 64 * 1024;

function assertSecretKey(key) {
  if (typeof key !== "string" || key.length < 1 || key.length > 256 || key.includes("\0")) {
    throw new PluginRpcError(RPC_ERRORS.invalidArgument, "Plugin secret key is invalid");
  }
  return key;
}

function assertSecretRef(secret) {
  if (
    !secret
    || typeof secret !== "object"
    || Array.isArray(secret)
    || secret.kind !== "secret"
    || typeof secret.id !== "string"
    || secret.id.length < 16
    || secret.id.length > 256
    || typeof secret.key !== "string"
    || secret.key.length < 1
    || secret.key.length > 256
    || secret.key.includes("\0")
  ) throw new PluginRpcError(RPC_ERRORS.invalidArgument, "Plugin secret reference is invalid");
  return { id: secret.id, key: secret.key };
}

class PluginSecretStore {
  // Only the live validator sees candidate keys by name. Encrypted staged rows
  // remain durable and the committed credential survives process termination.
  #activeStaging = new Map();

  constructor(options) {
    this.database = options.database;
    this.safeStorage = options.safeStorage ?? null;
    this.randomBytes = options.randomBytes ?? randomBytes;
  }

  #owner(pluginId) {
    return this.database.privateOwner?.(pluginId) ?? pluginId;
  }

  clearPluginMemory(pluginId) {
    this.#activeStaging.delete(this.#owner(pluginId));
  }

  abandonSyncStaging(pluginId, providerId, actor) {
    const owner = this.#owner(pluginId);
    const active = this.#activeStaging.get(owner);
    if (active?.providerId === providerId && active?.actor === actor) this.#activeStaging.delete(owner);
  }

  #visibleRecord(pluginId, key) {
    const active = this.#activeStaging.get(this.#owner(pluginId));
    const staged = active ? this.database.getStagedSyncSecretByKey(pluginId, key) : null;
    if (staged && staged.providerId === active?.providerId) return staged;
    return this.database.getSecretByKey(pluginId, key);
  }

  #assertAvailable() {
    const backend = this.safeStorage?.getSelectedStorageBackend?.();
    if (
      !this.safeStorage?.isEncryptionAvailable?.()
      || backend === "basic_text"
      || typeof this.safeStorage.encryptString !== "function"
      || typeof this.safeStorage.decryptString !== "function"
    ) {
      throw new PluginRpcError(
        RPC_ERRORS.unavailable,
        "Secure OS-backed encryption is unavailable for plugin secrets",
      );
    }
  }

  getReference(pluginId, key) {
    assertSecretKey(key);
    const record = this.#visibleRecord(pluginId, key);
    return record ? Object.freeze({ kind: "secret", id: record.secretRef, key: record.key }) : undefined;
  }

  getRecordByReference(pluginId, secret) {
    const reference = assertSecretRef(secret);
    const record = this.database.getSecretByRef(pluginId, reference.id) ?? this.database.getStagedSyncSecretByRef(pluginId, reference.id);
    if (!record || record.key !== reference.key) {
      throw new PluginRpcError(RPC_ERRORS.notFound, "Plugin secret reference was not found");
    }
    return record;
  }

  set(pluginId, key, value, options = {}) {
    this.#assertAvailable();
    assertSecretKey(key);
    if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > MAX_SECRET_BYTES) {
      throw new PluginRpcError(RPC_ERRORS.invalidArgument, "Plugin secret value is invalid or too large");
    }
    const owner = this.#owner(pluginId);
    const providerId = options.providerId ?? "";
    const actor = options.actor ?? "";
    const stage = options.stashPrevious === true;
    const active = this.#activeStaging.get(owner);
    const pending = this.database.listStagedSyncSecrets(pluginId);
    if (stage) {
      if (active && (active.providerId !== providerId || active.actor !== actor)) {
        throw new PluginRpcError(RPC_ERRORS.unavailable, "Another sync credential change is in progress");
      }
      if (!active && pending.length) {
        throw new PluginRpcError(RPC_ERRORS.unavailable, "Reconnect the saved sync provider to recover pending credentials before editing");
      }
    } else if (pending.some(record => record.key === key)) {
      throw new PluginRpcError(RPC_ERRORS.unavailable, "Sync credential change is pending");
    }
    const secretRef = this.randomBytes(24).toString("base64url");
    const ciphertext = this.safeStorage.encryptString(value);
    if (!Buffer.isBuffer(ciphertext) || ciphertext.byteLength < 1) {
      throw new PluginRpcError(RPC_ERRORS.unavailable, "OS-backed plugin secret encryption failed");
    }
    const record = { pluginId, key, secretRef, ciphertext };
    if (stage) {
      this.database.stageSyncSecret(record, providerId);
      this.#activeStaging.set(owner, { providerId, actor });
    } else {
      this.database.upsertSecret(record);
    }
    return Object.freeze({ kind: "secret", id: secretRef, key });
  }

  // The renderer saved this opaque ref only after connectivity succeeded. On a
  // restart (or window reset), an old persisted ref discards candidates and a
  // new persisted ref promotes them transactionally. Never guess on mismatch.
  reconcileSyncStaging(pluginId, providerId, credential, actor = "") {
    const owner = this.#owner(pluginId);
    const active = this.#activeStaging.get(owner);
    const staged = this.database.listStagedSyncSecrets(pluginId);
    if (!staged.length) return;
    if (active) {
      if (active.providerId !== providerId || active.actor !== actor || !staged.some(row => row.secretRef === credential?.id && row.key === credential?.key)) {
        throw new PluginRpcError(RPC_ERRORS.unavailable, "Another sync credential change is in progress");
      }
      return;
    }
    if (staged.some(row => row.providerId !== providerId)) {
      throw new PluginRpcError(RPC_ERRORS.unavailable, "A different sync provider has pending credentials");
    }
    if (credential?.kind !== "secret") {
      // No durable reference establishes that a previous first-time connect
      // succeeded. Keep the staged bytes; an explicit disconnect can clear them.
      throw new PluginRpcError(RPC_ERRORS.unavailable, "Reconnect the saved sync provider or disconnect to clear pending credentials");
    }
    const isNew = staged.some(row => row.secretRef === credential.id && row.key === credential.key);
    const current = this.database.getSecretByRef(pluginId, credential.id);
    if (!isNew && current?.key !== credential.key) {
      throw new PluginRpcError(RPC_ERRORS.unavailable, "Saved sync credential does not match pending credentials");
    }
    this.database.finishStagedSyncSecrets(pluginId, providerId, staged.map(row => row.key), isNew);
  }

  finishSyncStaging(pluginId, providerId, keys, commit, actor = "", wholeBatch = false) {
    const owner = this.#owner(pluginId);
    const active = this.#activeStaging.get(owner);
    if (active && (active.providerId !== providerId || active.actor !== actor)) {
      throw new PluginRpcError(RPC_ERRORS.unavailable, "Another sync credential change is in progress");
    }
    // A commit requires the live validation owner; restart recovery is done
    // against the persisted reference, never on a stale renderer's assertion.
    if (!active) throw new PluginRpcError(RPC_ERRORS.unavailable, "Sync credential validation is no longer active");
    const completeKeys = wholeBatch ? this.database.listStagedSyncSecrets(pluginId)
      .filter(record => record.providerId === providerId).map(record => record.key) : keys;
    const count = this.database.finishStagedSyncSecrets(pluginId, providerId, completeKeys, commit);
    if (!this.database.listStagedSyncSecrets(pluginId).length) this.#activeStaging.delete(owner);
    return count;
  }

  restoreOverwrite(pluginId, key) {
    assertSecretKey(key);
    const pending = this.database.getStagedSyncSecretByKey(pluginId, key);
    if (!pending) return false;
    const active = this.#activeStaging.get(this.#owner(pluginId));
    return this.finishSyncStaging(pluginId, pending.providerId, [key], false, active?.actor ?? "") > 0;
  }

  clearOverwriteStash(pluginId, key) {
    assertSecretKey(key);
    const pending = this.database.getStagedSyncSecretByKey(pluginId, key);
    if (!pending) return;
    const active = this.#activeStaging.get(this.#owner(pluginId));
    this.finishSyncStaging(pluginId, pending.providerId, [key], true, active?.actor ?? "");
  }

  delete(pluginId, key) {
    assertSecretKey(key);
    this.database.deleteSecret(pluginId, key);
    if (!this.database.listStagedSyncSecrets(pluginId).length) this.clearPluginMemory(pluginId);
  }

  deleteByKeyPrefix(pluginId, prefix) {
    assertSecretKey(prefix);
    const deleted = this.database.deleteSecretsByKeyPrefix(pluginId, prefix);
    if (!this.database.listStagedSyncSecrets(pluginId).length) this.clearPluginMemory(pluginId);
    return deleted;
  }

  /**
   * Durable providerId → pluginId binding so disconnect can wipe sync secrets
   * after the contribution disappears (disabled/uninstalled plugin).
   * Stored in a host-owned table, not plugin-writable secrets.
   * Overwrites any prior empty-plugin_id unbind tombstone.
   */
  bindSyncProviderPlugin(pluginId, providerId) {
    if (typeof pluginId !== "string" || pluginId.length < 1) {
      throw new TypeError("Plugin id is invalid");
    }
    assertSecretKey(providerId);
    // Contribution provider ids live under the owning plugin namespace
    // (`pluginId.`…); they are never equal to the plugin id itself.
    if (!providerId.startsWith(`${pluginId}.`)) {
      throw new TypeError("Sync provider id is outside the plugin namespace");
    }
    if (typeof this.database.upsertSyncProviderBinding !== "function") {
      throw new Error("Plugin sync provider binding storage is unavailable");
    }
    this.database.upsertSyncProviderBinding(providerId, pluginId);
  }

  resolveSyncProviderPlugin(providerId) {
    assertSecretKey(providerId);
    if (typeof this.database.getSyncProviderBinding === "function") {
      const row = this.database.getSyncProviderBinding(providerId);
      const pluginId = row?.pluginId;
      if (
        typeof pluginId === "string"
        && pluginId.length > 0
        && providerId.startsWith(`${pluginId}.`)
      ) {
        return pluginId;
      }
    }
    // Do not infer ownership from sync-credential* key prefixes: a parent
    // plugin id may namespace-prefix another plugin's provider and would cause
    // disconnect to delete the wrong secrets. Pre-binding installs recover via
    // (1) backfillSyncProviderBindingsFromLegacySecrets for intermediate map
    // rows, (2) backfillSyncProviderBindingsFromLiveProviders using host
    // contribution metadata at startup, or (3) the next successful put.
    return undefined;
  }

  /**
   * Seed missing provider→plugin bindings from contribution metadata.
   *
   * Real schema-2 installs only stored plugin-scoped `sync-credential*` rows
   * (no per-provider ownership). After upgrade, seed a binding only when a
   * plugin with credentials has exactly one sync provider id across the
   * catalog: binding every historical/active provider would let disconnecting
   * a stale provider wipe the shared credential prefix used by the live one.
   * Multi-provider plugins wait for the next successful put (or map backfill).
   *
   * @param {Array<{ pluginId?: string, id?: string, provider?: { id?: string } }>} providers
   * @returns {number} number of newly written bindings
   */
  backfillSyncProviderBindingsFromLiveProviders(providers) {
    if (!Array.isArray(providers)) return 0;
    if (typeof this.database.listPluginIdsWithSecretKeyPrefix !== "function") return 0;
    const credentialOwners = new Set(
      this.database.listPluginIdsWithSecretKeyPrefix("sync-credential")
        .filter((id) => typeof id === "string" && id.length > 0),
    );
    if (credentialOwners.size === 0) return 0;
    /** @type {Map<string, Set<string>>} pluginId -> provider ids it declares */
    const providersByPlugin = new Map();
    /** @type {Map<string, Set<string>>} providerId -> plugins claiming it */
    const pluginsByProvider = new Map();
    for (const entry of providers) {
      const pluginId = entry?.pluginId;
      const providerId = entry?.provider?.id ?? entry?.id;
      if (typeof pluginId !== "string" || pluginId.length < 1) continue;
      if (typeof providerId !== "string" || providerId.length < 1) continue;
      if (!providerId.startsWith(`${pluginId}.`)) continue;
      // Count every manifest claim for conflict detection — including live
      // plugins that have not stored credentials yet. Binding only a
      // credential-backed legacy parent would orphan credentials when a later
      // disconnect prefers the live nested owner (Codex P2 on 8d64ea20).
      const claimants = pluginsByProvider.get(providerId) || new Set();
      claimants.add(pluginId);
      pluginsByProvider.set(providerId, claimants);
      // Only credential-backed plugins are eligible to become the binding owner.
      if (!credentialOwners.has(pluginId)) continue;
      const set = providersByPlugin.get(pluginId) || new Set();
      set.add(providerId);
      providersByPlugin.set(pluginId, set);
    }
    let promoted = 0;
    for (const [pluginId, providerIds] of providersByPlugin) {
      if (providerIds.size !== 1) continue;
      const providerId = [...providerIds][0];
      // Two credential-backed plugins can both declare the same provider via
      // nested namespaces (legacy disabled parent + live child). Binding the
      // first writer would make a later missing-provider disconnect delete the
      // wrong sync-credential* rows. Skip any cross-plugin claim conflict.
      const claimants = pluginsByProvider.get(providerId);
      if (!claimants || claimants.size !== 1) continue;
      // Skip active binds and explicit-unbind tombstones alike.
      if (typeof this.database.getSyncProviderBinding === "function"
        && this.database.getSyncProviderBinding(providerId)) {
        continue;
      }
      try {
        this.bindSyncProviderPlugin(pluginId, providerId);
        promoted += 1;
      } catch {
        /* invalid contribution ids stay unbound */
      }
    }
    return promoted;
  }

  unbindSyncProviderPlugin(pluginId, providerId) {
    assertSecretKey(providerId);
    if (typeof this.database.upsertSyncProviderBinding !== "function") return;
    const existing = typeof this.database.getSyncProviderBinding === "function"
      ? this.database.getSyncProviderBinding(providerId)
      : null;
    // Do not steal another plugin's active binding. Empty plugin_id is an
    // unbind tombstone and may be refreshed idempotently.
    if (
      existing
      && typeof existing.pluginId === "string"
      && existing.pluginId.length > 0
      && existing.pluginId !== pluginId
    ) {
      return;
    }
    // Consume leftover intermediate-build map markers so they cannot re-seed
    // a binding if the tombstone is ever cleared. Delete under this plugin and
    // any residual map rows for the same provider across plugins.
    const mapKey = `sync-provider-map:${providerId}`;
    if (typeof this.database.deleteSecret === "function") {
      try {
        this.database.deleteSecret(pluginId, mapKey);
      } catch {
        /* ignore */
      }
    }
    if (typeof this.database.findSecretsByKey === "function" && typeof this.database.deleteSecret === "function") {
      for (const row of this.database.findSecretsByKey(mapKey) || []) {
        if (typeof row?.pluginId !== "string" || typeof row?.key !== "string") continue;
        try {
          this.database.deleteSecret(row.pluginId, row.key);
        } catch {
          /* ignore */
        }
      }
    }
    // Tombstone with empty plugin_id so leftover sync-provider-map:* secret
    // rows cannot re-promote this provider on the next database open.
    this.database.upsertSyncProviderBinding(providerId, "");
  }

  resolve(pluginId, secret) {
    this.#assertAvailable();
    const record = this.getRecordByReference(pluginId, secret);
    try {
      return this.safeStorage.decryptString(record.ciphertext);
    } catch {
      throw new PluginRpcError(RPC_ERRORS.dataLoss, "Plugin secret could not be decrypted");
    }
  }

  /**
   * Decrypts a secret stored by this plugin itself in its own safeStorage-encrypted
   * namespace. Never accesses Netcatty Vault credentials or another plugin's secrets.
   */
  getPlaintext(pluginId, key) {
    this.#assertAvailable();
    assertSecretKey(key);
    const record = this.#visibleRecord(pluginId, key);
    if (!record) return undefined;
    try {
      return this.safeStorage.decryptString(record.ciphertext);
    } catch {
      throw new PluginRpcError(RPC_ERRORS.dataLoss, "Plugin secret could not be decrypted");
    }
  }
}

module.exports = {
  MAX_SECRET_BYTES,
  PluginSecretStore,
  assertSecretKey,
  assertSecretRef,
};
