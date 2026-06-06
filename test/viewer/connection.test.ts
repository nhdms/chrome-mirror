import { describe, it, expect } from 'vitest';
import { parseFrame } from '../../src/viewer/connection.js';
import { FRAME_FLAG_HAS_META } from '../../src/shared/protocol.js';

function buildFrameWithMeta(meta: object, jpeg: Uint8Array): ArrayBuffer {
  const metaJson = JSON.stringify(meta);
  const metaBytes = new TextEncoder().encode(metaJson);
  const buf = new ArrayBuffer(1 + 4 + metaBytes.length + jpeg.length);
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);
  view.setUint8(0, FRAME_FLAG_HAS_META);
  view.setUint32(1, metaBytes.length, false); // big-endian
  u8.set(metaBytes, 5);
  u8.set(jpeg, 5 + metaBytes.length);
  return buf;
}

function buildFrameNoMeta(jpeg: Uint8Array): ArrayBuffer {
  const buf = new ArrayBuffer(1 + jpeg.length);
  const u8 = new Uint8Array(buf);
  u8[0] = 0; // no flags
  u8.set(jpeg, 1);
  return buf;
}

describe('parseFrame', () => {
  const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xaa, 0xbb]);
  const fakeMeta = { width: 1920, height: 1080, timestamp: 1234 };

  it('returns null for empty buffer', () => {
    expect(parseFrame(new ArrayBuffer(0), null)).toBeNull();
  });

  it('parses frame with metadata (bit0=1)', () => {
    const buf = buildFrameWithMeta(fakeMeta, fakeJpeg);
    const result = parseFrame(buf, null);
    expect(result).not.toBeNull();
    expect(result!.metadata).toMatchObject(fakeMeta);
    expect(new Uint8Array(result!.frameData)).toEqual(fakeJpeg);
  });

  it('parses frame without metadata (bit0=0), reuses cached meta', () => {
    const cached = { width: 800, height: 600, timestamp: 99 };
    const buf = buildFrameNoMeta(fakeJpeg);
    const result = parseFrame(buf, cached as any);
    expect(result).not.toBeNull();
    expect(result!.metadata).toBe(cached); // same reference
    expect(new Uint8Array(result!.frameData)).toEqual(fakeJpeg);
  });

  it('returns null for truncated has-meta frame', () => {
    // Only flag byte + partial uint32
    const buf = new ArrayBuffer(3);
    new DataView(buf).setUint8(0, FRAME_FLAG_HAS_META);
    expect(parseFrame(buf, null)).toBeNull();
  });

  it('returns null for has-meta frame where body is truncated', () => {
    const metaBytes = new TextEncoder().encode('{"width":1}');
    // Claim metaLen = metaBytes.length but provide less data
    const buf = new ArrayBuffer(1 + 4 + 2); // only 2 bytes of claimed 11
    const view = new DataView(buf);
    view.setUint8(0, FRAME_FLAG_HAS_META);
    view.setUint32(1, metaBytes.length, false);
    expect(parseFrame(buf, null)).toBeNull();
  });

  it('no-meta frame with no cached meta returns null metadata (not null result)', () => {
    const buf = buildFrameNoMeta(fakeJpeg);
    const result = parseFrame(buf, null);
    expect(result).not.toBeNull();
    expect(result!.metadata).toBeNull();
  });
});
