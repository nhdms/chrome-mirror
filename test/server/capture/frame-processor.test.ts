import { describe, it, expect, beforeEach } from 'vitest';
import { processFrame, resetSequence } from '../../../src/server/capture/frame-processor.js';

describe('FrameProcessor', () => {
  beforeEach(() => {
    resetSequence();
  });

  it('decodes base64 to Buffer', () => {
    const data = Buffer.from('hello world').toString('base64');
    const frame = processFrame(data, {});
    expect(frame.buffer).toBeInstanceOf(Buffer);
    expect(frame.buffer.toString()).toBe('hello world');
  });

  it('extracts metadata fields', () => {
    const metadata = {
      deviceWidth: 1920,
      deviceHeight: 1080,
      pageScaleFactor: 1.5,
      scrollOffsetX: 100,
      scrollOffsetY: 200,
      offsetTop: 50,
      timestamp: 1234567890,
    };
    const frame = processFrame(Buffer.from('x').toString('base64'), metadata);
    expect(frame.metadata.deviceWidth).toBe(1920);
    expect(frame.metadata.deviceHeight).toBe(1080);
    expect(frame.metadata.pageScaleFactor).toBe(1.5);
    expect(frame.metadata.scrollOffsetX).toBe(100);
    expect(frame.metadata.scrollOffsetY).toBe(200);
    expect(frame.metadata.offsetTop).toBe(50);
  });

  it('accepts optional frameDims', () => {
    const frame = processFrame(Buffer.from('x').toString('base64'), {}, { frameWidth: 640, frameHeight: 480 });
    expect(frame.metadata.frameWidth).toBe(640);
    expect(frame.metadata.frameHeight).toBe(480);
  });

  it('leaves frameWidth/frameHeight undefined when not provided', () => {
    const frame = processFrame(Buffer.from('x').toString('base64'), {});
    expect(frame.metadata.frameWidth).toBeUndefined();
    expect(frame.metadata.frameHeight).toBeUndefined();
  });

  it('defaults missing metadata to zero', () => {
    const frame = processFrame(Buffer.from('x').toString('base64'), {});
    expect(frame.metadata.deviceWidth).toBe(0);
    expect(frame.metadata.scrollOffsetX).toBe(0);
    expect(frame.metadata.pageScaleFactor).toBe(1);
  });

  it('assigns incrementing sequence numbers', () => {
    const f1 = processFrame(Buffer.from('a').toString('base64'), {});
    const f2 = processFrame(Buffer.from('b').toString('base64'), {});
    const f3 = processFrame(Buffer.from('c').toString('base64'), {});
    expect(f1.sequenceNumber).toBe(1);
    expect(f2.sequenceNumber).toBe(2);
    expect(f3.sequenceNumber).toBe(3);
  });

  it('resets sequence counter', () => {
    processFrame(Buffer.from('a').toString('base64'), {});
    resetSequence();
    const frame = processFrame(Buffer.from('b').toString('base64'), {});
    expect(frame.sequenceNumber).toBe(1);
  });

  it('sets timestamp to current time', () => {
    const before = Date.now();
    const frame = processFrame(Buffer.from('x').toString('base64'), {});
    const after = Date.now();
    expect(frame.timestamp).toBeGreaterThanOrEqual(before);
    expect(frame.timestamp).toBeLessThanOrEqual(after);
  });
});
