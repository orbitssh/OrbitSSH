import { monitorPreference, type MonitorPreference } from '../../domain/serverMonitor';
import { localStorageAdapter as store } from './localStorageAdapter';

export type MonitorSelectionSnapshot = {
  key: string | null;
  token: string | null;
  routes: ReadonlyMap<string, string>;
};
export type MonitorSelectionSave = 'saved' | 'conflict' | 'storage-error';

/** One per-origin lock covers read/compare/write in every open renderer. A
 * renderer without Web Locks must not silently perform non-atomic opt-in. */
export async function compareAndSetMonitorSelection(
  key: string,
  expected: string | null,
  decide: () => (Pick<MonitorPreference, 'selectedIds' | 'routes'> & { reviewNeeded?: boolean }) | null,
): Promise<MonitorSelectionSave> {
  try {
    const locks = navigator.locks;
    if (!locks) return 'storage-error';
    return await locks.request(key + ':selection-write', { mode: 'exclusive' }, () => {
      if (store.readString(key + ':selected') !== expected) return 'conflict';
      const next = decide();
      if (!next) return 'conflict';
      const selection = monitorPreference(next);
      // A revision prevents ABA: a stale modal cannot accidentally restore
      // a selection that another window changed and then restored.
      const written = store.write(key + ':selected', {
        selectedIds: selection.selectedIds, routes: selection.routes ?? {}, revision: crypto.randomUUID(),
        ...(next.reviewNeeded ? {reviewNeeded:true} : {}),
      });
      return written ? 'saved' : 'storage-error';
    });
  } catch {
    return 'storage-error';
  }
}
