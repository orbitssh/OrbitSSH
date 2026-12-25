/**
 * Stage OS-encrypted candidate secrets, validate connectivity, then commit.
 * The committed credentials are left intact until validation and provider
 * connection persistence both succeed; an interrupted finalization is recovered
 * by comparing the persisted opaque reference with the staged set.
 */

export type PluginSyncSecretRef = { kind: 'secret'; id: string; key: string; stagingOperationId?: string };

export interface PluginSyncConnectSecretInput {
  secretKey: string;
  value: string;
}

export interface PluginSyncPutSecretResult extends PluginSyncSecretRef {
  /** False when the durable (plugin,key) row already existed and was overwritten. */
  created?: boolean;
}

export interface StorePluginSyncSecretsThenConnectParams {
  providerId: string;
  secrets: readonly PluginSyncConnectSecretInput[];
  /** Reused when `secrets` is empty (edit non-secret fields / reconnect). */
  existingCredential?: PluginSyncSecretRef;
  /** Directly read connection reference, or confirmed absent local record. */
  previousCredential?: PluginSyncSecretRef | null;
  putSecret: (params: {
    providerId: string;
    key: string;
    value: string;
    operationId?: string;
    previousCredential?: PluginSyncSecretRef | null;
  }) => Promise<PluginSyncPutSecretResult>;
  deleteSecrets: (params: {
    providerId: string;
    keys: string[];
  }) => Promise<unknown>;
  /**
   * Discard staged candidates on failure (`discard: false`), or atomically
   * promote candidates after successful connect and persistence (`discard: true`).
   */
  restoreSecrets?: (params: {
    providerId: string;
    keys: string[];
    discard?: boolean;
    operationId?: string;
  }) => Promise<unknown>;
  connect: (credential: PluginSyncSecretRef | undefined) => Promise<void>;
}

export async function storePluginSyncSecretsThenConnect(
  params: StorePluginSyncSecretsThenConnectParams,
): Promise<void> {
  const createdKeys: string[] = [];
  const overwrittenKeys: string[] = [];
  let credential: PluginSyncSecretRef | undefined = params.existingCredential;
  const operationId = params.restoreSecrets && params.secrets.length > 0 ? crypto.randomUUID() : undefined;
  let connected = false;

  try {
    if (params.secrets.length > 0) {
      credential = undefined;
      for (const secret of params.secrets) {
        const ref = await params.putSecret({
          providerId: params.providerId,
          key: secret.secretKey,
          value: secret.value,
          ...(operationId ? { operationId } : {}),
          ...(params.previousCredential !== undefined ? { previousCredential: params.previousCredential } : {}),
        });
        if (ref.created === false) {
          overwrittenKeys.push(secret.secretKey);
        } else {
          createdKeys.push(secret.secretKey);
        }
        // SyncConnectPayload.credential carries the primary (first) secret;
        // additional secrets remain addressable via secrets.get(key).
        if (!credential) credential = operationId ? { ...ref, stagingOperationId: operationId } : ref;
      }
    }
    await params.connect(credential);
    connected = true;
    const stagedKeys = [...createdKeys, ...overwrittenKeys];
    if (stagedKeys.length > 0 && params.restoreSecrets) {
      // The saved opaque ref permits recovery after a crash or transient IPC
      // failure. Do not roll back a successfully persisted connection.
      // Logical finalization does not discard the old durable generation.
      // If this IPC fails after the connection was saved, report the issue
      // and leave both generations intact for recovery.
      await params.restoreSecrets({ providerId: params.providerId, keys: stagedKeys, discard: true,
        ...(operationId ? { operationId } : {}) });
    }
  } catch (error) {
    if (connected) throw new Error('Connection saved; restart OrbitSSH to finish credential recovery', { cause: error });
    const stagedKeys = [...createdKeys, ...overwrittenKeys];
    // A failed IPC response can hide a successful first stage write. The
    // exact transaction token, not the response count, authorizes rollback.
    const rollbackKeys = operationId ? params.secrets.map(secret => secret.secretKey) : stagedKeys;
    if (rollbackKeys.length > 0 && params.restoreSecrets) {
      try {
        await params.restoreSecrets({ providerId: params.providerId, keys: rollbackKeys,
          ...(operationId ? { operationId } : {}) });
      } catch {
        // Committed secrets are unchanged, even if IPC cleanup failed.
      }
    } else if (createdKeys.length > 0) {
      // Compatibility for callers without the staged-credential API.
      try { await params.deleteSecrets({ providerId: params.providerId, keys: createdKeys }); }
      catch { /* surface the original error */ }
    }
    throw error;
  }
}
