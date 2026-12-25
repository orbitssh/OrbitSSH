import assert from 'node:assert/strict';
import test from 'node:test';
import { isGraphicsStatus, parseAvcAccessUnit, probeRdpAvc, RdpAvcDecoder } from './rdpAvc';

const keyFrame = Uint8Array.of(0, 0, 0, 1, 0x67, 0x42, 0xe0, 0x28, 0, 0, 1, 0x65, 42);
const deltaFrame = Uint8Array.of(0, 0, 1, 0x41, 42);

test('RDP AVC420 identifies Annex B SPS, key and delta NALs without copying', () => {
  const key = parseAvcAccessUnit(keyFrame);
  assert.equal(key.codec, 'avc1.42e028');
  assert.equal(key.key, true);
  assert.equal(key.data, keyFrame);
  assert.equal(parseAvcAccessUnit(deltaFrame).key, false);
});

test('RDP AVC420 normalizes length prefixes and rejects truncation', () => {
  const input = Uint8Array.of(0, 0, 0, 4, 0x67, 0x42, 0xe0, 0x28, 0, 0, 0, 2, 0x65, 42);
  const output = parseAvcAccessUnit(input);
  assert.equal(output.key, true);
  assert.equal(output.data[3], 1);
  assert.equal(output.data[11], 1);
  assert.equal(input[3], 4);
  for (const bytes of [[], [0, 0, 1], [0, 0, 0, 5, 3], [0, 0, 0, 0]]) {
    assert.throws(() => parseAvcAccessUnit(Uint8Array.from(bytes)));
  }
});

test('RDP AVC420 stays disabled without WebCodecs and rejects oversized desktops', async () => {
  assert.equal(await probeRdpAvc(9999, 9999), null);
  if (typeof VideoDecoder === 'undefined') assert.equal(await probeRdpAvc(1920, 1080), null);
});

test('RDP AVC420 keeps separate surface state, closes frames and detects lost references', async () => {
  const globals = globalThis as unknown as Record<string, unknown>;
  const origDecoder = globals.VideoDecoder;
  const origFrame = globals.VideoFrame;
  const origChunk = globals.EncodedVideoChunk;
  let created = 0, closed = 0, frames = 0, shown = 0;
  try {
    globals.VideoFrame = class { copyTo() {} };
    globals.EncodedVideoChunk = class {
      timestamp: number;
      constructor(chunk: EncodedVideoChunkInit) { this.timestamp = chunk.timestamp; }
    };
    globals.VideoDecoder = class {
      static async isConfigSupported(config: VideoDecoderConfig) {
        return { supported: config.hardwareAcceleration === 'no-preference' };
      }
      constructor(private init: VideoDecoderInit) { created++; }
      configure() {}
      decode(chunk: EncodedVideoChunk) {
        this.init.output({
          timestamp: chunk.timestamp, codedWidth: 2, codedHeight: 2, format: 'NV12',
          copyTo: (out: Uint8Array) => out.fill(45),
          close() { frames++; },
        } as unknown as VideoFrame);
      }
      close() { closed++; }
    };
    assert.equal(await probeRdpAvc(1920, 1080), 'no-preference');
    const decoder = new RdpAvcDecoder('no-preference', () => shown++);
    await decoder.decode(0, keyFrame);
    await decoder.decode(7, keyFrame);
    assert.equal((await decoder.decode(0, deltaFrame))?.data[0], 45);
    assert.equal(created, 2);
    assert.equal(frames, 3);
    assert.equal(shown, 1);
    const views = await decoder.decode(7, deltaFrame, true, deltaFrame);
    assert.equal(views?.nv12, true);
    assert.equal(views?.data.byteLength, 6);
    assert.equal(views?.second?.data.byteLength, 6);
    assert.equal(created, 2);
    assert.equal(frames, 5);
    decoder.decode(7, null);
    assert.equal(closed, 1);
    assert.equal(decoder.failed, false);
    await assert.rejects(async () => decoder.decode(7, deltaFrame), /key frame/);
    assert.equal(decoder.failed, true);
    decoder.dispose();
    decoder.dispose();
    assert.equal(closed, 2);
  } finally {
    if (origFrame) globals.VideoFrame = origFrame;
    else delete globals.VideoFrame;
    if (origChunk) globals.EncodedVideoChunk = origChunk;
    else delete globals.EncodedVideoChunk;
    if (origDecoder) globals.VideoDecoder = origDecoder;
    else delete globals.VideoDecoder;
  }
});

test('graphics telemetry distinguishes negotiated capabilities from decoded frames', () => {
  for (const state of ['classic', 'pending', 'nonAvc', 'ready420', 'ready444', '420', '444']) {
    assert.equal(isGraphicsStatus(state), true);
  }
  for (const state of [null, undefined, 'toString', 'unknown']) assert.equal(isGraphicsStatus(state), false);
});

test('AVC420 reads only damaged pixels, survives resize and retries the same frame on context loss', async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const original = new Map(['VideoDecoder', 'EncodedVideoChunk', 'OffscreenCanvas'].map(k => [k, g[k]]));
  let width = 3456, height = 1858, copies = 0, frames = 0, contexts = 0, lost = false;
  const draws: number[][] = [];
  const decoder = new RdpAvcDecoder('prefer-hardware');
  try {
    g.EncodedVideoChunk = class {
      timestamp: number;
      constructor(chunk: EncodedVideoChunkInit) { this.timestamp = chunk.timestamp; }
    };
    g.VideoDecoder = class {
      constructor(private init: VideoDecoderInit) {}
      configure() {}
      decode(chunk: EncodedVideoChunk) {
        this.init.output({
          timestamp: chunk.timestamp, codedWidth: width, codedHeight: height,
          displayWidth: width, displayHeight: height, format: 'NV12',
          copyTo(out: Uint8Array) { copies++; out[0] = 42; },
          close() { frames++; },
        } as unknown as VideoFrame);
      }
      close() {}
    };
    g.OffscreenCanvas = class {
      constructor(public width: number, public height: number) {}
      getContext() {
        contexts++;
        return {
          canvas: this,
          isContextLost: () => lost,
          drawImage: (_frame: unknown, ...args: number[]) => draws.push([this.width, this.height, ...args]),
          getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        };
      }
    };
    const bounds = Uint16Array.of(257, 121, 1537, 841);
    const first = await decoder.decode(0, keyFrame, false, null, bounds);
    assert.equal(first?.cropped, true);
    assert.equal(first?.width, 3456);
    assert.equal(first?.data.length, 1280 * 720 * 4);
    assert.deepEqual(draws[0], [3456, 1858, 257, 121, 1280, 720, 0, 0, 1280, 720]);
    width = 1280;
    height = 720;
    const full = await decoder.decode(0, deltaFrame, false, null, bounds);
    assert.equal(full?.cropped, false);
    assert.deepEqual(draws[1], [1280, 720, 0, 0, 1280, 720, 0, 0, 1280, 720]);
    assert.equal(copies, 0);
    const planar = await decoder.decode(0, deltaFrame, true);
    assert.equal(planar?.data.length, width * height * 1.5);
    lost = true;
    assert.equal((await decoder.decode(0, deltaFrame))?.data[0], 42);
    lost = false;
    assert.equal((await decoder.decode(0, deltaFrame))?.data[0], 42);
    assert.equal(copies, 3);
    assert.equal(draws.length, 2);
    assert.equal(contexts, 1);
    assert.equal(frames, 5);
    assert.equal(decoder.failed, false);
  } finally {
    decoder.dispose();
    for (const [key, value] of original) {
      if (value === undefined) delete g[key];
      else g[key] = value;
    }
  }
});
