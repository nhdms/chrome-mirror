import { describe, it, expect } from 'vitest';
import { FrameBuffer } from '../../../src/server/relay/frame-buffer.js';
import type { Frame } from '../../../src/shared/types.js';

function makeFrame(seq: number): Frame {
  return {
    buffer: Buffer.from(`frame-${seq}`),
    metadata: {
      timestamp: Date.now(),
      width: 1920,
      height: 1080,
      offsetTop: 0,
      pageScaleFactor: 1,
      scrollOffsetX: 0,
      scrollOffsetY: 0,
      deviceWidth: 1920,
      deviceHeight: 1080,
    },
    timestamp: Date.now(),
    sequenceNumber: seq,
  };
}

describe('FrameBuffer', () => {
  it('starts empty', () => {
    const fb = new FrameBuffer();
    expect(fb.getFrame()).toBeNull();
    expect(fb.hasFrame).toBe(false);
  });

  it('stores a frame', () => {
    const fb = new FrameBuffer();
    const frame = makeFrame(1);
    fb.setFrame(frame);
    expect(fb.hasFrame).toBe(true);
    expect(fb.getFrame()).toBe(frame);
  });

  it('keeps only the latest frame (depth-1)', () => {
    const fb = new FrameBuffer();
    const f1 = makeFrame(1);
    const f2 = makeFrame(2);
    const f3 = makeFrame(3);
    fb.setFrame(f1);
    fb.setFrame(f2);
    fb.setFrame(f3);
    expect(fb.getFrame()!.sequenceNumber).toBe(3);
  });

  it('clears the buffer', () => {
    const fb = new FrameBuffer();
    fb.setFrame(makeFrame(1));
    fb.clear();
    expect(fb.hasFrame).toBe(false);
    expect(fb.getFrame()).toBeNull();
  });
});
