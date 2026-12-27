import { matchesPersistedHostDraft } from '../../domain/hostEditorMerge';
import type { Host } from '../../domain/models';
/** The rendered host store is optimistic; a failed or fire-and-forget update cannot authorize billing. */
export async function confirmHostPersistence(result: unknown, expected: Host | undefined, readPersistedHosts: () => Promise<Host[]>): Promise<boolean> {
  if (!expected) return false;
  if (result === 'written' || result === true) return true;
  if (result !== 'unchanged') return false;
  return (await readPersistedHosts()).some(host => host.id === expected.id && matchesPersistedHostDraft(expected,host));
}
