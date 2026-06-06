import type { CaptureConfig } from '../../shared/types.js';

export class QualityController {
  private latencies: number[] = [];
  private readonly windowSize = 5;
  private readonly highLatencyThreshold = 120;
  private readonly lowLatencyThreshold = 60;
  private currentQuality: number;
  private currentEveryNthFrame: number;
  private readonly originalQuality: number;
  private readonly originalEveryNthFrame: number;
  private needsRestart = false;

  constructor(config: CaptureConfig) {
    this.currentQuality = config.quality;
    this.currentEveryNthFrame = config.everyNthFrame;
    this.originalQuality = config.quality;
    this.originalEveryNthFrame = config.everyNthFrame;
  }

  recordLatency(latencyMs: number): void {
    this.latencies.push(latencyMs);
    if (this.latencies.length > this.windowSize) {
      this.latencies.shift();
    }

    if (this.latencies.length >= this.windowSize) {
      this.adjust();
    }
  }

  private adjust(): void {
    const avg = this.latencies.reduce((a, b) => a + b, 0) / this.latencies.length;

    if (avg > this.highLatencyThreshold) {
      // Reduce quality
      const newQuality = Math.max(40, this.currentQuality - 10);
      const newNth = Math.min(4, this.currentEveryNthFrame + 1);
      if (newQuality !== this.currentQuality || newNth !== this.currentEveryNthFrame) {
        this.currentQuality = newQuality;
        this.currentEveryNthFrame = newNth;
        this.needsRestart = true;
      }
    } else if (avg < this.lowLatencyThreshold) {
      // Restore quality gradually
      const newQuality = Math.min(this.originalQuality, this.currentQuality + 5);
      const newNth = Math.max(this.originalEveryNthFrame, this.currentEveryNthFrame - 1);
      if (newQuality !== this.currentQuality || newNth !== this.currentEveryNthFrame) {
        this.currentQuality = newQuality;
        this.currentEveryNthFrame = newNth;
        this.needsRestart = true;
      }
    }
  }

  shouldRestart(): boolean {
    if (this.needsRestart) {
      this.needsRestart = false;
      return true;
    }
    return false;
  }

  getAdjustedConfig(base: CaptureConfig): CaptureConfig {
    return {
      ...base,
      quality: this.currentQuality,
      everyNthFrame: this.currentEveryNthFrame,
    };
  }

  get quality(): number {
    return this.currentQuality;
  }
}
