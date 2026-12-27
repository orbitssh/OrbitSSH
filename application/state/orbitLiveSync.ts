import { netcattyBridge } from '../../infrastructure/services/netcattyBridge';
import type { OrbitHint } from '../../domain/orbitCloudBackup';

export function watchOrbit(token: string, handler: (hint: OrbitHint) => void) {
  return netcattyBridge.get()?.orbitWatch?.(token, handler);
}

// A hint is only a wake-up. Always inspect the authoritative version. Preserve a
// trailing check when a new change arrives during a download or protected apply.
export function createOrbitReconciler(check: () => Promise<'ok' | 'busy' | 'retry'>) {
  let running = false;
  let pending = false;
  let closed = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function schedule(delay: number) {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      running = true;
      pending = false;
      const result = await check().catch(() => 'retry' as const);
      running = false;
      if (result === 'ok') failures = 0;
      if (pending || result === 'busy') schedule(300);
      else if (result === 'retry') schedule(Math.min(60000, 1500 * 2 ** Math.min(failures++, 6)));
    }, delay);
  }
  return {
    wake() {
      if (running) pending = true;
      else schedule(120);
    },
    close() { closed = true; clearTimeout(timer); },
  };
}

export async function loadOrbitDevices(token: string) {
  const read = netcattyBridge.get()?.orbitDevices;
  if (!read) throw new Error('Unavailable');
  return read(token);
}
