import type { ConnectOptions } from '../../shared/types.js';
import { DEFAULT_CDP_HOST, DEFAULT_CDP_PORT, SAFE_CDP_DOMAINS } from '../../shared/constants.js';
import { getDomain, isDomainBlocked } from './domain-filter.js';
import { appendTokenToWsUrl } from '../cli/parse-cdp-host.js';
import { DirectWsCdp, CdpSession } from './direct-ws-cdp.js';
import { EventEmitter } from 'events';

/** Minimal interface satisfied by CdpSession (and any CDP-like wrapper). */
interface CdpLike {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void> | void;
  on(event: string, handler: (...args: any[]) => void): unknown;
}

/**
 * Stealth wrapper around a flatten-mode CDP **session**.
 *
 * Architecture: connects to the browser-level WS, attaches to a single page
 * target via `Target.attachToTarget {flatten:true}`, and routes all subsequent
 * page commands/events through `sessionId`. This keeps the per-page WS slot
 * free so DevTools can attach to the same page concurrently with mirroring.
 *
 * The browser-level connection may be **owned** (built by this client) or
 * **shared** (injected by the session orchestrator). When shared, reconnect
 * is handled by the owner and this client just re-attaches its session.
 */
export class StealthClient extends EventEmitter {
  private browserConn: DirectWsCdp | null = null;
  private ownsBrowserConn = false;
  private session: CdpSession | null = null;
  private currentTargetId: string | null = null;
  private client: CdpLike | null = null;
  private options: ConnectOptions;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 10;
  private reconnectBackoffMs = 1000;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private _connected = false;
  private _reconnecting = false;

  constructor(options?: Partial<ConnectOptions>) {
    super();
    this.options = {
      host: options?.host ?? DEFAULT_CDP_HOST,
      port: options?.port ?? DEFAULT_CDP_PORT,
      secure: options?.secure ?? false,
      wsUrl: options?.wsUrl,
      token: options?.token,
    };
  }

  get connected(): boolean {
    return this._connected;
  }

  get rawClient(): CdpLike | null {
    return this.client;
  }

  get activeTargetId(): string | null {
    return this.currentTargetId;
  }

  get browserConnection(): DirectWsCdp | null {
    return this.browserConn;
  }

  /**
   * Inject a browser-level WS connection owned by someone else (typically
   * the Session orchestrator, who shares it with TabWatcher). Must be called
   * before `connect()`. When set, this client will NOT close the connection
   * on `disconnect()` and will NOT run its own reconnect loop — the owner is
   * responsible for both.
   */
  useSharedBrowserConnection(conn: DirectWsCdp): void {
    this.browserConn = conn;
    this.ownsBrowserConn = false;
  }

  /** Resolve the browser-level WS URL to dial when owning the connection. */
  private async resolveBrowserWsUrl(): Promise<string> {
    const { wsUrl, token, host, port } = this.options;
    if (wsUrl) {
      return token ? appendTokenToWsUrl(wsUrl, token) : wsUrl;
    }
    const res = await fetch(`http://${host}:${port}/json/version`);
    if (!res.ok) throw new Error(`/json/version returned ${res.status}`);
    const info = (await res.json()) as { webSocketDebuggerUrl?: string };
    if (!info.webSocketDebuggerUrl) throw new Error('No webSocketDebuggerUrl in /json/version');
    return info.webSocketDebuggerUrl;
  }

  /** Pick a page target to attach to (prefers an active page tab). */
  private async pickPageTarget(): Promise<string> {
    if (!this.browserConn) throw new Error('Browser connection not ready');
    const res = (await this.browserConn.send('Target.getTargets')) as {
      targetInfos: Array<{ targetId: string; type: string; url: string }>;
    };
    const page = res.targetInfos.find(
      (t) =>
        t.type === 'page' &&
        !t.url.startsWith('chrome-extension://') &&
        !t.url.startsWith('devtools://'),
    );
    if (!page) throw new Error('No inspectable page targets');
    return page.targetId;
  }

  /** Open a flatten session against `targetId` and wire it as the active client. */
  private async attachSession(targetId: string): Promise<void> {
    if (!this.browserConn) throw new Error('Browser connection not ready');
    const res = (await this.browserConn.send('Target.attachToTarget', {
      targetId,
      flatten: true,
    })) as { sessionId: string };
    this.currentTargetId = targetId;
    this.session = new CdpSession(this.browserConn, res.sessionId);
    this.client = this.session;
  }

