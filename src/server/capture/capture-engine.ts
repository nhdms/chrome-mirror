import { EventEmitter } from 'events';
import type { StealthClient } from '../cdp/stealth-client.js';
import type { CaptureConfig, CaptureStats, Frame } from '../../shared/types.js';
import { DEFAULT_CAPTURE_CONFIG } from '../../shared/constants.js';
import { ScreencastProvider } from './screencast-provider.js';
import { ScreenshotProvider } from './screenshot-provider.js';
import { QualityController } from './quality-controller.js';
import { resetSequence } from './frame-processor.js';

export class CaptureEngine extends EventEmitter {
  private client: StealthClient;
  private config: CaptureConfig;
  private provider: ScreencastProvider | ScreenshotProvider | null = null;
  private qualityController: QualityController;
  private providerType: 'screencast' | 'screenshot' = 'screencast';
  private active = false;

  constructor(client: StealthClient, config?: Partial<CaptureConfig>) {
    super();
    this.client = client;
    this.config = { ...DEFAULT_CAPTURE_CONFIG, ...config };
    this.qualityController = new QualityController(this.config);

    // Task 10: restart on stealth reconnect
    client.on('reconnected', () => {
      if (this.active) {
        this.restart().catch(() => {});
      }
    });
  }

  async start(): Promise<void> {
    if (this.active) return;
    resetSequence();

    // Try screencast first
    try {
      const screencast = new ScreencastProvider(this.client);
      screencast.on('frame', (frame: Frame) => this.onFrame(frame));
      await screencast.start(this.config);
      this.provider = screencast;
      this.providerType = 'screencast';
      this.active = true;
      return;
    } catch (err) {
      // Screencast failed, try screenshot fallback. Log so silent fallback
      // doesn't hide bugs in screencast restart (e.g. after tab switch).
      // eslint-disable-next-line no-console
      console.error('[CaptureEngine] screencast failed, falling back to screenshot:', (err as Error).message);
    }

    // Fallback to screenshot polling
    const screenshot = new ScreenshotProvider(this.client);
    screenshot.on('frame', (frame: Frame) => this.onFrame(frame));
    await screenshot.start(this.config);
    this.provider = screenshot;
    this.providerType = 'screenshot';
    this.active = true;
  }

  async stop(): Promise<void> {
    if (!this.active) return;
    this.active = false;
    if (this.provider) {
      await this.provider.stop();
      this.provider = null;
    }
  }

  async restart(): Promise<void> {
    // Stop current provider if still running
    if (this.provider) {
      this.provider.removeAllListeners();
      await this.provider.stop();
      this.provider = null;
    }
    this.active = false;
    // Start fresh — creates new provider with fresh event subscriptions on current client
    await this.start();
  }

  /** Update capture dimensions and restart screencast with new size. */
  async updateConfig(
    overrides: Partial<Pick<CaptureConfig, 'maxWidth' | 'maxHeight'>>,
  ): Promise<void> {
    this.config = { ...this.config, ...overrides };
    this.qualityController = new QualityController(this.config);
    if (this.active) {
      await this.restart();
    }
  }

  private onFrame(frame: Frame): void {
    this.emit('frame', frame);
  }

  recordLatency(latencyMs: number): void {
    this.qualityController.recordLatency(latencyMs);

    if (
      this.qualityController.shouldRestart() &&
      this.providerType === 'screencast' &&
      this.provider
    ) {
      this.restartWithNewQuality();
    }
  }

  private async restartWithNewQuality(): Promise<void> {
    if (!this.provider || !this.active) return;

    const adjustedConfig = this.qualityController.getAdjustedConfig(this.config);

    await this.provider.stop();

    if (this.providerType === 'screencast') {
      const screencast = new ScreencastProvider(this.client);
      screencast.on('frame', (frame: Frame) => this.onFrame(frame));
      await screencast.start(adjustedConfig);
      this.provider = screencast;
    }
  }

  getStats(): CaptureStats {
    return {
      fps: this.provider?.fps ?? 0,
      avgFrameSize: this.provider?.avgFrameSize ?? 0,
      currentQuality: this.qualityController.quality,
      provider: this.providerType,
      frameCount: this.provider?.totalFrames ?? 0,
    };
  }

  get isActive(): boolean {
    return this.active;
  }
}
