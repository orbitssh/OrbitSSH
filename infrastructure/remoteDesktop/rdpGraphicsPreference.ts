import type { RdpGraphicsPreference } from '../../domain/rdpGraphics';
import { STORAGE_KEY_RDP_GRAPHICS_MODE_PREFIX } from '../config/storageKeys';
import { localStorageAdapter } from '../persistence/localStorageAdapter';

// Local presentation preference only. A host-specific key avoids a cross-window
// read/modify/write race between unrelated hosts. Never save negotiated fallback.
export function loadRdpGraphicsPreference(hostId: string): RdpGraphicsPreference {
  try {
    if (hostId && localStorageAdapter.readString(STORAGE_KEY_RDP_GRAPHICS_MODE_PREFIX + hostId) === 'accelerated') {
      return 'accelerated';
    }
  } catch { /* unavailable storage: use the readable default */ }
  return 'clarity';
}

export function saveRdpGraphicsPreference(hostId: string, value: RdpGraphicsPreference): void {
  if (!hostId) return;
  try {
    const key = STORAGE_KEY_RDP_GRAPHICS_MODE_PREFIX + hostId;
    if (value === 'clarity') localStorageAdapter.remove(key);
    else localStorageAdapter.writeString(key, value);
  } catch { /* still usable in this session if storage is unavailable */ }
}
