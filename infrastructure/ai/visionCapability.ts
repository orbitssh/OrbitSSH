import { readDiscoveredModelVisionSupport } from './discoveredModelMetadata';

export type VisionSupport = 'yes' | 'no' | 'unknown';

export interface VisionModelContext {
  providerId?: string | null;
  modelId?: string | null;
  /** Optional authoritative flag from discovered provider metadata. */
  supportsVision?: boolean | null;
  /** Optional raw `/models` payload entry from provider discovery. */
  discoveredModel?: Record<string, unknown> | null;
}

const THINKING_SUFFIX_PATTERN = /\/(off|low|medium|high|xhigh|max)$/i;

function normalizeModelId(raw: string): { full: string; bare: string } {
  const trimmed = raw.trim().toLowerCase();
  const withoutThinking = trimmed.replace(THINKING_SUFFIX_PATTERN, '');
  const withoutTag = withoutThinking.includes(':')
    ? withoutThinking.slice(0, withoutThinking.indexOf(':'))
    : withoutThinking;
  const slashIndex = withoutTag.lastIndexOf('/');
  const bare = slashIndex >= 0 ? withoutTag.slice(slashIndex + 1) : withoutTag;
  return { full: withoutTag, bare };
}

const KNOWN_TEXT_ONLY_PATTERNS: readonly RegExp[] = [
  /^deepseek-(chat|reasoner|coder)\b/,
  /^deepseek-r1(\b|-|$)/,
  /^deepseek-v[23](\b|-|\.)/,
  /^o1-(mini|preview)(\b|-|$)/,
  /^o3-mini(\b|-|$)/,
  /^gpt-3\.5\b/,
  /^gpt-4(-0314|-0613|-32k\b)?$/,
  /^qwen[0-9.]*-coder(\b|-|$)/,
  /^qwq(\b|-|$)/,
  /^codestral(\b|-|$)/,
  /^devstral(\b|-|$)/,
  /^llama-?3\.1(\b|-|$)/,
  /^llama-?3\.3(\b|-|$)/,
  /^mistral-large(\b|-|$)/,
  /^claude-(2(\.\d)?|instant)(\b|-|$)/,
  /^gemini-embedding(\b|-|$)/,
  /^text-embedding\b/,
];

const KNOWN_VISION_PATTERNS: readonly RegExp[] = [
  /^gpt-4o(\b|-|$)/,
  /^chatgpt-4o(\b|-|$)/,
  /^gpt-4\.[15](\b|-|$)/,
  /^gpt-4-turbo(\b|-|$)/,
  /^gpt-4-vision(\b|-|$)/,
  /^gpt-5(\b|-|\.)/,
  /^o1(\b|-pro|-202\d|$)/,
  /^o3(\b|-pro|-202\d|$)/,
  /^o4-mini(\b|-|$)/,
  /^claude-(3|4|5)(\b|-|\.)/,
  /^claude-(sonnet|opus|haiku)(\b|-|$)/,
  /^gemini-/,
  /^qwen[0-9.]*-vl(\b|-|$)/,
  /^qwen3\.[567](\b|-|$)/,
  /^qvq(\b|-|$)/,
  /^glm-4(\.\d+)?v(\b|-|$)/,
  /^kimi-k2\.5(\b|-|$)/,
  /^kimi-vl(\b|-|$)/,
  /^moonshot-v1-.*vision/,
  /^doubao-seed(\b|-|$)/,
  /^doubao-[0-9.]*-?vision(\b|-|$)/,
  /^deepseek-vl(\d|\b|-|$)/,
  /^llava(\b|-|$)/,
  /^bakllava(\b|-|$)/,
  /^llama-?3\.2-.*vision/,
  /^llama-?4(\b|-|$)/,
  /^pixtral(\b|-|$)/,
  /^internvl(\b|-|$)/,
  /^minicpm-v(\b|-|$)/,
  /^gemma-?3(\b|-|$)/,
  /^grok-(2-vision|3|4)(\b|-|$)/,
  /^nova-(lite|pro|premier)(\b|-|$)/,
  /^phi-(3\.5-vision|4-multimodal)(\b|-|$)/,
  /^mimo-v2\.6-(flash|pro|pro-ultraspeed)$/,
  /^mimo-vl(\b|-|$)/,
  /^step-1v(\b|-|$)/,
];

