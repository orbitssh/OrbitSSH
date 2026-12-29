import type { OrbitQuota } from '../../domain/orbitAI';
import { STORAGE_KEY_AI_VISION_REJECTIONS } from '../config/storageKeys';
import { localStorageAdapter } from '../persistence/localStorageAdapter';
import { readCachedProviderModelCatalog } from './cattyProviderModels';
import type { ProviderConfig } from './types';
import { resolveModelVisionSupport, type VisionSupport } from './visionCapability';

const lifetime = 24 * 60 * 60 * 1000;
type Entry = { key: string; until: number };

// Persist only a cache fingerprint and its expiry. No URLs, credentials, messages or images.
function fingerprint(parts: unknown[]): string {
  const value = JSON.stringify(parts);
  let a = 2166136261, b = 5381;
  for (let i = 0; i < value.length; i++) {
    a = Math.imul(a ^ value.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ value.charCodeAt(i);
  }
  return (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36);
}

function providerKey(p: ProviderConfig, model: string) {
  return fingerprint(['provider', p.id, p.providerId, p.baseURL, p.style, p.openaiApi, model]);
}
function orbitKey(q: OrbitQuota) {
  return fingerprint(['cloud', q.model, q.screenshotProfile ?? '']);
}

let fallback: Entry[] | undefined;
function entries(): Entry[] {
  if (fallback) return fallback;
  try {
    const stored = localStorageAdapter.read<Entry[]>(STORAGE_KEY_AI_VISION_REJECTIONS);
    if (Array.isArray(stored)) return stored.slice(-128).filter(e => typeof e?.key === 'string' && Number.isFinite(e.until));
  } catch { /* storage disabled */ }
  return [];
}
function denied(key: string) {
  return entries().some(e => e.key === key && Date.now() < e.until);
}
function remember(key: string) {
  const now = Date.now();
  const next = entries().filter(e => e.key !== key && e.until > now).slice(-127);
  next.push({ key, until: now + lifetime });
  try {
    if (localStorageAdapter.write(STORAGE_KEY_AI_VISION_REJECTIONS, next)) {
      fallback = undefined;
      return;
    }
  } catch { /* keep an in-memory fallback */ }
  fallback = next;
}

export function rememberProviderRejection(provider: ProviderConfig, model: string) {
  if (model) remember(providerKey(provider, model));
}
export function rememberOrbitRejection(quota: OrbitQuota) {
  remember(orbitKey(quota));
}
export function orbitVision(quota?: OrbitQuota): VisionSupport {
  if (!quota) return 'unknown';
  return quota.screenshotAvailable && !denied(orbitKey(quota)) ? 'yes' : 'no';
}
export function providerVision(provider: ProviderConfig, model: string, explicit?: boolean): VisionSupport {
  if (denied(providerKey(provider, model))) return 'no';
  const supportsVision = explicit ?? readCachedProviderModelCatalog(provider)?.find(m => m.id === model)?.supportsVision;
  return resolveModelVisionSupport({ providerId: provider.providerId, modelId: model, supportsVision });
}
