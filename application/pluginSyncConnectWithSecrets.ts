/**
 * Stage OS-encrypted candidate secrets, validate connectivity, then commit.
 * The committed credentials are left intact until validation and provider
 * connection persistence both succeed; an interrupted finalization is recovered
 * by comparing the persisted opaque reference with the staged set.
 */

export type PluginSyncSecretRef = { kind: 'secret'; id: string; key: string };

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
  putSecret: (params: {
    providerId: string;
    key: string;
    value: string;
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
  }) => Promise<unknown>;
  connect: (credential: PluginSyncSecretRef | undefined) => Promise<void>;
}

export async function storePluginSyncSecretsThenConnect(
  params: StorePluginSyncSecretsThenConnectParams,
): Promise<void> {
  const createdKeys: string[] = [];
  const overwrittenKeys: string[] = [];
  let credential: PluginSyncSecretRef | undefined = params.existingCredential;

  try {
    if (params.secrets.length > 0) {
      credential = undefined;
      for (const secret of params.secrets) {
        const ref = await params.putSecret({
          providerId: params.providerId,
          key: secret.secretKey,
          value: secret.value,
        });
        if (ref.created === false) {
          overwrittenKeys.push(secret.secretKey);
        } else {
          createdKeys.push(secret.secretKey);
        }
        // SyncConnectPayload.credential carries the primary (first) secret;
        // additional secrets remain addressable via secrets.get(key).
        if (!credential) credential = ref;
      }
    }
    await params.connect(credential);
    const stagedKeys = [...createdKeys, ...overwrittenKeys];
    if (stagedKeys.length > 0 && params.restoreSecrets) {
      // The saved opaque ref permits recovery after a crash or transient IPC
      // failure. Do not roll back a successfully persisted connection.
      try {
        await params.restoreSecrets({ providerId: params.providerId, keys: stagedKeys, discard: true });
      } catch {
        // Candidate ciphertext remains durable until the next reconnect.
      }
    }
  } catch (error) {
    const stagedKeys = [...createdKeys, ...overwrittenKeys];
    if (stagedKeys.length > 0 && params.restoreSecrets) {
      try {
        await params.restoreSecrets({ providerId: params.providerId, keys: stagedKeys });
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
