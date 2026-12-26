import type { RdpAvcMode } from '../../domain/rdpGraphics';

// MS-RDPEGFX AVC420 is Annex B. Accept older peers' four-byte NAL lengths too.
export function parseAvcAccessUnit(input: Uint8Array) {
  if (!input.length || input.length > 32 * 1024 * 1024) throw new Error('Invalid AVC packet size');
  let data = input;
  const prefixAt = (i: number) => data[i] === 0 && data[i + 1] === 0
    ? data[i + 2] === 1 ? 3 : data[i + 2] === 0 && data[i + 3] === 1 ? 4 : 0
    : 0;
  if (!prefixAt(0)) {
    data = input.slice();
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let i = 0; i < data.length;) {
      if (i + 4 > data.length) throw new Error('Truncated AVC length');
      const len = view.getUint32(i);
      if (!len || len > data.length - i - 4) throw new Error('Invalid AVC length');
      view.setUint32(i, 1);
      i += 4 + len;
    }
  }
  let codec: string | undefined;
  let key = false;
  for (let i = 0; i < data.length;) {
    const prefix = prefixAt(i);
    if (!prefix) { i++; continue; }
    i += prefix;
    if (i >= data.length) throw new Error('Truncated AVC NAL');
    const type = data[i] & 31;
    if (type === 7 && i + 3 < data.length) {
      codec = 'avc1.' + Array.from(data.subarray(i + 1, i + 4), b => b.toString(16).padStart(2, '0')).join('');
    }
    if (type === 1 || type === 5) {
      key = type === 5;
      break;
    }
    i++;
  }
  return { data, key, codec };
}

interface Picture { width: number; height: number; data: Uint8Array; cropped?: boolean; nv12?: boolean; second?: Picture }
type Bounds = Uint16Array;
type Request = { planar: boolean; bounds?: Bounds; resolve: (picture: Picture) => void; reject: (error: Error) => void };

// Share one scratch canvas per connection. The returned ImageData owns its
// pixels, so another surface can draw immediately without overwriting them.
class AvcReadback {
  private context?: OffscreenCanvasRenderingContext2D;
  private disabled = false;

  read(frame: VideoFrame, width: number, height: number, bounds?: Bounds): Picture | undefined {
    if (this.disabled || typeof OffscreenCanvas === 'undefined' || width * height < 1024 * 768
      || frame.displayWidth !== width || frame.displayHeight !== height) return;
    const crop = bounds?.length === 4 && bounds[0] < bounds[2] && bounds[1] < bounds[3]
      && bounds[2] <= width && bounds[3] <= height
      && (bounds[2] - bounds[0]) * (bounds[3] - bounds[1]) < width * height;
    const x = crop ? bounds[0] : 0, y = crop ? bounds[1] : 0;
    const w = crop ? bounds[2] - x : width, h = crop ? bounds[3] - y : height;
    try {
      if (!this.context) {
        // Keep hardware video frames on the accelerated path for colour conversion.
        const ctx = new OffscreenCanvas(width, height).getContext('2d', {
          alpha: false, willReadFrequently: false,
        });
        if (!ctx) throw new Error('No video conversion canvas');
        this.context = ctx;
      }
      const ctx = this.context;
      if (ctx.canvas.width !== width) ctx.canvas.width = width;
      if (ctx.canvas.height !== height) ctx.canvas.height = height;
      if (ctx.isContextLost()) throw new Error('Video canvas lost');
      ctx.drawImage(frame, x, y, w, h, 0, 0, w, h);
      const { data } = ctx.getImageData(0, 0, w, h);
      if (ctx.isContextLost()) throw new Error('Video readback failed');
      return { width, height, cropped: !!crop, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
    } catch {
      // Retry this same frame via WebCodecs and avoid repeatedly probing a lost context.
      this.dispose();
    }
  }

  dispose() {
    this.disabled = true;
    this.context = undefined;
  }
}

async function copyFrame(frame: VideoFrame, request: Request, readback?: AvcReadback): Promise<Picture> {
  try {
    const width = frame.visibleRect?.width ?? frame.codedWidth;
    const height = frame.visibleRect?.height ?? frame.codedHeight;
    if (!width || !height || width > 8192 || height > 8192 || width * height > 16_777_216) {
      throw new Error('Unsupported AVC resolution');
    }
    if (request.planar) {
      // AVC444 uses both views of one AVC420 stream. RGB conversion loses
      // information in the auxiliary picture, so request native plane bytes.
      const nv12 = frame.format === 'NV12';
      if (!nv12 && frame.format !== 'I420') throw new Error('Unsupported AVC444 plane layout');
      const y = width * height;
      const stride = Math.ceil(width / 2);
      const chroma = stride * Math.ceil(height / 2);
      const data = new Uint8Array(y + 2 * chroma);
      const layout = [{ offset: 0, stride: width }, { offset: y, stride: nv12 ? 2 * stride : stride }];
      if (!nv12) layout.push({ offset: y + chroma, stride });
      await frame.copyTo(data, { layout });
      return { width, height, data, nv12 };
    }
    const converted = readback?.read(frame, width, height, request.bounds);
    if (converted) return converted;
    const data = new Uint8Array(width * height * 4);
    await frame.copyTo(data, { format: 'RGBA', layout: [{ offset: 0, stride: width * 4 }] });
    return { width, height, data };
  } finally {
    frame.close();
  }
}

// IronRDP suspends the current graphics batch until this frame is composited.
// Never flush between delta frames: flush would require another key frame.
class SurfaceDecoder {
  private decoder: VideoDecoder;
  private pending?: Request;
  private timestamp = 0;
  constructor(readonly codec: string, acceleration: HardwareAcceleration, readback?: AvcReadback) {
    this.decoder = new VideoDecoder({
      output: frame => {
        const request = this.pending;
        if (!request || frame.timestamp !== this.timestamp) { frame.close(); return; }
        void copyFrame(frame, request, readback).then(request.resolve, request.reject);
      },
      error: error => this.pending?.reject(error),
    });
    try {
      this.decoder.configure({ codec, optimizeForLatency: true, hardwareAcceleration: acceleration });
    } catch (error) {
      this.close();
      throw error;
    }
  }

