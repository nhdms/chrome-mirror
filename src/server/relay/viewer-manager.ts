import { WebSocket } from 'ws';
import type { Frame, FrameMetadata } from '../../shared/types.js';
import { FRAME_FLAG_HAS_META } from '../../shared/protocol.js';

export interface ViewerInfo {
  id: string;
  ws: WebSocket;
  connectedAt: number;
  lastPong: number;
  framesSent: number;
  framesSkipped: number;
  avgFrameBytes: number;
  lastSentMetadata: FrameMetadata | null;
}

const EMA_ALPHA = 0.2;
const MIN_BACKPRESSURE_THRESHOLD = 128 * 1024; // 128KB floor

function metadataEqual(a: FrameMetadata, b: FrameMetadata): boolean {
  // Exclude timing fields (captureT, sendT, seq) — they change every frame
  return (
    a.timestamp === b.timestamp &&
    a.offsetTop === b.offsetTop &&
    a.pageScaleFactor === b.pageScaleFactor &&
    a.scrollOffsetX === b.scrollOffsetX &&
    a.scrollOffsetY === b.scrollOffsetY &&
    a.deviceWidth === b.deviceWidth &&
    a.deviceHeight === b.deviceHeight
  );
}

/**
 * Pack a frame for transmission using the binary wire format defined in protocol.ts.
 * Returns a single Buffer ready to send.
 */
function packFrame(
  frame: Frame,
  lastSentMetadata: FrameMetadata | null,
): { packed: Buffer; hasMeta: boolean } {
  const sendMeta = lastSentMetadata === null || !metadataEqual(lastSentMetadata, frame.metadata);

  if (sendMeta) {
    const metaBytes = Buffer.from(JSON.stringify(frame.metadata));
    // flag byte + 4-byte meta length + meta JSON + JPEG
    const header = Buffer.allocUnsafe(5);
    header[0] = FRAME_FLAG_HAS_META;
    header.writeUInt32BE(metaBytes.length, 1);
    return { packed: Buffer.concat([header, metaBytes, frame.buffer]), hasMeta: true };
  } else {
    // flag byte (no meta) + JPEG
    const flag = Buffer.allocUnsafe(1);
    flag[0] = 0x00;
    return { packed: Buffer.concat([flag, frame.buffer]), hasMeta: false };
  }
}

export class ViewerManager {
  private viewers = new Map<string, ViewerInfo>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private viewerCounter = 0;

  addViewer(ws: WebSocket): ViewerInfo {
    const id = `viewer-${++this.viewerCounter}`;
    const viewer: ViewerInfo = {
      id,
      ws,
      connectedAt: Date.now(),
      lastPong: Date.now(),
      framesSent: 0,
      framesSkipped: 0,
      avgFrameBytes: 0,
      lastSentMetadata: null,
    };

    ws.on('pong', () => {
      viewer.lastPong = Date.now();
    });

    this.viewers.set(id, viewer);
    return viewer;
  }

  removeViewer(id: string): void {
    const viewer = this.viewers.get(id);
    if (viewer) {
      if (viewer.ws.readyState === WebSocket.OPEN) {
        viewer.ws.close();
      }
      this.viewers.delete(id);
    }
  }

  getViewers(): ViewerInfo[] {
    return Array.from(this.viewers.values());
  }

  get viewerCount(): number {
    return this.viewers.size;
  }

  /**
   * Send the initial frame to a newly connected viewer.
   * Always includes metadata (lastSentMetadata starts null).
   */
  sendInitialFrame(ws: WebSocket, frame: Frame): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    const metaBytes = Buffer.from(JSON.stringify(frame.metadata));
    const header = Buffer.allocUnsafe(5);
    header[0] = FRAME_FLAG_HAS_META;
    header.writeUInt32BE(metaBytes.length, 1);
    ws.send(Buffer.concat([header, metaBytes, frame.buffer]));
  }

  broadcastFrame(frame: Frame): void {
    // Stamp captureT from frame timestamp (ms since epoch at capture time)
    const captureT = frame.timestamp;
    const seq = frame.sequenceNumber;

    // Build no-meta pack once
    const flagByte = Buffer.allocUnsafe(1);
    flagByte[0] = 0x00;
    const packedNoMeta = Buffer.concat([flagByte, frame.buffer]);

    for (const viewer of this.viewers.values()) {
      if (viewer.ws.readyState !== WebSocket.OPEN) continue;

      // EMA-based backpressure threshold
      const threshold = Math.max(viewer.avgFrameBytes * 2, MIN_BACKPRESSURE_THRESHOLD);
      if (viewer.ws.bufferedAmount > threshold) {
        viewer.framesSkipped++;
        continue;
      }

      const sendMeta =
        viewer.lastSentMetadata === null || !metadataEqual(viewer.lastSentMetadata, frame.metadata);

      let packed: Buffer;
      if (sendMeta) {
        // Stamp sendT right before packing for this viewer
        const sendT = Date.now();
        const timedMeta = { ...frame.metadata, captureT, sendT, seq };
        const metaBytes = Buffer.from(JSON.stringify(timedMeta));
        const headerWithMeta = Buffer.allocUnsafe(5);
        headerWithMeta[0] = FRAME_FLAG_HAS_META;
        headerWithMeta.writeUInt32BE(metaBytes.length, 1);
        packed = Buffer.concat([headerWithMeta, metaBytes, frame.buffer]);
      } else {
        packed = packedNoMeta;
      }

      viewer.ws.send(packed);
      viewer.framesSent++;
      if (sendMeta) {
        viewer.lastSentMetadata = frame.metadata;
      }

      // Update EMA of frame size
      const frameSize = packed.length;
      if (viewer.avgFrameBytes === 0) {
        viewer.avgFrameBytes = frameSize;
      } else {
        viewer.avgFrameBytes = EMA_ALPHA * frameSize + (1 - EMA_ALPHA) * viewer.avgFrameBytes;
      }
    }
  }

  broadcastText(data: string): void {
    for (const viewer of this.viewers.values()) {
      if (viewer.ws.readyState === WebSocket.OPEN) {
        viewer.ws.send(data);
      }
    }
  }

  startHeartbeat(intervalMs = 30000): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      const now = Date.now();
      for (const [id, viewer] of this.viewers) {
        // Disconnect viewers that missed 2 heartbeats
        if (now - viewer.lastPong > intervalMs * 2.5) {
          this.removeViewer(id);
          continue;
        }
        if (viewer.ws.readyState === WebSocket.OPEN) {
          viewer.ws.ping();
        }
      }
    }, intervalMs);
  }

  stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  sendToViewer(viewerId: string, data: string): void {
    const viewer = this.viewers.get(viewerId);
    if (viewer && viewer.ws.readyState === WebSocket.OPEN) {
      viewer.ws.send(data);
    }
  }

  disconnectAll(): void {
    for (const [id] of this.viewers) {
      this.removeViewer(id);
    }
  }
}
