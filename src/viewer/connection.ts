import { FRAME_FLAG_HAS_META } from '../shared/protocol.js';
import type { FrameMetadata } from '../shared/types.js';

// Task 2: TypeScript declaration for early-WS preconnect
declare global {
  interface Window {
    __earlyWs?: WebSocket | null;
    __earlyWsQueue?: MessageEvent[];
  }
}

type ConnectionState = 'connecting' | 'connected' | 'disconnected' | 'reconnecting';
type EventHandler = (...args: any[]) => void;

/** Parse the new binary frame wire format and return JPEG data + metadata.
 * Pure function — no DOM. Exported for testing. */
export function parseFrame(
  buf: ArrayBuffer,
  lastMeta: FrameMetadata | null,
): { metadata: FrameMetadata | null; frameData: ArrayBuffer } | null {
  if (buf.byteLength < 1) return null;
  const view = new DataView(buf);
  const flags = view.getUint8(0);
  const hasMeta = (flags & FRAME_FLAG_HAS_META) !== 0;

  if (hasMeta) {
    if (buf.byteLength < 5) return null;
    const metaLen = view.getUint32(1, false /* big-endian */);
    if (buf.byteLength < 5 + metaLen) return null;
    const metaBytes = new Uint8Array(buf, 5, metaLen);
    const metaStr = new TextDecoder().decode(metaBytes);
    let metadata: FrameMetadata;
    try {
      metadata = JSON.parse(metaStr) as FrameMetadata;
    } catch {
      return null;
    }
    const frameData = buf.slice(5 + metaLen);
    return { metadata, frameData };
  } else {
    // No meta: JPEG starts at byte 1, reuse cached metadata
    const frameData = buf.slice(1);
    return { metadata: lastMeta, frameData };
  }
}

export class ViewerConnection {
  private ws: WebSocket | null = null;
  private url = '';
  private state: ConnectionState = 'disconnected';
  private reconnectAttempts = 0;
  private maxReconnectDelay = 10000;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private handlers = new Map<string, EventHandler[]>();
  private lastMeta: FrameMetadata | null = null;

  // Task 4: callback for recording e2e latency
  onE2ELatency: ((ms: number) => void) | null = null;

  connect(url?: string): void {
    this.url = url || this.getDefaultUrl();
    this.doConnect();
  }

  private getDefaultUrl(): string {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}`;
  }

  private handleMessage(event: MessageEvent): void {
    if (event.data instanceof ArrayBuffer) {
      // Task 4: record recvT immediately
      const recvT = Date.now();

      const parsed = parseFrame(event.data, this.lastMeta);
      if (!parsed) return;

      const { metadata, frameData } = parsed;

      if (metadata !== null && metadata !== this.lastMeta) {
        this.lastMeta = metadata;
        this.fire('metadata', metadata);
      }

      // Task 4: compute e2e latency from sendT in metadata
      if (this.lastMeta?.sendT && this.onE2ELatency) {
        const e2e = recvT - this.lastMeta.sendT;
        if (e2e >= 0 && e2e < 60000) {
          // sanity: ignore bogus values
          this.onE2ELatency(e2e);
        }
      }

      this.fire('frame', frameData, this.lastMeta);
    } else if (typeof event.data === 'string') {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'status') this.fire('status', msg);
        else if (msg.type === 'control:response') this.fire('control:response', msg);
        else if (msg.type === 'control:event') this.fire('control:event', msg);
        else if (msg.type === 'pong') this.fire('pong', msg);
      } catch {
        /* ignore */
      }
    }
  }

  private doConnect(): void {
    this.setState('connecting');

    // Task 2: adopt early-WS preconnect if available
    const earlyWs = window.__earlyWs;
    if (
      earlyWs &&
      (earlyWs.readyState === WebSocket.OPEN || earlyWs.readyState === WebSocket.CONNECTING)
    ) {
      this.ws = earlyWs;
      window.__earlyWs = null;

      // Re-attach handlers
      this.ws.onmessage = (ev) => this.handleMessage(ev);
      this.ws.onclose = () => {
        this.ws = null;
        if (this.state !== 'disconnected') {
          this.scheduleReconnect();
        }
      };
      this.ws.onerror = () => {
        /* onclose fires after */
      };

      if (this.ws.readyState === WebSocket.OPEN) {
        this.reconnectAttempts = 0;
        this.setState('connected');
        // Replay queued messages
        const queue = window.__earlyWsQueue ?? [];
        window.__earlyWsQueue = [];
        for (const ev of queue) {
          this.handleMessage(ev);
        }
      } else {
        // Still connecting — set onopen
        this.ws.onopen = () => {
          this.reconnectAttempts = 0;
          this.setState('connected');
          // Replay queued messages
          const queue = window.__earlyWsQueue ?? [];
          window.__earlyWsQueue = [];
          for (const ev of queue) {
            this.handleMessage(ev);
          }
        };
      }
      return;
    }

    try {
      this.ws = new WebSocket(this.url);
      this.ws.binaryType = 'arraybuffer';
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.ws.onopen = () => {
      this.reconnectAttempts = 0;
      this.setState('connected');
    };

    this.ws.onmessage = (event) => this.handleMessage(event);

    this.ws.onclose = () => {
      this.ws = null;
      if (this.state !== 'disconnected') {
        this.scheduleReconnect();
      }
    };

    this.ws.onerror = () => {
      // onclose will fire after this
    };
  }

  private scheduleReconnect(): void {
    this.setState('reconnecting');
    this.reconnectAttempts++;
    const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts - 1), this.maxReconnectDelay);
    this.reconnectTimer = setTimeout(() => this.doConnect(), delay);
  }

  private setState(state: ConnectionState): void {
    this.state = state;
    this.fire('stateChange', state);
  }

  getState(): ConnectionState {
    return this.state;
  }

  send(message: object): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
    }
  }

  sendBinary(buf: ArrayBuffer): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(buf);
    }
  }

  disconnect(): void {
    this.state = 'disconnected';
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  on(event: string, handler: EventHandler): void {
    const list = this.handlers.get(event) || [];
    list.push(handler);
    this.handlers.set(event, list);
  }

  private fire(event: string, ...args: any[]): void {
    const list = this.handlers.get(event);
    if (list) {
      for (const handler of list) handler(...args);
    }
  }
}
