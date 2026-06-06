import { EventEmitter } from 'events';
import CDP from 'chrome-remote-interface';
import { DEFAULT_CDP_HOST, DEFAULT_CDP_PORT } from '../../shared/constants.js';
import type { TabInfo } from '../../shared/protocol.js';
import { appendTokenToWsUrl } from '../cli/parse-cdp-host.js';
import { DirectWsCdp } from './direct-ws-cdp.js';

interface CdpLike {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void> | void;
  on(event: string, handler: (...args: any[]) => void): unknown;
}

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
  private browserClient: CdpLike | null = null;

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

  /** Resolve the effective browser-level WS URL for direct connect. */
  private resolveBrowserWsUrl(): string | undefined {
    const { wsUrl, token } = this;
    if (!wsUrl) return undefined;
    return token ? appendTokenToWsUrl(wsUrl, token) : wsUrl;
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
      const effectiveWsUrl = this.resolveBrowserWsUrl();

      if (effectiveWsUrl) {
        // Direct WS connect via our minimal client (browserless-compatible).
        this.browserClient = await DirectWsCdp.connect(effectiveWsUrl);
      } else {
        // Standard Chrome: discover browser WS via /json/version, connect via CRI.
        const versionRes = await fetch(`http://${this.host}:${this.port}/json/version`);
        const versionInfo = (await versionRes.json()) as { webSocketDebuggerUrl: string };
        const wsUrl = versionInfo.webSocketDebuggerUrl;
        this.browserClient = (await CDP({
          target: wsUrl,
          local: true,
        } as Parameters<typeof CDP>[0])) as unknown as CdpLike;
      }

      // Discover targets
      await (this.browserClient as any).send('Target.setDiscoverTargets', { discover: true });

      // Listen for target events
      (this.browserClient as any).on('Target.targetCreated', () => {
        this.checkActiveTarget();
        this.scheduleTabsChanged();
      });

      (this.browserClient as any).on('Target.targetInfoChanged', () => {
        this.checkActiveTarget();
        this.scheduleTabsChanged();
      });

      (this.browserClient as any).on('Target.targetDestroyed', () => {
        this.checkActiveTarget();
        this.scheduleTabsChanged();
      });

      (this.browserClient as any).on('disconnect', () => {
        this.browserClient = null;
        this.scheduleBrowserReconnect();
      });

      // Successful (re)connect — reset counter
      this.browserReconnectAttempts = 0;
    } catch {
      // Browser-level CDP failed — rely on safety poll only; schedule reconnect
      this.scheduleBrowserReconnect();
    }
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
      try {
        (this.browserClient as any).close();
      } catch {
        // ignore
      }
      this.browserClient = null;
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

      // Find first page-type target (Chrome lists active tab first)
      const activePage = pageTabs[0];

      if (activePage && this.activeTargetId !== activePage.targetId) {
        const previousId = this.activeTargetId;
        this.activeTargetId = activePage.targetId;
        this.emit('tabChanged', {
          targetId: activePage.targetId,
          previousTargetId: previousId,
          title: activePage.title,
          url: activePage.url,
        });
      }

      // Update tab list and check if it changed
      const newTabs: TabInfo[] = pageTabs.map((t) => ({
        id: t.targetId,
        title: t.title,
        url: t.url,
        active: t.targetId === (activePage?.targetId ?? this.activeTargetId),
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
