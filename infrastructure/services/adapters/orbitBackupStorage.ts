import {
  DEFAULT_ENCRYPTED_SYNC_OBJECT_KEY,
  type EncryptedObjectStorage,
} from '../../../domain/encryptedObjectStorage';
import type { SyncedFile, WebDAVConfig } from '../../../domain/sync';
import type { WebDAVAdapter } from './WebDAVAdapter';

const BACKUP_PATH = '/api/sync/desktop/v1/vault';

export function orbitBackupStorage(
  config: WebDAVConfig | undefined,
  adapter: WebDAVAdapter,
  base: EncryptedObjectStorage,
): EncryptedObjectStorage | undefined {
  const endpoint = config && URL.parse(config.endpoint, 'https://invalid.local');
  if (endpoint?.pathname.replace(/\/$/, '') !== BACKUP_PATH) return undefined;

  function assertVaultKey(key: string) {
    if (key !== DEFAULT_ENCRYPTED_SYNC_OBJECT_KEY) {
      throw new Error('OrbitSSH Cloud supports only the encrypted vault snapshot');
    }
  }

  // Keep only the last encrypted read in this connection. Merge/preflight
  // callers still need the actual bytes, even when nothing changed remotely.
  let snapshot: { etag: string; bytes: Uint8Array } | undefined;

  return {
    ...base,
    async disconnect() {
      snapshot = undefined;
      await base.disconnect();
    },
    async getCapabilities() {
      return {
        revisions: true,
        conditionalWrites: true,
        atomicReplacement: true,
        maxObjectBytes: 12 * 1024 * 1024,
        maxObjects: 1,
      };
    },
    async readObject(key) {
      assertVaultKey(key);
      const previous = snapshot;
      const { remoteFile, etag, notModified } = await adapter.readRemote(previous?.etag);
      if (notModified && previous) {
        return {
          found: true, key, bytes: previous.bytes.slice(),
          revision: previous.etag, contentType: 'application/json',
        };
      }
      snapshot = undefined;
      if (!remoteFile) return { found: false, key, bytes: null };
      const bytes = new TextEncoder().encode(JSON.stringify(remoteFile));
      if (etag) snapshot = { etag, bytes: bytes.slice() };
      return {
        found: true,
        key,
        bytes,
        revision: etag,
        contentType: 'application/json',
      };
    },
    async writeObject(key, bytes, options) {
      assertVaultKey(key);
      const file = JSON.parse(new TextDecoder().decode(bytes)) as SyncedFile;
      // Always verify writes by reading back the actual server response.
      snapshot = undefined;
      const revision = await adapter.uploadWithRevision(file, options?.expectedRevision ?? undefined);
      return { created: options?.expectedRevision == null, revision };
    },
    async deleteObject(key, options) {
      assertVaultKey(key);
      snapshot = undefined;
      await adapter.deleteSync({ expectedRevision: options?.expectedRevision });
      return { deleted: true };
    },
  };
}