/**
 * Deterministic model-family fallback for image input support.
 *
 * Returns `'unknown'` for unrecognized/custom model IDs so users on custom
 * relays or self-hosted vision models are never hard-blocked.
 */
export function inferModelVisionSupport(
  providerId?: string | null,
  modelId?: string | null,
): VisionSupport {
  if (!modelId || typeof modelId !== 'string' || !modelId.trim()) {
    return 'unknown';
  }
  const { bare } = normalizeModelId(modelId);
  if (!bare) return 'unknown';

  // Explicit multimodal markers (e.g. deepseek-vl2, llama-3.2-vision, qwen2.5-vl)
  // take precedence over text-only family prefixes.
  if (/(^|-)vl(\d|\b|-|$)|vision|multimodal/.test(bare)) {
    return 'yes';
  }

  for (const pattern of KNOWN_TEXT_ONLY_PATTERNS) {
    if (pattern.test(bare)) return 'no';
  }

  for (const pattern of KNOWN_VISION_PATTERNS) {
    if (pattern.test(bare)) return 'yes';
  }

  // Provider-level defaults only when model name didn't match either table:
  // never hard-block unknown models on custom/openrouter/ollama/etc.
  void providerId;
  return 'unknown';
}

/**
 * Two-layer vision capability resolver:
 * 1. Authoritative discovered metadata (`supportsVision` or raw `/models` payload).
 * 2. Deterministic model-family heuristic (`inferModelVisionSupport`).
 */
export function resolveModelVisionSupport(input: VisionModelContext): VisionSupport {
  if (typeof input.supportsVision === 'boolean') {
    return input.supportsVision ? 'yes' : 'no';
  }
  if (input.discoveredModel && typeof input.discoveredModel === 'object') {
    const discovered = readDiscoveredModelVisionSupport(input.discoveredModel);
    if (typeof discovered === 'boolean') {
      return discovered ? 'yes' : 'no';
    }
  }
  return inferModelVisionSupport(input.providerId, input.modelId);
}

function rejectsImages(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const text = value.slice(0, 2048);
  if (/format|size|mime|dimension|resolution|generation|image type|too large|invalid image|格式|大小|尺寸|过大|分辨率|类型|生成/i.test(text)) return false;
  return /^(image_input_not_supported|unsupported_image_input|vision_not_supported)$/i.test(text)
    || /does(n't| not) support (images?|vision|multimodal)\b|only supports text input|not a vision model/i.test(text)
    || /\b(images?|image_url|image inputs?|vision|multimodal inputs?) (is |are )?(not supported|only supported by certain models)/i.test(text)
    || /不支持(图片|图像|多模态)(输入|识别)?/.test(text);
}

// SDK wrappers can carry a generic message and a structured provider error.
// Never classify request payloads, transport failures or quota errors as a model capability.
export function isVisionUnsupportedProviderError(error: unknown, depth = 0): boolean {
  if (depth > 3) return false;
  if (!error || typeof error !== 'object') return rejectsImages(error);
  const e = error as Record<string, unknown>;
  const status = e.statusCode ?? e.status;
  if (typeof status === 'number' && ![400, 415, 422].includes(status)) return false;
  if (rejectsImages(e.code) || rejectsImages(e.message)) return true;
  if (typeof e.responseBody === 'string' && e.responseBody.length < 16384) {
    try {
      if (isVisionUnsupportedProviderError(JSON.parse(e.responseBody).error, depth + 1)) return true;
    } catch { /* Only structured error bodies are inspected. */ }
  }
  return [e.error, e.data, e.lastError, e.cause].some(child =>
    child != null && isVisionUnsupportedProviderError(child, depth + 1));
}
