import {
  DEFAULT_ENCRYPTED_SYNC_OBJECT_KEY,
  type EncryptedObjectStorage,
} from '../../../domain/encryptedObjectStorage';
import type { SyncedFile } from '../../../domain/sync';
import type { WebDAVAdapter } from './WebDAVAdapter';

/** Third-party WebDAV differs from Orbit Cloud: strong HTTP revisions may
 * be unavailable, and padded writes are not guaranteed atomic by the server.
 */
export function webdavBackupStorage(
  adapter: WebDAVAdapter,
  base: EncryptedObjectStorage,
): EncryptedObjectStorage {
  const assertVaultKey = (key: string) => {
    if (key !== DEFAULT_ENCRYPTED_SYNC_OBJECT_KEY) {
      throw new Error('WebDAV supports only the encrypted vault snapshot');
    }
  };
  return {
    ...base,
    async getCapabilities() {
      return { revisions: true, conditionalWrites: true, atomicReplacement: false };
    },
    async readObject(key) {
      assertVaultKey(key);
      const { remoteFile, etag } = await adapter.readRemote();
      if (!remoteFile) return { found: false, key, bytes: null };
      return {
        found: true, key, bytes: new TextEncoder().encode(JSON.stringify(remoteFile)),
        revision: etag, contentType: 'application/json',
      };
    },
    async writeObject(key, bytes, options) {
      assertVaultKey(key);
      const file = JSON.parse(new TextDecoder().decode(bytes)) as SyncedFile;
      const revision = await adapter.uploadWithRevision(file, options?.expectedRevision);
      return { created: options?.expectedRevision === null, revision };
    },
    async deleteObject(key, options) {
      assertVaultKey(key);
      await adapter.deleteSync({ expectedRevision: options?.expectedRevision });
      return { deleted: true };
    },
  };
}
