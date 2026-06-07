import { EventEmitter } from 'events';
import { DEFAULT_CDP_HOST, DEFAULT_CDP_PORT } from '../../shared/constants.js';
import type { TabInfo } from '../../shared/protocol.js';
import { appendTokenToWsUrl } from '../cli/parse-cdp-host.js';
import { DirectWsCdp } from './direct-ws-cdp.js';

export type { TabInfo };

/** Raw CDP target info from Target.getTargets */
export interface RawTabInfo {
  id: string;
  title: string;
  url: string;
  type: string;
  webSocketDebuggerUrl: string;
}

export class TabWatcher extends EventEmitter {
  private host: string;
  private port: number;
  private wsUrl: string | undefined;
  private token: string | undefined;
  activeTargetId: string | null = null;
  private safetyPollTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private browserClient: DirectWsCdp | null = null;
  private ownsBrowserClient = false;
  /** Subscribed event handlers, for cleanup on stop() */
  private subscribedHandlers: Array<{ event: string; handler: (...a: unknown[]) => void }> = [];

  /** Current known tab list (page targets only, no extensions/devtools) */
  private tabs: TabInfo[] = [];

  /** Debounce timer for tabsChanged broadcasts */
  private tabsChangedTimer: ReturnType<typeof setTimeout> | null = null;

  /** Reconnect state for browser CDP */
  private browserReconnectAttempts = 0;
  private readonly maxBrowserReconnectAttempts = 1000; // effectively infinite while running
  private browserReconnecting = false;

  constructor(options?: {
    host?: string;
    port?: number;
    pollIntervalMs?: number;
    wsUrl?: string;
    token?: string;
  }) {
    super();
    this.host = options?.host ?? DEFAULT_CDP_HOST;
    this.port = options?.port ?? DEFAULT_CDP_PORT;
    this.wsUrl = options?.wsUrl;
    this.token = options?.token;
    // pollIntervalMs accepted for backward compat but ignored — safety poll is fixed 5s
  }

  /**
   * Inject a browser-level WS connection owned by another component (typically
   * the Session orchestrator who shares it with StealthClient). Must be called
   * before `start()`. The injected connection will NOT be closed by `stop()`.
   */
  useSharedBrowserConnection(conn: DirectWsCdp): void {
    this.browserClient = conn;
    this.ownsBrowserClient = false;
  }

  /** Resolve the effective browser-level WS URL for direct connect. */
  private async resolveBrowserWsUrl(): Promise<string> {
    const { wsUrl, token } = this;
    if (wsUrl) {
      return token ? appendTokenToWsUrl(wsUrl, token) : wsUrl;
    }
    const res = await fetch(`http://${this.host}:${this.port}/json/version`);
    if (!res.ok) throw new Error(`/json/version returned ${res.status}`);
    const info = (await res.json()) as { webSocketDebuggerUrl?: string };
    if (!info.webSocketDebuggerUrl) throw new Error('No webSocketDebuggerUrl in /json/version');
    return info.webSocketDebuggerUrl;
  }

  async start(initialTargetId?: string): Promise<void> {
    this.running = true;
    this.activeTargetId = initialTargetId ?? null;
    this.browserReconnectAttempts = 0;
    this.browserReconnecting = false;

    // Connect browser-level CDP
    await this.connectBrowserCdp();

    // Do an initial check
    await this.checkActiveTarget();

    // 5s safety net poll
    this.safetyPollTimer = setInterval(() => this.checkActiveTarget(), 5000);
  }

  /** Connect (or reconnect) the browser-level CDP socket and subscribe to Target.* events */
  private async connectBrowserCdp(): Promise<void> {
    try {
      // Build our own connection only if no shared one was injected
      if (!this.browserClient) {
        const wsUrl = await this.resolveBrowserWsUrl();
        this.browserClient = await DirectWsCdp.connect(wsUrl);
        this.ownsBrowserClient = true;
      }

      const conn = this.browserClient;

      // Discover targets (browser-level — no sessionId)
      await conn.send('Target.setDiscoverTargets', { discover: true });

      // Subscribe to Target.* events. These are browser-level (no sessionId).
      const onTargetChange = () => {
        this.checkActiveTarget();
        this.scheduleTabsChanged();
      };
      const onDisconnect = () => {
        // Only own-connection paths reconnect at this layer; if the conn is
        // shared, the owner orchestrates reconnect and will recall us via
        // resubscribeAfterReconnect().
        if (!this.ownsBrowserClient) return;
        this.browserClient = null;
        this.subscribedHandlers = [];
        this.scheduleBrowserReconnect();
      };

      conn.on('Target.targetCreated', onTargetChange);
      conn.on('Target.targetInfoChanged', onTargetChange);
      conn.on('Target.targetDestroyed', onTargetChange);
      conn.on('disconnect', onDisconnect);

      this.subscribedHandlers = [
        { event: 'Target.targetCreated', handler: onTargetChange },
        { event: 'Target.targetInfoChanged', handler: onTargetChange },
        { event: 'Target.targetDestroyed', handler: onTargetChange },
        { event: 'disconnect', handler: onDisconnect },
      ];

      // Successful (re)connect — reset counter
      this.browserReconnectAttempts = 0;
    } catch {
      // Browser-level CDP failed — rely on safety poll only; schedule reconnect
      this.scheduleBrowserReconnect();
    }
  }

  /**
   * Called by the shared-connection owner after it has re-established the WS,
   * so this watcher can re-subscribe to Target.* events on the new socket.
   */
  async resubscribeAfterReconnect(): Promise<void> {
    if (!this.running || this.ownsBrowserClient) return;
    // browserClient was set via useSharedBrowserConnection() before this call
    this.activeTargetId = null;
    await this.connectBrowserCdp();
    await this.checkActiveTarget();
    this.emitTabsChanged();
  }

