import type { Frame, FrameMetadata } from '../../shared/types.js';

let sequenceCounter = 0;

export function resetSequence(): void {
  sequenceCounter = 0;
}

export function processFrame(
  base64Data: string,
  rawMetadata: Record<string, unknown>,
  frameDims?: { frameWidth: number; frameHeight: number },
): Frame {
  const buffer = Buffer.from(base64Data, 'base64');

  const metadata: FrameMetadata = {
    timestamp: (rawMetadata.timestamp as number) ?? Date.now() / 1000,
    offsetTop: (rawMetadata.offsetTop as number) ?? 0,
    pageScaleFactor: (rawMetadata.pageScaleFactor as number) ?? 1,
    scrollOffsetX: (rawMetadata.scrollOffsetX as number) ?? 0,
    scrollOffsetY: (rawMetadata.scrollOffsetY as number) ?? 0,
    deviceWidth: (rawMetadata.deviceWidth as number) ?? 0,
    deviceHeight: (rawMetadata.deviceHeight as number) ?? 0,
    frameWidth: frameDims?.frameWidth,
    frameHeight: frameDims?.frameHeight,
  };

  return {
    buffer,
    metadata,
    timestamp: Date.now(),
    sequenceNumber: ++sequenceCounter,
  };
}
