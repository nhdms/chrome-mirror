import { describe, it, expect } from 'vitest';
import { QualityController } from '../../../src/server/capture/quality-controller.js';
import type { CaptureConfig } from '../../../src/shared/types.js';

const defaultConfig: CaptureConfig = {
  format: 'jpeg',
  quality: 80,
  maxWidth: 1280,
  maxHeight: 720,
  everyNthFrame: 1,
};

describe('QualityController', () => {
  it('starts with original quality', () => {
    const qc = new QualityController(defaultConfig);
    expect(qc.quality).toBe(80);
  });

  it('reduces quality on high latency', () => {
    const qc = new QualityController(defaultConfig);
    // Feed 5 high-latency samples (window size)
    for (let i = 0; i < 5; i++) {
      qc.recordLatency(300);
    }
    expect(qc.quality).toBeLessThan(80);
    expect(qc.shouldRestart()).toBe(true);
  });

  it('does not go below minimum quality of 40', () => {
    const qc = new QualityController(defaultConfig);
    // Feed many high-latency samples
    for (let i = 0; i < 100; i++) {
      qc.recordLatency(500);
      qc.shouldRestart(); // consume restart flag
    }
    expect(qc.quality).toBeGreaterThanOrEqual(40);
  });

  it('restores quality on low latency', () => {
    const qc = new QualityController(defaultConfig);
    // First reduce with high latency
    for (let i = 0; i < 5; i++) qc.recordLatency(300);
    qc.shouldRestart();

    // Flush window with low latency and consume intermediate restart flags
    for (let i = 0; i < 5; i++) {
      qc.recordLatency(30);
      qc.shouldRestart();
    }
    const stabilizedQuality = qc.quality;

    // Another full window of low latency triggers restore
    for (let i = 0; i < 5; i++) {
      qc.recordLatency(30);
      qc.shouldRestart();
    }
    expect(qc.quality).toBeGreaterThan(stabilizedQuality);
  });

  it('returns adjusted config', () => {
    const qc = new QualityController(defaultConfig);
    for (let i = 0; i < 5; i++) qc.recordLatency(300);
    const adjusted = qc.getAdjustedConfig(defaultConfig);
    expect(adjusted.quality).toBeLessThan(80);
    expect(adjusted.everyNthFrame).toBeGreaterThan(1);
    // Other fields unchanged
    expect(adjusted.format).toBe('jpeg');
    expect(adjusted.maxWidth).toBe(1280);
  });

  it('shouldRestart returns false when no changes', () => {
    const qc = new QualityController(defaultConfig);
    // Feed moderate latency between thresholds (60-120ms) — no change triggers
    for (let i = 0; i < 5; i++) qc.recordLatency(90);
    expect(qc.shouldRestart()).toBe(false);
  });
});
