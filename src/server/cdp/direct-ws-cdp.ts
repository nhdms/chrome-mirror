import WebSocket from 'ws';
import { EventEmitter } from 'events';

/**
 * Minimal direct CDP-over-WebSocket client. Implements just enough of
 * `chrome-remote-interface`'s Client surface for StealthClient/TabWatcher:
 * `send(method, params)`, `on(eventOrDomain.method, handler)`, `close()`.
 *
 * Used for endpoints that don't behave the same as raw Chrome under CRI's
 * handshake — notably browserless, which serves CDP over a plain WS at the
 * root path and rejects CRI's specific upgrade for unclear reasons.
 */
export class DirectWsCdp extends EventEmitter {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private _closed = false;

  private constructor(ws: WebSocket) {
    super();
    this.ws = ws;

    ws.on('message', (data) => {
      let msg: { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: unknown };
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (typeof msg.id === 'number') {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message));
          else p.resolve(msg.result);
        }
      } else if (msg.method) {
        this.emit(msg.method, msg.params);
      }
    });

    const onClose = () => {
      if (this._closed) return;
      this._closed = true;
      for (const p of this.pending.values()) p.reject(new Error('CDP connection closed'));
      this.pending.clear();
      this.emit('disconnect');
    };
    ws.on('close', onClose);
    ws.on('error', (err) => this.emit('error', err));
  }

  static async connect(wsUrl: string): Promise<DirectWsCdp> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl, [], {
        maxPayload: 256 * 1024 * 1024,
        perMessageDeflate: false,
      });
      let settled = false;
      ws.once('open', () => {
        settled = true;
        resolve(new DirectWsCdp(ws));
      });
      ws.once('error', (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      });
      ws.once('unexpected-response', (_req, res) => {
        if (settled) return;
        settled = true;
        reject(new Error(`Server responded ${res.statusCode}`));
      });
    });
  }

  send(method: string, params?: Record<string, unknown>): Promise<unknown> {
    if (this._closed) return Promise.reject(new Error('Not connected'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params ?? {} }));
    });
  }

  async close(): Promise<void> {
    if (this._closed) return;
    this._closed = true;
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}
