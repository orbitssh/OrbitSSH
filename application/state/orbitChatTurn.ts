import type { OrbitAIError, OrbitAIResponse, OrbitQuota } from '../../domain/orbitAI';
import type { ChatMessageAttachment } from '../../infrastructure/ai/types';
import { orbitVision, rememberOrbitRejection } from '../../infrastructure/ai/visionPolicy';
import { requestOrbitAI } from '../../infrastructure/services/orbitAI';

// Re-encode in a local canvas. No remote URLs, file paths, extra frames or metadata.
export async function prepareOrbitImage(file: ChatMessageAttachment): Promise<string> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.mediaType) || file.base64Data.length > 24 * 1024 * 1024) {
    throw new Error('imageUnsupported');
  }
  const image = new Image();
  image.src = 'data:' + file.mediaType + ';base64,' + file.base64Data;
  await image.decode();
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 1536 / Math.max(image.naturalWidth, image.naturalHeight));
  for (let attempt = 0; attempt < 6; attempt++) {
    const factor = scale * 0.8 ** attempt;
    canvas.width = Math.max(1, Math.round(image.naturalWidth * factor));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * factor));
    const ctx = canvas.getContext('2d');
    if (!ctx) break;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = canvas.toDataURL('image/png').split(',')[1];
    if (png && png.length <= 1048576) return png;
  }
  throw new Error('imageUnsupported');
}

export function orbitTurnError(
  quota: OrbitQuota | undefined, text: string, files: ChatMessageAttachment[], skills: string[],
): OrbitAIError | undefined {
  if (!quota?.available) return 'unavailable';
  if (!quota.remaining) return 'empty';
  if (skills.length || files.some(f => !f.terminalSelection && !f.mediaType.startsWith('image/'))) return 'unsupportedContext';
  const images = files.filter(f => f.mediaType.startsWith('image/'));
  if (images.length && orbitVision(quota) === 'no') return 'visionDenied';
  if (images.length > 1) return 'imageUnsupported';
  if (!text.trim() || text.length > 32000) return 'invalid';
}

export async function sendOrbitTurn(
  quota: OrbitQuota, text: string, files: ChatMessageAttachment[], signal: AbortSignal,
  request = requestOrbitAI, prepare = prepareOrbitImage,
): Promise<OrbitAIResponse> {
  const error = orbitTurnError(quota, text, files, []);
  if (error) return { error };
  const image = files.find(f => f.mediaType.startsWith('image/'));
  let imagePng: string | undefined;
  if (image) {
    try { imagePng = await prepare(image); }
    catch { return { error: 'imageUnsupported' }; }
  }
  if (signal.aborted) return { error: 'cancelled' };
  const ids = { session: quota.session, id: crypto.randomUUID() };
  const stop = () => { void request({ kind:'cancel', ...ids }); };
  signal.addEventListener('abort', stop, { once:true });
  try {
    const reply = await request({ kind:'chat', ...ids, text, imagePng, explain:false, locale:'en' });
    if (!signal.aborted && imagePng && 'error' in reply && reply.error === 'visionDenied') {
      rememberOrbitRejection(quota);
    }
    return reply;
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
