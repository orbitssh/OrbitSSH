import { decryptProviderHeaders } from './providerHeaderCredentials';
import { decryptField } from '../persistence/secureFieldAdapter';
import { buildModelDiscoveryHeaders, resolveModelsDiscoveryEndpoint } from './modelDiscoveryHeaders';
import { normalizeOllamaSdkBaseURL } from './ollamaCompatBaseUrl';
import { buildProviderProbeUrl, type ProviderProbeFetchBridge } from './providerConnectionProbe';
import { parseFetchedModels, type DiscoveredModel } from './discoveredModelMetadata';
import { PROVIDER_PRESETS, resolveProviderDiscoveryStyle, type ProviderConfig, type ProviderStyle } from './types';
import {
  buildProviderSeedModels,
  mergeComposerModels,
  type ComposerPickerModel,
} from './composerPicker';

export interface ProviderModelCatalog {
  models: ComposerPickerModel[];
  fetched: boolean;
  error?: string;
}

const MAX_CATALOGS = 32;
const catalogCache = new Map<string, { key: string; models: ComposerPickerModel[]; expiresAt: number }>();
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
const pendingCatalogs = new Map<string, symbol>();

function remember<T>(cache: Map<string, T>, id: string, value: T) {
  cache.delete(id);
  cache.set(id, value);
  if (cache.size > MAX_CATALOGS) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
}

// One timer for the whole cache. No closure captures a model array.
function scheduleExpiry() {
  clearTimeout(expiryTimer);
  expiryTimer = undefined;
  const now = Date.now();
  let next = Infinity;
  for (const [id, entry] of catalogCache) {
    if (entry.expiresAt <= now) catalogCache.delete(id);
    else next = Math.min(next, entry.expiresAt);
  }
  if (next !== Infinity) {
    expiryTimer = setTimeout(scheduleExpiry, next - now);
    if (typeof expiryTimer === 'object') expiryTimer.unref?.();
  }
}

const catalogListeners = new Set<() => void>();
export function subscribeProviderCatalog(listener: () => void) {
  catalogListeners.add(listener);
  return () => { catalogListeners.delete(listener); };
}
const CATALOG_TTL_MS = 5 * 60 * 1000;

