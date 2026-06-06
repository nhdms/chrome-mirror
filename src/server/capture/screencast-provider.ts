import { EventEmitter } from 'events';
import type { StealthClient } from '../cdp/stealth-client.js';
import type { CaptureConfig, Frame } from '../../shared/types.js';
import { processFrame } from './frame-processor.js';

export class ScreencastProvider extends EventEmitter {
  private client: StealthClient;
  private active = false;
  private frameCount = 0;
  private startTime = 0;
  private totalFrameSize = 0;

  constructor(client: StealthClient) {
    super();
    this.client = client;
  }

  async start(config: CaptureConfig): Promise<void> {
    this.frameCount = 0;
    this.totalFrameSize = 0;
    this.startTime = Date.now();

    // Subscribe to screencast frames
    this.client.on('Page.screencastFrame', (params: unknown) => {
      const p = params as { sessionId: number; data: string; metadata: Record<string, unknown> };
      // Immediately ack to get next frame ASAP
      this.client.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {});

      // Process frame
      const frame = processFrame(p.data, p.metadata);
      this.frameCount++;
      this.totalFrameSize += frame.buffer.length;

      this.emit('frame', frame);
    });

    // Start screencast
    await this.client.send('Page.startScreencast', {
      format: config.format,
      quality: config.quality,
      maxWidth: config.maxWidth,
      maxHeight: config.maxHeight,
      everyNthFrame: config.everyNthFrame,
    });

    this.active = true;
  }

  async stop(): Promise<void> {
    if (!this.active) return;
    try {
      await this.client.send('Page.stopScreencast');
    } catch {
      // Ignore errors on stop
    }
    this.active = false;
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