  async connect(): Promise<void> {
    try {
      // 1. Establish browser-level WS if we don't have one
      if (!this.browserConn) {
        const wsUrl = await this.resolveBrowserWsUrl();
        this.browserConn = await DirectWsCdp.connect(wsUrl);
        this.ownsBrowserConn = true;
        // Only own-connection paths handle reconnect at this layer
        this.browserConn.on('disconnect', () => {
          this._connected = false;
          this.stopHeartbeat();
          this.emit('disconnected', 'Browser WS closed');
          this.attemptReconnect();
        });
      }

      // 2. Attach to a page target
      const targetId = await this.pickPageTarget();
      await this.attachSession(targetId);

      this._connected = true;
      this.reconnectAttempts = 0;
      this.emit('connected');
    } catch (err) {
      this._connected = false;
      const where = this.options.wsUrl ?? `${this.options.host}:${this.options.port}`;
      throw new Error(`Failed to connect to CDP at ${where}: ${(err as Error).message}`);
    }
  }

  async switchTarget(targetId: string): Promise<void> {
    if (!this.browserConn) throw new Error('Not connected');
    if (this.session) {
      try {
        await this.session.close();
      } catch {
        /* ignore */
      }
      this.session = null;
      this.client = null;
    }
    try {
      await this.attachSession(targetId);
      this._connected = true;
      await this.enableSafeDomains();
      this.emit('connected');
    } catch (err) {
      this._connected = false;
      throw new Error(`Failed to switch to target ${targetId}: ${(err as Error).message}`);
    }
  }

  async enableSafeDomains(): Promise<void> {
    if (!this.client) throw new Error('Not connected');
    await this.client.send('Page.enable');
    await this.client.send('Runtime.enable');
  }

  async send(method: string, params?: Record<string, unknown>): Promise<unknown> {
    if (!this.client) throw new Error('Not connected');

    if (isDomainBlocked(method)) {
      throw new Error(
        `Blocked: "${method}" — domain "${getDomain(method)}" is forbidden. ` +
          `Only these domains are allowed: ${SAFE_CDP_DOMAINS.join(', ')}`,
      );
    }

    return this.client.send(method, params);
  }

  on(event: string, handler: (...args: unknown[]) => void): this {
    if (event.includes('.')) {
      if (isDomainBlocked(event)) {
        throw new Error(`Cannot subscribe to event "${event}" — domain is blocked`);
      }
      if (this.client) {
        this.client.on(event, handler);
      }
      return this;
    }
    return super.on(event, handler);
  }

  startHeartbeat(intervalMs = 30000): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(async () => {
      try {
        if (this.browserConn && !this.browserConn.closed && this._connected) {
          // Browser.getVersion is browser-level — send without sessionId
          await this.browserConn.send('Browser.getVersion');
        }
      } catch {
        this._connected = false;
        this.stopHeartbeat();
        this.emit('disconnected', 'Heartbeat failed');
        this.attemptReconnect();
      }
    }, intervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private async attemptReconnect(): Promise<void> {
    // Shared-connection mode: the owner orchestrates reconnect
    if (!this.ownsBrowserConn) return;

    if (this._reconnecting) return;
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.emit('error', new Error('Max reconnect attempts reached'));
      return;
    }

    this._reconnecting = true;
    this.reconnectAttempts++;
    const delay = Math.min(
      this.reconnectBackoffMs * Math.pow(2, this.reconnectAttempts - 1),
      30000,
    );

    this.emit('reconnecting', this.reconnectAttempts);

    await new Promise((r) => setTimeout(r, delay));

    try {
      // Drop the dead browser conn so connect() rebuilds it
      this.browserConn = null;
      this.session = null;
      this.client = null;
      this.currentTargetId = null;

      await this.connect();
      await this.enableSafeDomains();
      this.startHeartbeat();
      this._reconnecting = false;
      this.emit('reconnected');
    } catch {
      this._reconnecting = false;
      this.attemptReconnect();
    }
  }

  async disconnect(): Promise<void> {
    this.stopHeartbeat();
    this._connected = false;
    this.maxReconnectAttempts = 0;

    if (this.session) {
      try {
        await this.session.close();
      } catch {
        /* ignore */
      }
      this.session = null;
    }
    this.client = null;

    if (this.browserConn && this.ownsBrowserConn) {
      try {
        await this.browserConn.close();
      } catch {
        /* ignore */
      }
    }
    this.browserConn = null;
    this.ownsBrowserConn = false;
  }
}
