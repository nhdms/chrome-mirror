import { describe, it, expect } from 'vitest';
import {
  encodeInput,
  decodeInput,
  INPUT_KIND_MOUSE_MOVE,
  INPUT_KIND_MOUSE_PRESSED,
  INPUT_KIND_MOUSE_RELEASED,
  INPUT_KIND_WHEEL,
  INPUT_KIND_KEY_DOWN,
  INPUT_KIND_KEY_UP,
  INPUT_HEADER_SIZE,
} from '../../src/shared/protocol.js';

describe('encodeInput / decodeInput round-trip', () => {
  it('mouseMove', () => {
    const buf = encodeInput({
      kind: INPUT_KIND_MOUSE_MOVE,
      modifiers: 2,
      x: 0.25,
      y: 0.75,
      seq: 42,
    });
    expect(buf.byteLength).toBe(INPUT_HEADER_SIZE);

    const parsed = decodeInput(buf);
    expect(parsed).not.toBeNull();
    expect(parsed!.kind).toBe(INPUT_KIND_MOUSE_MOVE);
    if (parsed!.kind === INPUT_KIND_MOUSE_MOVE) {
      expect(parsed!.modifiers).toBe(2);
      expect(parsed!.x).toBeCloseTo(0.25, 5);
      expect(parsed!.y).toBeCloseTo(0.75, 5);
      expect(parsed!.seq).toBe(42);
    }
  });

  it('mousePressed with clickCount', () => {
    const buf = encodeInput({
      kind: INPUT_KIND_MOUSE_PRESSED,
      button: 'left',
      modifiers: 0,
      clickCount: 2,
      x: 0.5,
      y: 0.5,
      seq: 7,
    });
    expect(buf.byteLength).toBe(INPUT_HEADER_SIZE);

    const parsed = decodeInput(buf);
    expect(parsed).not.toBeNull();
    expect(parsed!.kind).toBe(INPUT_KIND_MOUSE_PRESSED);
    if (parsed!.kind === INPUT_KIND_MOUSE_PRESSED) {
      expect(parsed!.button).toBe(1 /* left */);
      expect(parsed!.clickCount).toBe(2);
      expect(parsed!.x).toBeCloseTo(0.5, 5);
      expect(parsed!.seq).toBe(7);
    }
  });

  it('mouseReleased', () => {
    const buf = encodeInput({
      kind: INPUT_KIND_MOUSE_RELEASED,
      button: 'right',
      modifiers: 8,
      x: 0.1,
      y: 0.9,
      seq: 99,
    });
    const parsed = decodeInput(buf);
    expect(parsed).not.toBeNull();
    expect(parsed!.kind).toBe(INPUT_KIND_MOUSE_RELEASED);
    if (parsed!.kind === INPUT_KIND_MOUSE_RELEASED) {
      expect(parsed!.button).toBe(3 /* right */);
      expect(parsed!.modifiers).toBe(8);
      expect(parsed!.seq).toBe(99);
    }
  });

  it('wheel with deltas', () => {
    const buf = encodeInput({
      kind: INPUT_KIND_WHEEL,
      modifiers: 0,
      x: 0.3,
      y: 0.6,
      deltaX: -120,
      deltaY: 240,
      seq: 5,
    });
    expect(buf.byteLength).toBe(INPUT_HEADER_SIZE);

    const parsed = decodeInput(buf);
    expect(parsed).not.toBeNull();
    expect(parsed!.kind).toBe(INPUT_KIND_WHEEL);
    if (parsed!.kind === INPUT_KIND_WHEEL) {
      expect(parsed!.deltaX).toBeCloseTo(-120, 1);
      expect(parsed!.deltaY).toBeCloseTo(240, 1);
      expect(parsed!.x).toBeCloseTo(0.3, 5);
      expect(parsed!.y).toBeCloseTo(0.6, 5);
      expect(parsed!.seq).toBe(5);
    }
  });

  it('keyDown with key + code + text', () => {
    const buf = encodeInput({
      kind: INPUT_KIND_KEY_DOWN,
      modifiers: 0,
      key: 'a',
      code: 'KeyA',
      text: 'a',
      seq: 1,
    });
    expect(buf.byteLength).toBeGreaterThan(INPUT_HEADER_SIZE);

    const parsed = decodeInput(buf);
    expect(parsed).not.toBeNull();
    expect(parsed!.kind).toBe(INPUT_KIND_KEY_DOWN);
    if (parsed!.kind === INPUT_KIND_KEY_DOWN) {
      expect(parsed!.key).toBe('a');
      expect(parsed!.code).toBe('KeyA');
      expect(parsed!.text).toBe('a');
      expect(parsed!.seq).toBe(1);
    }
  });

  it('keyDown without text (non-printable)', () => {
    const buf = encodeInput({
      kind: INPUT_KIND_KEY_DOWN,
      modifiers: 0,
      key: 'Enter',
      code: 'Enter',
      seq: 2,
    });
    const parsed = decodeInput(buf);
    expect(parsed).not.toBeNull();
    if (parsed!.kind === INPUT_KIND_KEY_DOWN) {
      expect(parsed!.key).toBe('Enter');
      expect(parsed!.text).toBe('');
    }
  });

  it('keyUp (no text field)', () => {
    const buf = encodeInput({
      kind: INPUT_KIND_KEY_UP,
      modifiers: 4,
      key: 'Escape',
      code: 'Escape',
      seq: 3,
    });
    const parsed = decodeInput(buf);
    expect(parsed).not.toBeNull();
    expect(parsed!.kind).toBe(INPUT_KIND_KEY_UP);
    if (parsed!.kind === INPUT_KIND_KEY_UP) {
      expect(parsed!.key).toBe('Escape');
      expect(parsed!.code).toBe('Escape');
      expect(parsed!.modifiers).toBe(4);
    }
  });

  it('keyDown with multi-byte UTF-8 key (emoji)', () => {
    const buf = encodeInput({
      kind: INPUT_KIND_KEY_DOWN,
      modifiers: 0,
      key: '😀',
      code: 'Unidentified',
      text: '😀',
      seq: 10,
    });
    const parsed = decodeInput(buf);
    expect(parsed).not.toBeNull();
    if (parsed!.kind === INPUT_KIND_KEY_DOWN) {
      expect(parsed!.key).toBe('😀');
      expect(parsed!.text).toBe('😀');
    }
  });

  it('returns null for buffer shorter than header', () => {
    const buf = new ArrayBuffer(10);
    expect(decodeInput(buf)).toBeNull();
  });

  it('returns null for unknown kind', () => {
    const buf = new ArrayBuffer(INPUT_HEADER_SIZE);
    new DataView(buf).setUint8(0, 99);
    expect(decodeInput(buf)).toBeNull();
  });

  it('returns null for mouseMove with wrong size', () => {
    // Extra byte makes it invalid.
    const buf = new ArrayBuffer(INPUT_HEADER_SIZE + 1);
    new DataView(buf).setUint8(0, INPUT_KIND_MOUSE_MOVE);
    expect(decodeInput(buf)).toBeNull();
  });

  it('little-endian: float32 x/y decode correctly', () => {
    const buf = encodeInput({
      kind: INPUT_KIND_MOUSE_MOVE,
      modifiers: 0,
      x: 0.123456789,
      y: 0.987654321,
      seq: 0,
    });
    // Verify the bytes at offset 4 are LE float32.
    const view = new DataView(buf);
    const leX = view.getFloat32(4, true);
    const beX = view.getFloat32(4, false);
    // LE should match our encoded value; BE should differ (unless same bit pattern).
    expect(leX).toBeCloseTo(0.123456789, 5);
    // BE interpretation would give a different number for this value.
    expect(Math.abs(beX - 0.123456789)).toBeGreaterThan(0.01);
  });

  it('seq wraps around correctly (uint32)', () => {
    const buf = encodeInput({
      kind: INPUT_KIND_MOUSE_MOVE,
      modifiers: 0,
      x: 0,
      y: 0,
      seq: 0xffffffff,
    });
    const parsed = decodeInput(buf);
    expect(parsed!.seq).toBe(0xffffffff);
  });

  it('modifiers masked to 0xFF on encode', () => {
    const buf = encodeInput({
      kind: INPUT_KIND_MOUSE_MOVE,
      modifiers: 0x1ff, // > 0xFF
      x: 0,
      y: 0,
      seq: 0,
    });
    const parsed = decodeInput(buf);
    expect(parsed!.modifiers).toBe(0xff);
  });
});
