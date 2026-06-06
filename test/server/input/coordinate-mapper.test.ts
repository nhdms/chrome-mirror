import { describe, it, expect } from 'vitest';
import { CoordinateMapper } from '../../../src/server/input/coordinate-mapper.js';
import type { FrameMetadata } from '../../../src/shared/types.js';

const defaultMetadata: FrameMetadata = {
  timestamp: 0,
  width: 1920,
  height: 1080,
  offsetTop: 0,
  pageScaleFactor: 1,
  scrollOffsetX: 0,
  scrollOffsetY: 0,
  deviceWidth: 1920,
  deviceHeight: 1080,
};

describe('CoordinateMapper', () => {
  it('maps normalized coords to viewport', () => {
    const mapper = new CoordinateMapper();
    mapper.updateMetadata(defaultMetadata);
    const { x, y } = mapper.mapToViewport(0.5, 0.5);
    expect(x).toBe(960);
    expect(y).toBe(540);
  });

  it('maps origin', () => {
    const mapper = new CoordinateMapper();
    mapper.updateMetadata(defaultMetadata);
    const { x, y } = mapper.mapToViewport(0, 0);
    expect(x).toBe(0);
    expect(y).toBe(0);
  });

  it('maps bottom-right corner', () => {
    const mapper = new CoordinateMapper();
    mapper.updateMetadata(defaultMetadata);
    const { x, y } = mapper.mapToViewport(1, 1);
    expect(x).toBe(1920);
    expect(y).toBe(1080);
  });

  it('accounts for pageScaleFactor', () => {
    const mapper = new CoordinateMapper();
    mapper.updateMetadata({ ...defaultMetadata, pageScaleFactor: 2 });
    const { x, y } = mapper.mapToViewport(0.5, 0.5);
    expect(x).toBe(480);
    expect(y).toBe(270);
  });

  it('accounts for offsetTop', () => {
    const mapper = new CoordinateMapper();
    mapper.updateMetadata({ ...defaultMetadata, offsetTop: 100 });
    const { x, y } = mapper.mapToViewport(0.5, 0.5);
    expect(x).toBe(960);
    expect(y).toBe(440); // 540 - 100
  });

  it('clamps to viewport bounds', () => {
    const mapper = new CoordinateMapper();
    mapper.updateMetadata(defaultMetadata);
    const { x, y } = mapper.mapToViewport(-0.5, -0.5);
    expect(x).toBe(0);
    expect(y).toBe(0);
  });

  it('uses defaults when no metadata', () => {
    const mapper = new CoordinateMapper();
    expect(mapper.hasMetadata).toBe(false);
    const { x, y } = mapper.mapToViewport(0.5, 0.5);
    expect(x).toBe(960);
    expect(y).toBe(540);
  });
});