/** Length + FNV-1a of the stored secret so a key rotation busts the catalog cache. */
function credentialFingerprint(value: string | undefined): string {
  const raw = String(value || '');
  if (!raw) return '0';
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${raw.length}:${(hash >>> 0).toString(16)}`;
}

export function readCachedProviderModelCatalog(
  provider: ProviderConfig,
): ComposerPickerModel[] | null {
  const cached = catalogCache.get(provider.id);
  if (!cached) return null;
  if (cached.expiresAt <= Date.now()) {
    scheduleExpiry();
    return null;
  }
  if (cached.key !== providerModelCacheKey(provider)) return null;
  remember(catalogCache, provider.id, cached);
  return cached.models;
}

export function providerModelCacheKey(provider: ProviderConfig): string {
  return [
    provider.id,
    provider.providerId,
    provider.style ?? '',
    provider.baseURL ?? '',
    provider.skipTLSVerify ? '1' : '0',
    credentialFingerprint(provider.apiKey),
    credentialFingerprint(JSON.stringify(provider.customHeaders)),
  ].join('|');
}

export function resolveProviderDiscoveryBaseURL(provider: ProviderConfig): string {
  const raw = provider.baseURL || PROVIDER_PRESETS[provider.providerId]?.defaultBaseURL || '';
  if (!raw) return '';
  return provider.providerId === 'ollama' ? normalizeOllamaSdkBaseURL(raw) : raw;
}

export function seedProviderModelCatalog(provider: ProviderConfig): ProviderModelCatalog {
  return {
    models: buildProviderSeedModels(provider),
    fetched: false,
  };
}

export function clearProviderModelCatalogCache(id?: string): void {
  // Do not let an in-flight fetch repopulate a removed provider.
  for (const cache of [catalogCache, pendingCatalogs]) {
    if (id === undefined) cache.clear();
    else cache.delete(id);
  }
  scheduleExpiry();
  catalogListeners.forEach(notify => notify());
}

/** Settings and chat use the same catalog, with their own credential handling. */
export async function fetchDiscoveredModels(
  aiFetch: NonNullable<ProviderProbeFetchBridge['aiFetch']>,
  url: string,
  headers: Record<string, string>,
  style: ProviderStyle,
  skipTLSVerify?: boolean,
): Promise<DiscoveredModel[]> {
  const get = (target: string) => aiFetch(
    target, 'GET', headers, undefined, undefined, undefined, undefined, skipTLSVerify,
  );
  const result = await get(url);
  if (!result.ok) throw new Error(result.error || 'Failed to fetch models');
  const parsed = JSON.parse(result.data);
  const models = parseFetchedModels(parsed);

  // Sub2API's ordinary OpenAI list also carries Anthropic's type/display_name.
  // Only negotiate the Codex manifest on this shape, never on every provider.
  if (style !== 'openai' || !Array.isArray(parsed?.data)
    || !models.some(model => model.contextWindow == null)
    || !parsed.data.some((entry: Record<string, unknown>) =>
      entry?.object === 'model' && entry.type === 'model' && typeof entry.display_name === 'string')) {
    return models;
  }

  // Optional metadata must not block a working picker on a slow gateway.
  let timeout: number | ReturnType<typeof setTimeout> | undefined;
  try {
    const endpoint = new URL(url);
    endpoint.searchParams.set('format', 'codex');
    const response = await Promise.race([
      get(endpoint.href),
      new Promise<undefined>(resolve => { timeout = setTimeout(resolve, 5_000); }),
    ]);
    if (!response?.ok) return models;
    const manifest = JSON.parse(response.data);
    if (!Array.isArray(manifest?.models)) return models;
    const limits = new Map(parseFetchedModels(manifest).map(model => [model.id, model]));
    // Preserve the ordinary model allowlist, display names and explicit limits.
    for (const model of models) {
      const extra = limits.get(model.id);
      if (model.supportsVision == null && extra?.supportsVision != null) model.supportsVision = extra.supportsVision;
      if (model.contextWindow != null) continue;
      if (extra?.contextWindow == null) continue;
      model.contextWindow = extra.contextWindow;
      if (extra.maxContextWindow != null) model.maxContextWindow = extra.maxContextWindow;
    }
  } catch {
    // Older deployments may not support this representation.
  } finally {
    clearTimeout(timeout);
  }
  return models;
}

export async function fetchProviderModelCatalog(
  provider: ProviderConfig,
  bridge: ProviderProbeFetchBridge | undefined,
): Promise<ProviderModelCatalog> {
  const seed = seedProviderModelCatalog(provider);
  const cacheKey = providerModelCacheKey(provider);
  const cached = readCachedProviderModelCatalog(provider);
  if (cached) {
    return {
      models: mergeComposerModels(seed.models, cached),
      fetched: true,
    };
  }

  const style = resolveProviderDiscoveryStyle(provider);
  const endpoint = resolveModelsDiscoveryEndpoint(style, undefined);
  const baseURL = resolveProviderDiscoveryBaseURL(provider);
  if (!endpoint || !baseURL || !bridge?.aiFetch) {
    return seed;
  }

  const id = provider.id;
  const request = Symbol();
  remember(pendingCatalogs, id, request);
  try {
    const apiKey = await decryptField(provider.apiKey);
    if (provider.providerId !== 'ollama' && !apiKey) {
      return seed;
    }
    if (bridge.aiAllowlistAddHost) {
      await bridge.aiAllowlistAddHost(baseURL);
    }
    const url = buildProviderProbeUrl(baseURL, endpoint);
    const headers = buildModelDiscoveryHeaders(
      style,
      apiKey,
      await decryptProviderHeaders(provider.customHeaders),
      baseURL,
    );
    const list = await fetchDiscoveredModels(bridge.aiFetch, url, headers, style, provider.skipTLSVerify);
    const fetched = list.map(model => ({ ...model, name: model.name || model.id }))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (pendingCatalogs.get(id) === request) {
      remember(catalogCache, id, { key: cacheKey, models: fetched, expiresAt: Date.now() + CATALOG_TTL_MS });
      scheduleExpiry();
      catalogListeners.forEach(notify => notify());
    }
    return {
      models: mergeComposerModels(seed.models, fetched),
      fetched: true,
    };
  } catch (error) {
    return {
      ...seed,
      error: error instanceof Error ? error.message : 'Failed to fetch models',
    };
  } finally {
    if (pendingCatalogs.get(id) === request) pendingCatalogs.delete(id);
  }
}
