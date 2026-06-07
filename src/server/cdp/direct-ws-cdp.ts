import WebSocket from 'ws';
import { EventEmitter } from 'events';

/**
 * Minimal direct CDP-over-WebSocket client. Implements just enough of
 * `chrome-remote-interface`'s Client surface for StealthClient/TabWatcher:
 * `send(method, params, sessionId?)`, `on/off(eventOrDomain.method, handler)`,
 * `close()`.
 *
 * When `sessionId` is provided, the JSON-RPC envelope carries `sessionId` so
 * flatten-mode CDP sessions can multiplex multiple consumers over one WS.
 * Incoming events are re-emitted as `(params, sessionId)` so subscribers can
 * filter by session.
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
      let msg: {
        id?: number;
        result?: unknown;
        error?: { message: string };
        method?: string;
        params?: unknown;
        sessionId?: string;
      };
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
        // Backward compatible: 1-arg handlers receive params only;
        // sessionId-aware handlers can read the second arg.
        this.emit(msg.method, msg.params, msg.sessionId);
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
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          reject(new Error(`Server responded ${res.statusCode}${body ? `: ${body.trim()}` : ''}`));
        });
      });
    });
  }

  send(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<unknown> {
    if (this._closed) return Promise.reject(new Error('Not connected'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const msg: Record<string, unknown> = { id, method, params: params ?? {} };
      if (sessionId) msg.sessionId = sessionId;
      this.ws.send(JSON.stringify(msg));
    });
  }

  /** Remove a listener for a CDP event. Mirrors EventEmitter's off(). */
  off(event: string, handler: (...args: unknown[]) => void): this {
    super.off(event, handler);
    return this;
  }

  get closed(): boolean {
    return this._closed;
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

/**
 * A flatten-mode CDP session over a shared `DirectWsCdp`. Every command is
 * tagged with `sessionId`; every event is filtered so only events for *this*
 * session reach the subscriber.
 *
 * Multiple `CdpSession`s can ride the same underlying WS — this is how we
 * keep the per-page WS slot free for DevTools while still capturing frames.
 */
export class CdpSession {
  /** event name → handler → wrapper that filters by sessionId */
  private wrappers = new Map<string, Map<(...a: unknown[]) => void, (params: unknown, sid?: string) => void>>();
  private _detached = false;

  constructor(
    public readonly conn: DirectWsCdp,
    public readonly sessionId: string,
  ) {}

  send(method: string, params?: Record<string, unknown>): Promise<unknown> {
    if (this._detached) return Promise.reject(new Error('Session detached'));
    return this.conn.send(method, params, this.sessionId);
  }

  on(event: string, handler: (...args: unknown[]) => void): this {
    const wrap = (params: unknown, sid?: string) => {
      if (sid === this.sessionId) handler(params);
    };
    if (!this.wrappers.has(event)) this.wrappers.set(event, new Map());
    this.wrappers.get(event)!.set(handler, wrap);
    this.conn.on(event, wrap as (...a: unknown[]) => void);
    return this;
  }

  off(event: string, handler: (...args: unknown[]) => void): this {
    const inner = this.wrappers.get(event);
    if (inner) {
      const wrap = inner.get(handler);
      if (wrap) {
        this.conn.off(event, wrap as (...a: unknown[]) => void);
        inner.delete(handler);
      }
    }
    return this;
  }

  async close(): Promise<void> {
    if (this._detached) return;
    this._detached = true;
    // Unwrap all listeners we added to the shared connection
    for (const [event, inner] of this.wrappers) {
      for (const wrap of inner.values()) {
        this.conn.off(event, wrap as (...a: unknown[]) => void);
      }
    }
    this.wrappers.clear();
    if (!this.conn.closed) {
      try {
        await this.conn.send('Target.detachFromTarget', { sessionId: this.sessionId });
      } catch {
        /* ignore — connection may already be dying */
      }
    }
  }
}
