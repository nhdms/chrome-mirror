import type { Frame } from '../../shared/types.js';

export class FrameBuffer {
  private frame: Frame | null = null;

  setFrame(frame: Frame): void {
    this.frame = frame;
  }

  getFrame(): Frame | null {
    return this.frame;
  }

  clear(): void {
    this.frame = null;
  }

  get hasFrame(): boolean {
    return this.frame !== null;
  }
}
