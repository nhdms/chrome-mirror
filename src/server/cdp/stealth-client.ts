import CDP from 'chrome-remote-interface';
import type { ConnectOptions } from '../../shared/types.js';
import { DEFAULT_CDP_HOST, DEFAULT_CDP_PORT, SAFE_CDP_DOMAINS } from '../../shared/constants.js';
import { getDomain, isDomainBlocked } from './domain-filter.js';
import { appendTokenToWsUrl } from '../cli/parse-cdp-host.js';
import { DirectWsCdp } from './direct-ws-cdp.js';
import { EventEmitter } from 'events';

/** Minimal interface satisfied by both CDP.Client (CRI) and DirectWsCdp. */
interface CdpLike {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void> | void;
  on(event: string, handler: (...args: any[]) => void): unknown;
}

export class StealthClient extends EventEmitter {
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

  /** Build the effective WS URL, appending token when needed. */
  private resolveWsUrl(): string | undefined {
    const { wsUrl, token } = this.options;
    if (!wsUrl) return undefined;
    return token ? appendTokenToWsUrl(wsUrl, token) : wsUrl;
  }

  async connect(): Promise<void> {
    const wsUrl = this.resolveWsUrl();

    if (wsUrl) {
      // Direct WebSocket connect (browserless / custom CDP endpoint).
      // Uses our minimal DirectWsCdp client — CRI's handshake doesn't work
      // against browserless for reasons unclear from the wire (same headers
      // succeed via raw ws, fail via CRI). DirectWsCdp implements just the
      // CDP send/event/close surface we need.
      try {
        this.client = await DirectWsCdp.connect(wsUrl);
        this._connected = true;
        this.reconnectAttempts = 0;

        this.client.on('disconnect', () => {
          this._connected = false;
          this.stopHeartbeat();
          this.emit('disconnected', 'CDP connection closed');
          this.attemptReconnect();
        });

        this.emit('connected');
      } catch (err) {
        this._connected = false;
        throw new Error(`Failed to connect to CDP at ${wsUrl}: ${(err as Error).message}`);
      }
      return;
    }

    const { host, port } = this.options;
    try {
      try {
        this.client = await CDP({ host, port });
      } catch (err) {
        // If no inspectable targets, create a new tab and retry
        if ((err as Error).message?.includes('No inspectable targets')) {
          const endpoint = `http://${host}:${port}/json/new`;
          const res = await fetch(endpoint, { method: 'PUT' });
          if (!res.ok) throw new Error(`Failed to create new tab: ${res.statusText}`);
          const target = (await res.json()) as { id: string };
          this.client = await CDP({ host, port, target: target.id });
        } else {
          throw err;
        }
      }

      this._connected = true;
      this.reconnectAttempts = 0;

      this.client.on('disconnect', () => {
        this._connected = false;
        this.stopHeartbeat();
        this.emit('disconnected', 'CDP connection closed');
        this.attemptReconnect();
      });

      this.emit('connected');
    } catch (err) {
      this._connected = false;
      throw new Error(`Failed to connect to CDP at ${host}:${port}: ${(err as Error).message}`);
    }
  }

  async switchTarget(targetId: string): Promise<void> {
    const { host, port } = this.options;
    const wsUrl = this.resolveWsUrl();

    // Close existing connection without triggering reconnect
    const oldMaxRetries = this.maxReconnectAttempts;
    this.maxReconnectAttempts = 0;

    if (this.client) {
      try {
        await this.client.close();
      } catch {
        /* ignore */
      }
      this.client = null;
      this._connected = false;
    }

    // Restore reconnect capability
    this.maxReconnectAttempts = oldMaxRetries;

    // Connect to the new target
    try {
      if (wsUrl) {
        const u = new URL(wsUrl);
        const query = u.search;
        u.pathname = `/devtools/page/${targetId}`;
        const targetUrl = u.toString().replace(/\?.*$/, '') + query;
        this.client = await DirectWsCdp.connect(targetUrl);
      } else {
        this.client = await CDP({ host, port, target: targetId });
      }
      this._connected = true;

      this.client.on('disconnect', () => {
        this._connected = false;
        this.stopHeartbeat();
        this.emit('disconnected', 'CDP connection closed');
        this.attemptReconnect();
      });

      // Re-enable safe domains on new target
      await this.enableSafeDomains();
      this.emit('connected');
    } catch (err) {
      this._connected = false;
      throw new Error(`Failed to switch to target ${targetId}: ${(err as Error).message}`);
    }
  }

  async enableSafeDomains(): Promise<void> {
    if (!this.client) throw new Error('Not connected');
    // Enable Page and Runtime — the essential domains for mirroring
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
      // CDP event like 'Page.screencastFrame'
      if (isDomainBlocked(event)) {
        throw new Error(`Cannot subscribe to event "${event}" — domain is blocked`);
      }
      if (this.client) {
        this.client.on(event, handler);
      }
      return this;
    }
    // Regular EventEmitter event
    return super.on(event, handler);
  }

  startHeartbeat(intervalMs = 30000): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(async () => {
      try {
        if (this.client && this._connected) {
          await this.client.send('Browser.getVersion');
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
    // Dedupe: if already in a reconnect loop, don't spawn a second one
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
    this.maxReconnectAttempts = 0; // Prevent reconnection after intentional disconnect

    if (this.client) {
      try {
        await this.client.close();
      } catch {
        // Ignore close errors
      }
      this.client = null;
    }
  }
}