  /** Schedule an exponential-backoff reconnect of the browser CDP socket */
  private scheduleBrowserReconnect(): void {
    if (!this.running) return;
    if (this.browserReconnecting) return;
    if (this.browserReconnectAttempts >= this.maxBrowserReconnectAttempts) return;

    this.browserReconnecting = true;
    this.browserReconnectAttempts++;
    const delayMs = Math.min(1000 * Math.pow(2, this.browserReconnectAttempts - 1), 30000);

    setTimeout(async () => {
      this.browserReconnecting = false;
      if (!this.running) return;

      // Clear stale activeTargetId so next checkActiveTarget re-emits tabChanged
      this.activeTargetId = null;

      await this.connectBrowserCdp();

      // Re-fetch tabs after reconnect
      await this.checkActiveTarget();
      this.emitTabsChanged();
    }, delayMs);
  }

  stop(): void {
    this.running = false;
    if (this.safetyPollTimer) {
      clearInterval(this.safetyPollTimer);
      this.safetyPollTimer = null;
    }
    if (this.tabsChangedTimer) {
      clearTimeout(this.tabsChangedTimer);
      this.tabsChangedTimer = null;
    }
    if (this.browserClient) {
      // Unsubscribe handlers regardless of ownership so a shared conn isn't polluted
      for (const { event, handler } of this.subscribedHandlers) {
        try {
          this.browserClient.off(event, handler);
        } catch {
          /* ignore */
        }
      }
      this.subscribedHandlers = [];
      if (this.ownsBrowserClient) {
        try {
          this.browserClient.close();
        } catch {
          /* ignore */
        }
      }
      this.browserClient = null;
      this.ownsBrowserClient = false;
    }
  }

  get currentTargetId(): string | null {
    return this.activeTargetId;
  }

  /** Return current tab list snapshot */
  getTabs(): TabInfo[] {
    return this.tabs;
  }

  /** Activate a tab via browser CDP */
  async activateTarget(targetId: string): Promise<void> {
    if (!this.browserClient) {
      throw new Error('Browser CDP not connected');
    }
    await (this.browserClient as any).send('Target.activateTarget', { targetId });
  }

  /** Close a tab via browser CDP */
  async closeTarget(targetId: string): Promise<void> {
    if (!this.browserClient) {
      throw new Error('Browser CDP not connected');
    }
    await (this.browserClient as any).send('Target.closeTarget', { targetId });
  }

  /** Create a new tab via browser CDP */
  async createTarget(url: string = 'about:blank'): Promise<string> {
    if (!this.browserClient) {
      throw new Error('Browser CDP not connected');
    }
    const result = (await (this.browserClient as any).send('Target.createTarget', {
      url,
    })) as { targetId: string };
    return result.targetId;
  }

  private scheduleTabsChanged(): void {
    if (this.tabsChangedTimer) {
      clearTimeout(this.tabsChangedTimer);
    }
    this.tabsChangedTimer = setTimeout(() => {
      this.tabsChangedTimer = null;
      this.emitTabsChanged();
    }, 100);
  }

  private emitTabsChanged(): void {
    this.emit('tabsChanged', this.tabs);
  }

  private async checkActiveTarget(): Promise<void> {
    if (!this.running) return;

    try {
      // Use Target.getTargets via browser CDP (works on any CDP server including browserless)
      if (!this.browserClient) return;

      const result = (await (this.browserClient as any).send('Target.getTargets')) as {
        targetInfos: Array<{ targetId: string; title: string; url: string; type: string }>;
      };

      const targets = result.targetInfos;

      // Build filtered tab list: page targets only, no extensions or devtools
      const pageTabs = targets.filter(
        (t) =>
          t.type === 'page' &&
          !t.url.startsWith('chrome-extension://') &&
          !t.url.startsWith('devtools://'),
      );

      // The viewer chooses which tab is "active" — never auto-switch based on
      // Chrome's target list order. Only react if our selected target has been
      // destroyed (e.g. user closed it in Chrome), in which case fall back to
      // the first remaining page.
      const stillExists = this.activeTargetId
        ? pageTabs.some((t) => t.targetId === this.activeTargetId)
        : false;

      if (!stillExists && pageTabs.length > 0) {
        const fallback = pageTabs[0];
        const previousId = this.activeTargetId;
        this.activeTargetId = fallback.targetId;
        this.emit('tabChanged', {
          targetId: fallback.targetId,
          previousTargetId: previousId,
          title: fallback.title,
          url: fallback.url,
        });
      }

      // Update tab list — active flag follows our authoritative activeTargetId
      const newTabs: TabInfo[] = pageTabs.map((t) => ({
        id: t.targetId,
        title: t.title,
        url: t.url,
        active: t.targetId === this.activeTargetId,
      }));

      if (this.tabsListChanged(newTabs)) {
        this.tabs = newTabs;
        this.scheduleTabsChanged();
      }
    } catch {
      // Network error or browser CDP gone — rely on safety poll + reconnect
    }
  }

  private tabsListChanged(newTabs: TabInfo[]): boolean {
    if (newTabs.length !== this.tabs.length) return true;
    for (let i = 0; i < newTabs.length; i++) {
      const a = this.tabs[i];
      const b = newTabs[i];
      if (a.id !== b.id || a.title !== b.title || a.url !== b.url || a.active !== b.active) {
        return true;
      }
    }
    return false;
  }
}