  async submit(data: Uint8Array, key: boolean, planar: boolean, bounds?: Bounds): Promise<Picture> {
    if (this.pending) throw new Error('Overlapping AVC frames');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<Picture>((resolve, reject) => {
        this.pending = { resolve, reject, planar, bounds };
        timer = setTimeout(() => reject(new Error('AVC output timeout')), 2000);
        this.timestamp += 16667;
        this.decoder.decode(new EncodedVideoChunk({
          data, type: key ? 'key' : 'delta', timestamp: this.timestamp,
        }));
      });
    } finally {
      clearTimeout(timer);
      this.pending = undefined;
    }
  }

  close() {
    this.pending?.reject(new Error('AVC session closed'));
    if (this.decoder.state !== 'closed') this.decoder.close();
  }
}

export async function probeRdpAvc(width: number, height: number): Promise<HardwareAcceleration | null> {
  if (typeof VideoDecoder === 'undefined' || typeof EncodedVideoChunk === 'undefined'
    || typeof VideoFrame === 'undefined' || !VideoFrame.prototype.copyTo
    || width * height > 16_777_216 || width > 8192 || height > 8192) return null;
  for (const hardwareAcceleration of ['prefer-hardware', 'no-preference'] as const) {
    try {
      const result = await VideoDecoder.isConfigSupported({
        codec: 'avc1.420033', codedWidth: width, codedHeight: height,
        optimizeForLatency: true, hardwareAcceleration,
      });
      if (result.supported) return hardwareAcceleration;
    } catch { /* Try the platform default. */ }
  }
  return null;
}

// Returning no decoder extension is intentional: keep normal EGFX/bitmap
// negotiation intact. This never changes the RDP transport or its security.
export async function planRdpAvc(mode: RdpAvcMode, width: number, height: number, probe = probeRdpAvc) {
  if (mode === 'standard') return { status: 'clarity' } as const;
  if (mode === 'off') return { status: 'fallback' } as const;
  const acceleration = await probe(width, height);
  if (!acceleration) return { status: 'noDecoder' } as const;
  return { acceleration, extension: mode === 'auto' ? 'avc444_decoder' : 'avc420_decoder' } as const;
}

export class RdpAvcDecoder {
  private surfaces = new Map<number, SurfaceDecoder>();
  private disposed = false;
  private readback = new AvcReadback();
  private shown = false;
  failed = false;
  constructor(private acceleration: HardwareAcceleration, private onFirstFrame: () => void = () => {}) {}

  // A null payload releases one surface on DeleteSurface or ResetGraphics.
  decode = (id: number, bytes: Uint8Array | null, planar = false, second?: Uint8Array | null, bounds?: Bounds) => {
    if (bytes === null) {
      this.surfaces.get(id)?.close();
      this.surfaces.delete(id);
      return;
    }
    return this.decodeViews(id, bytes, planar, second, bounds);
  };

  private async decodeViews(id: number, bytes: Uint8Array, planar: boolean, second?: Uint8Array | null, bounds?: Bounds) {
    const frame = await this.decodeFrame(id, bytes, planar, bounds);
    if (second) frame.second = await this.decodeFrame(id, second, true);
    if (!this.shown && !this.disposed) {
      this.shown = true;
      this.onFirstFrame();
    }
    return frame;
  }

  private async decodeFrame(id: number, bytes: Uint8Array, planar: boolean, bounds?: Bounds) {
    try {
      if (this.disposed) throw new Error('AVC session closed');
      const { data, key, codec } = parseAvcAccessUnit(bytes);
      let surface = this.surfaces.get(id);
      if (!surface || (codec && codec !== surface.codec)) {
        if (!key || !codec) throw new Error('Missing AVC key frame or SPS');
        if (!surface && this.surfaces.size >= 8) throw new Error('Too many AVC surfaces');
        surface?.close();
        surface = new SurfaceDecoder(codec, this.acceleration, this.acceleration === 'prefer-hardware' ? this.readback : undefined);
        this.surfaces.set(id, surface);
      }
      return await surface.submit(data, key, planar, bounds);
    } catch (error) {
      if (!this.disposed) this.failed = true;
      throw error;
    }
  };

  dispose() {
    this.disposed = true;
    this.readback.dispose();
    for (const surface of this.surfaces.values()) surface.close();
    this.surfaces.clear();
  }
}


export const graphicsLabels = {
  clarity: 'Standard graphics · H.264 off',
  classic: 'Standard RDP · No graphics channel',
  pending: 'Waiting for graphics capabilities',
  nonAvc: 'Server selected non-AVC graphics',
  ready420: 'AVC420 negotiated · Waiting for video',
  ready444: 'AVC444 negotiated · Waiting for video',
  '420': 'H.264 · AVC420',
  '444': 'H.264 · AVC444',
  noDecoder: 'H.264 decoder unavailable',
  fallback: 'H.264 decode failed · Standard graphics',
  retry420: 'AVC444 failed · AVC420 compatibility mode',
} as const;
export type RdpGraphicsStatus = keyof typeof graphicsLabels;
export function isGraphicsStatus(value: unknown): value is RdpGraphicsStatus {
  return typeof value === 'string' && Object.hasOwn(graphicsLabels, value);
}
