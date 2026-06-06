import type { FrameMetadata } from '../../shared/types.js';

export class CoordinateMapper {
  private metadata: FrameMetadata | null = null;

  updateMetadata(metadata: FrameMetadata): void {
    this.metadata = metadata;
  }

  mapToViewport(normalizedX: number, normalizedY: number): { x: number; y: number } {
    if (!this.metadata) {
      return { x: normalizedX * 1920, y: normalizedY * 1080 };
    }

    const { deviceWidth, deviceHeight, pageScaleFactor, offsetTop } = this.metadata;
    let x = normalizedX * deviceWidth;
    let y = normalizedY * deviceHeight;

    // Account for offset and scale
    y -= offsetTop;
    if (pageScaleFactor !== 1) {
      x /= pageScaleFactor;
      y /= pageScaleFactor;
    }

    // Clamp to viewport
    x = Math.max(0, Math.min(x, deviceWidth));
    y = Math.max(0, Math.min(y, deviceHeight));

    return { x: Math.round(x), y: Math.round(y) };
  }

  get hasMetadata(): boolean {
    return this.metadata !== null;
  }
}
