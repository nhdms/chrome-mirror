import { describe, it, expect } from 'vitest';
import { InputHumanizer } from '../../../src/server/input/input-humanizer.js';

describe('InputHumanizer', () => {
  it('passes through when disabled', () => {
    const h = new InputHumanizer({ enabled: false });
    const { x, y } = h.addJitter(100, 200);
    expect(x).toBe(100);
    expect(y).toBe(200);
  });

  it('adds jitter when enabled', () => {
    const h = new InputHumanizer({ enabled: true, jitterPx: 5 });
    // Run many times — at least some should differ
    let diffCount = 0;
    for (let i = 0; i < 50; i++) {
      const { x, y } = h.addJitter(100, 200);
      if (x !== 100 || y !== 200) diffCount++;
    }
    expect(diffCount).toBeGreaterThan(0);
  });

  it('jitter stays within reasonable bounds', () => {
    const h = new InputHumanizer({ enabled: true, jitterPx: 2 });
    for (let i = 0; i < 100; i++) {
      const { x, y } = h.addJitter(100, 200);
      expect(Math.abs(x - 100)).toBeLessThan(20); // 10 sigma
      expect(Math.abs(y - 200)).toBeLessThan(20);
    }
  });

  it('humanizeDelay returns reasonable values', () => {
    const h = new InputHumanizer({ enabled: true, delayVarianceRatio: 0.2 });
    for (let i = 0; i < 100; i++) {
      const d = h.humanizeDelay(100);
      expect(d).toBeGreaterThanOrEqual(50);
      expect(d).toBeLessThanOrEqual(200);
    }
  });

  it('humanizeDelay passes through when disabled', () => {
    const h = new InputHumanizer({ enabled: false });
    expect(h.humanizeDelay(100)).toBe(100);
  });

  it('generates mouse path with multiple points', () => {
    const h = new InputHumanizer({ enabled: true });
    const path = h.generateMousePath({ x: 0, y: 0 }, { x: 100, y: 100 }, 5);
    expect(path.length).toBe(5);
    // Last point should be near target
    const last = path[path.length - 1];
    expect(Math.abs(last.x - 100)).toBeLessThan(20);
    expect(Math.abs(last.y - 100)).toBeLessThan(20);
  });

  it('returns single point when disabled', () => {
    const h = new InputHumanizer({ enabled: false });
    const path = h.generateMousePath({ x: 0, y: 0 }, { x: 100, y: 100 });
    expect(path.length).toBe(1);
    expect(path[0]).toEqual({ x: 100, y: 100 });
  });
});
