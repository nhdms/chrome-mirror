import { EventEmitter } from 'events';
import type { StealthClient } from '../cdp/stealth-client.js';
import type { CaptureConfig, Frame } from '../../shared/types.js';
import { processFrame } from './frame-processor.js';

export class ScreenshotProvider extends EventEmitter {
  private client: StealthClient;
  private active = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private frameCount = 0;
  private startTime = 0;
  private totalFrameSize = 0;
  private intervalMs: number;

  private layoutMetricsCache: {
    pageScaleFactor: number;
    scrollOffsetX: number;
    scrollOffsetY: number;
    fetchedAt: number;
  } | null = null;
  private readonly layoutCacheMaxAgeMs = 200;

  constructor(client: StealthClient, intervalMs = 100) {
    super();
    this.client = client;
    this.intervalMs = intervalMs;
  }

  private async fetchLayoutMetrics(): Promise<{
    pageScaleFactor: number;
    scrollOffsetX: number;
    scrollOffsetY: number;
  }> {
    const now = Date.now();
    if (
      this.layoutMetricsCache &&
      now - this.layoutMetricsCache.fetchedAt < this.layoutCacheMaxAgeMs
    ) {
      return this.layoutMetricsCache;
    }

    try {
      const result = (await this.client.send('Page.getLayoutMetrics')) as {
        cssVisualViewport?: { pageX?: number; pageY?: number; scale?: number };
        layoutViewport?: { pageX?: number; pageY?: number };
      };
      const vp = result.cssVisualViewport ?? {};
      const lv = result.layoutViewport ?? {};
      const metrics = {
        pageScaleFactor: vp.scale ?? 1,
        scrollOffsetX: vp.pageX ?? lv.pageX ?? 0,
        scrollOffsetY: vp.pageY ?? lv.pageY ?? 0,
        fetchedAt: now,
      };
      this.layoutMetricsCache = metrics;
      return metrics;
    } catch {
      return {
        pageScaleFactor: this.layoutMetricsCache?.pageScaleFactor ?? 1,
        scrollOffsetX: this.layoutMetricsCache?.scrollOffsetX ?? 0,
        scrollOffsetY: this.layoutMetricsCache?.scrollOffsetY ?? 0,
      };
    }
  }

  async start(config: CaptureConfig): Promise<void> {
    this.frameCount = 0;
    this.totalFrameSize = 0;
    this.startTime = Date.now();
    this.active = true;

    const capture = async () => {
      if (!this.active) return;

      try {
        const [screenshotResult, layoutMetrics] = await Promise.all([
          this.client.send('Page.captureScreenshot', {
            format: config.format === 'png' ? 'png' : 'jpeg',
            quality: config.format === 'png' ? undefined : config.quality,
            clip: undefined,
            fromSurface: true,
          }) as Promise<{ data: string }>,
          this.fetchLayoutMetrics(),
        ]);

        if (!this.active) return;

        const frame = processFrame(screenshotResult.data, {
          deviceWidth: config.maxWidth,
          deviceHeight: config.maxHeight,
          pageScaleFactor: layoutMetrics.pageScaleFactor,
          scrollOffsetX: layoutMetrics.scrollOffsetX,
          scrollOffsetY: layoutMetrics.scrollOffsetY,
          offsetTop: 0,
          timestamp: Date.now() / 1000,
        });

        this.frameCount++;
        this.totalFrameSize += frame.buffer.length;
        this.emit('frame', frame);
      } catch {
        // Ignore capture errors, retry on next interval
      }

      if (this.active) {
        this.timer = setTimeout(capture, this.intervalMs);
      }
    };

    capture();
  }

  async stop(): Promise<void> {
    this.active = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  get isActive(): boolean {
    return this.active;
  }

  get fps(): number {
    const elapsed = (Date.now() - this.startTime) / 1000;
    return elapsed > 0 ? this.frameCount / elapsed : 0;
  }

  get avgFrameSize(): number {
    return this.frameCount > 0 ? this.totalFrameSize / this.frameCount : 0;
  }

  get totalFrames(): number {
    return this.frameCount;
  }
}
