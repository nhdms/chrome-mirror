import { EventEmitter } from 'events';
import { resolve } from 'path';
import { StealthClient } from '../cdp/stealth-client.js';
import { CdpProxy } from '../cdp/cdp-proxy.js';
import { launchChrome } from '../launcher/chrome-launcher.js';
import { CaptureEngine } from '../capture/capture-engine.js';
import { RelayServer } from '../relay/relay-server.js';
import { InputForwarder } from '../input/input-forwarder.js';
import { CoordinateMapper } from '../input/coordinate-mapper.js';
import { createLogger } from './logger.js';
import { TabWatcher } from '../cdp/tab-watcher.js';
import { parseCdpHost, appendTokenToWsUrl } from './parse-cdp-host.js';
import type { CaptureConfig, LaunchOptions, ChromeInstance, Frame } from '../../shared/types.js';

/**
 * Resolve a user-typed URL to a full URL.
 * If the string already contains a scheme (chrome://, file://, about:, etc.) pass it through.
 * Otherwise prepend https://.
 * Exported for testing.
 */
export function resolveNavigationUrl(url: string): string {
  return /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : 'https://' + url;
}

export interface SessionConfig {
  // Chrome
  chromePath?: string;
  chromeHost: string;
  chromePort: number;
  /** Full browser-level CDP WebSocket URL — when set, host/port are skipped for connect. */
  chromeWsUrl?: string;
  /** Optional token appended as ?token= to the WS URL. */
  chromeToken?: string;
  headless: false | 'new';
  userDataDir?: string;
  windowSize: [number, number];

  // Capture
  captureFormat: 'jpeg' | 'png';
  captureQuality: number;
  maxWidth: number;
  maxHeight: number;
  everyNthFrame: number;

  // Relay
  relayPort: number;
  relayHost: string;

  // Input
  inputEnabled: boolean;

  // Stealth
  useProxy: boolean;
  proxyPort: number;

  // Logging
  logLevel: 'debug' | 'info' | 'warn' | 'error';

  // Mode
  connectOnly: boolean; // true = connect to existing Chrome, false = launch new
  noOpen: boolean; // don't auto-open viewer
  url?: string; // URL to navigate to after launch
}

export const DEFAULT_SESSION_CONFIG: SessionConfig = {
  chromePath: undefined,
  chromeHost: 'localhost',
  chromePort: 9222,
  headless: false,
  userDataDir: undefined,
  windowSize: [1920, 1080],
  captureFormat: 'jpeg',
  captureQuality: 70,
  maxWidth: 1920,
  maxHeight: 1080,
  everyNthFrame: 1,
  relayPort: 3000,
  relayHost: '0.0.0.0',
  inputEnabled: true,
  useProxy: false,
  proxyPort: 9223,
  logLevel: 'info',
  connectOnly: false,
  noOpen: false,
};

export class MirrorSession extends EventEmitter {
  private config: SessionConfig;
  private log = createLogger('Session');

  private chrome: ChromeInstance | null = null;
  private proxy: CdpProxy | null = null;
  private client: StealthClient | null = null;
  private capture: CaptureEngine | null = null;
  private relay: RelayServer | null = null;
  private forwarder: InputForwarder | null = null;
  private mapper: CoordinateMapper | null = null;
  private tabWatcher: TabWatcher | null = null;
  private running = false;

  // Per-viewer requested sizes for viewer-sized capture (Task 4)
  private viewerSizes = new Map<string, { width: number; height: number }>();
  private currentCaptureWidth = 0;
  private currentCaptureHeight = 0;

  // Task 11: Cursor pass-through
  private cursorPollTimer: ReturnType<typeof setInterval> | null = null;
  private lastCursor = '';

  // Page zoom — applied via Emulation.setPageScaleFactor; reapplied after navigation
  private currentZoom = 1;

  // Shared guard: prevents concurrent tab switches
  private switching = false;

  // Issue 3: prevents concurrent setCdpHost calls
  private reconfiguring = false;

  constructor(config: Partial<SessionConfig> = {}) {
    super();
    this.config = { ...DEFAULT_SESSION_CONFIG, ...config };
  }

  async start(): Promise<void> {
    if (this.running) throw new Error('Session already running');
    this.running = true;

    try {
      // 1. Launch Chrome (unless connect-only mode)
      if (!this.config.connectOnly) {
        this.log.info('Launching Chrome...');
        const launchOpts: LaunchOptions = {
          port: this.config.chromePort,
          headless: this.config.headless,
          userDataDir: this.config.userDataDir,
          chromePath: this.config.chromePath,
          windowSize: { width: this.config.windowSize[0], height: this.config.windowSize[1] },
        };
        this.chrome = await launchChrome(launchOpts);
        this.log.info(`Chrome launched on port ${this.chrome.port}`);
      }

      // 2. Optionally start CDP proxy
      if (this.config.useProxy) {
        this.log.info('Starting CDP proxy...');
        this.proxy = new CdpProxy({
          listenPort: this.config.proxyPort,
          targetPort: this.config.chromePort,
        });
        await this.proxy.start();
        this.log.info(`CDP proxy on port ${this.config.proxyPort}`);
      }

      // 3–5. Connect CDP stack (StealthClient + CaptureEngine + TabWatcher)
      await this.connectCdpStack();

      // 4. Navigate to URL if specified
      if (this.config.url) {
        this.log.info(`Navigating to ${this.config.url}`);
        await this.client!.send('Page.navigate', { url: this.config.url });
      }

      // 6. Start relay server
      const viewerDir = resolve(process.cwd(), 'dist', 'viewer');
      this.relay = new RelayServer({
        port: this.config.relayPort,
        host: this.config.relayHost,
        staticDir: viewerDir,
      });
      await this.relay.start();
      this.config.relayPort = this.relay.port;
      this.log.info(`Relay server on http://${this.config.relayHost}:${this.config.relayPort}`);

      // Task 5: wire metrics provider so /metrics can report quality + fps
      this.relay.setMetricsProvider(() => {
        const stats = this.capture?.getStats();
        return {
          quality: stats?.currentQuality ?? 0,
          fps: stats?.fps ?? 0,
        };
      });

      // 8. Set up input forwarding
      this.wireInputForwarding();

      // Task 1: Wire viewer:stats → capture.recordLatency
      this.relay.on(
        'viewer:stats',
        (e: { viewerId: string; decodeMs: number; droppedSinceLast: number }) => {
          if (this.capture) {
            this.capture.recordLatency(e.decodeMs);
          }
        },
      );

      // Task 4: Wire viewer:resize → updateConfig with largest requested size
      this.relay.on(
        'viewer:resize',
        async (e: { viewerId: string; width: number; height: number; dpr: number }) => {
          const effectiveDpr = Math.min(e.dpr, 2);
          const requestedW = Math.ceil(e.width * effectiveDpr);
          const requestedH = Math.ceil(e.height * effectiveDpr);
          const cappedW = Math.min(requestedW, this.config.maxWidth);
          const cappedH = Math.min(requestedH, this.config.maxHeight);

          this.viewerSizes.set(e.viewerId, { width: cappedW, height: cappedH });

          // Compute max across all viewers
          let maxW = 0;
          let maxH = 0;
          for (const s of this.viewerSizes.values()) {
            if (s.width > maxW) maxW = s.width;
            if (s.height > maxH) maxH = s.height;
          }

          if (maxW === 0 || maxH === 0) return;

          // Only restart if size differs by >5%
          const diffW = Math.abs(maxW - this.currentCaptureWidth) / this.currentCaptureWidth;
          const diffH = Math.abs(maxH - this.currentCaptureHeight) / this.currentCaptureHeight;
          if (diffW > 0.05 || diffH > 0.05) {
            this.currentCaptureWidth = maxW;
            this.currentCaptureHeight = maxH;
            if (this.capture) {
              await this.capture.updateConfig({ maxWidth: maxW, maxHeight: maxH });
            }
          }
        },
      );

      // Task 4: Clean up viewer size on disconnect
      this.relay.on('viewer:disconnected', (id: string) => {
        this.viewerSizes.delete(id);
      });

      // Wire control messages
      this.relay.on('input:control', async (e: any) => {
        const msg = e.message;
        if (!msg || !this.client?.connected) return;

        try {
          let result: string | undefined;

          switch (msg.action) {
            case 'getText': {
              const response = await this.client.send('Runtime.evaluate', {
                expression: 'document.body.innerText',
                returnByValue: true,
              });
              result = (response as any)?.result?.value;
              break;
            }
            case 'getSelectedText': {
              const response = await this.client.send('Runtime.evaluate', {
                expression: 'window.getSelection().toString()',
                returnByValue: true,
              });
              result = (response as any)?.result?.value;
              break;
            }
            case 'selectAll': {
              await this.client.send('Runtime.evaluate', {
                expression: 'document.execCommand("selectAll")',
              });
              result = 'ok';
              break;
            }
            case 'refresh': {
              await this.client.send('Page.reload', { ignoreCache: false });
              result = 'ok';
              break;
            }
            case 'goBack': {
              const navHistory = (await this.client.send('Page.getNavigationHistory')) as any;
              if (navHistory.currentIndex > 0) {
                const entry = navHistory.entries[navHistory.currentIndex - 1];
                await this.client.send('Page.navigateToHistoryEntry', { entryId: entry.id });
                result = 'ok';
              } else {
                result = '';
              }
              break;
            }
            case 'goForward': {
              const navHistory2 = (await this.client.send('Page.getNavigationHistory')) as any;
              if (navHistory2.currentIndex < navHistory2.entries.length - 1) {
                const entry = navHistory2.entries[navHistory2.currentIndex + 1];
                await this.client.send('Page.navigateToHistoryEntry', { entryId: entry.id });
                result = 'ok';
              } else {
                result = '';
              }
              break;
            }
            case 'zoomIn': {
              this.currentZoom = Math.min(this.currentZoom + 0.1, 3);
              await this.applyZoom();
              result = String(this.currentZoom);
              break;
            }
            case 'zoomOut': {
              this.currentZoom = Math.max(this.currentZoom - 0.1, 0.3);
              await this.applyZoom();
              result = String(this.currentZoom);
              break;
            }
            case 'zoomReset': {
              this.currentZoom = 1;
              await this.applyZoom();
              result = '1';
              break;
            }
            case 'getUrl': {
              const resp = await this.client.send('Runtime.evaluate', {
                expression: 'window.location.href',
                returnByValue: true,
              });
              result = (resp as any)?.result?.value;
              break;
            }
            case 'getTitle': {
              const resp = await this.client.send('Runtime.evaluate', {
                expression: 'document.title',
                returnByValue: true,
              });
              result = (resp as any)?.result?.value;
              break;
            }
            case 'navigate': {
              const url = msg.data;
              if (url) {
                const fullUrl = resolveNavigationUrl(String(url));
                await this.client.send('Page.navigate', { url: fullUrl });
                result = fullUrl;
              }
              break;
            }
            case 'selectTab': {
              const data = msg.data as { targetId?: string } | undefined;
              const targetId = data?.targetId;
              if (targetId && this.tabWatcher) {
                // Pass the tab's url/title so switchToTarget broadcasts
                // urlChanged/titleChanged for the new tab.
                const tab = this.tabWatcher.getTabs().find((t) => t.id === targetId);
                await this.switchToTarget(targetId, { url: tab?.url, title: tab?.title });
                result = 'ok';
              }
              break;
            }
            case 'getTabs': {
              // Used by TabStrip on mount — late lazy-load misses the initial
              // viewer:connected push, so it pulls instead.
              const tabs = this.tabWatcher?.getTabs() ?? [];
              result = JSON.stringify(tabs);
              break;
            }
            case 'closeTab': {
              const data2 = msg.data as { targetId?: string } | undefined;
              const targetId2 = data2?.targetId;
              if (targetId2 && this.tabWatcher) {
                await this.tabWatcher.closeTarget(targetId2);
                result = 'ok';
              }
              break;
            }
            case 'newTab': {
              const data3 = msg.data as { url?: string } | undefined;
              const newUrl = data3?.url ?? 'about:blank';
              if (this.tabWatcher) {
                const newTargetId = await this.tabWatcher.createTarget(newUrl);
                // Switch viewer to the new tab immediately
                await this.switchToTarget(newTargetId);
                result = newTargetId;
              }
              break;
            }
            case 'openDevtools': {
              result = (await this.buildDevtoolsUrl()) ?? '';
              break;
            }
            case 'setCdpHost': {
              const data4 = msg.data as { host?: string; port?: number; wsUrl?: string; token?: string } | undefined;
              const hostArg = data4?.host;
              const wsUrlArg = data4?.wsUrl;
              if (!hostArg && !wsUrlArg) {
                result = 'error: host or wsUrl is required';
                break;
              }
              if (this.reconfiguring) {
                result = 'error: already reconfiguring';
                break;
              }
              this.reconfiguring = true;
              try {
                if (wsUrlArg) {
                  await this.reconfigureCdp({ wsUrl: wsUrlArg, token: data4?.token });
                } else {
                  const defaultPort = data4?.port ?? this.config.chromePort;
                  const parsed = parseCdpHost(hostArg!, defaultPort);
                  if (parsed.wsUrl) {
                    await this.reconfigureCdp({ wsUrl: parsed.wsUrl, token: data4?.token });
                  } else {
                    await this.reconfigureCdp({ host: parsed.chromeHost, port: parsed.chromePort, token: data4?.token });
                  }
                }
                result = 'ok';
              } catch (err) {
                result = `error: ${(err as Error).message}`;
              } finally {
                this.reconfiguring = false;
              }
              break;
            }
          }

          this.relay!.sendToViewer(e.viewerId, {
            type: 'control:response',
            action: msg.action,
            requestId: msg.requestId,
            data: result || '',
          });
        } catch (err) {
          this.relay!.sendToViewer(e.viewerId, {
            type: 'control:response',
            action: msg.action,
            requestId: msg.requestId,
            error: (err as Error).message,
          });
        }
      });

      // Task 7: Subscribe to Page.frameNavigated for URL/title push events
      this.subscribeNavigationEvents();

      // Task 11: Cursor pass-through — poll every 100ms, broadcast on change
      this.startCursorPolling();

      // Wire tabsChanged from TabWatcher → relay broadcast
      this.tabWatcher!.on('tabsChanged', (tabs: unknown) => {
        if (this.relay) {
          this.relay.broadcastControlEvent('tabsChanged', {
            tabs: tabs as Record<string, unknown>[],
          });
        }
      });

      // Log viewer connections and send initial tab list + cdpStatus
      this.relay.on('viewer:connected', (id: string) => {
        this.log.info(`Viewer connected: ${id}`);
        if (this.tabWatcher && this.relay) {
          const tabs = this.tabWatcher.getTabs();
          if (tabs.length > 0) {
            this.relay.sendToViewer(id, {
              type: 'control:event',
              event: 'tabsChanged',
              tabs,
            });
          }
        }
        // Send current CDP status so the viewer's settings modal can show the host
        if (this.relay) {
          this.relay.sendToViewer(id, {
            type: 'control:event',
            event: 'cdpStatus',
            ...this.buildCdpStatusPayload(this.client?.connected ? 'connected' : 'disconnected'),
          });
        }
      });
      this.relay.on('viewer:disconnected', (id: string) => {
        this.log.info(`Viewer disconnected: ${id}`);
      });

      // 10. Print viewer URL (use localhost for display/open even if bound to 0.0.0.0)
      const displayHost = this.config.relayHost === '0.0.0.0' ? 'localhost' : this.config.relayHost;
      const viewerUrl = `http://${displayHost}:${this.config.relayPort}`;
      this.log.info(`\n  Viewer: ${viewerUrl}\n`);

      // 11. Auto-open viewer
      if (!this.config.noOpen) {
        this.openBrowser(viewerUrl);
      }
    } catch (err) {
      this.log.error(`Failed to start: ${(err as Error).message}`);
      await this.shutdown();
      throw err;
    }
  }

  /**
   * Connect StealthClient, CaptureEngine, and TabWatcher using current config.
   * Called from start() and from reconfigureCdpHost().
   */
  private async connectCdpStack(): Promise<void> {
    const cdpPort = this.config.useProxy ? this.config.proxyPort : this.config.chromePort;
    const cdpHost = this.config.chromeHost;
    const wsUrl = this.config.chromeWsUrl;
    const token = this.config.chromeToken;

    // Resolve effective WS URL for logging
    const effectiveWsUrl = wsUrl ? (token ? appendTokenToWsUrl(wsUrl, token) : wsUrl) : undefined;
    if (effectiveWsUrl) {
      this.log.info(`Connecting to CDP at ${effectiveWsUrl}...`);
    } else {
      this.log.info(`Connecting to CDP on ${cdpHost}:${cdpPort}...`);
    }

    this.client = new StealthClient({ host: cdpHost, port: cdpPort, wsUrl, token });
    await this.client.connect();
    await this.client.enableSafeDomains();
    this.client.startHeartbeat();
    if (effectiveWsUrl) {
      this.log.info(`CDP connected to ${effectiveWsUrl}`);
    } else {
      this.log.info(`CDP connected to ${cdpHost}:${cdpPort}`);
    }

    // Wire cdpStatus events from StealthClient → relay broadcasts
    this.client.on('disconnected', () => {
      if (this.relay) {
        this.relay.broadcastControlEvent('cdpStatus', this.buildCdpStatusPayload('disconnected'));
      }
    });
    this.client.on('reconnecting', () => {
      if (this.relay) {
        this.relay.broadcastControlEvent('cdpStatus', this.buildCdpStatusPayload('reconnecting'));
      }
    });
    this.client.on('reconnected', () => {
      if (this.relay) {
        this.relay.broadcastControlEvent('cdpStatus', this.buildCdpStatusPayload('connected'));
      }
    });

    // Start capture engine
    const captureConfig: CaptureConfig = {
      format: this.config.captureFormat,
      quality: this.config.captureQuality,
      maxWidth: this.config.maxWidth,
      maxHeight: this.config.maxHeight,
      everyNthFrame: this.config.everyNthFrame,
    };
    this.currentCaptureWidth = captureConfig.maxWidth;
    this.currentCaptureHeight = captureConfig.maxHeight;
    this.capture = new CaptureEngine(this.client, captureConfig);

    // Wire capture → relay (only when relay is available)
    if (this.relay) {
      this.wireCaptureToRelay();
    }

    // Start capture
    await this.capture.start();
    this.log.info('Screen capture started');

    // Start tab watcher — share StealthClient's browser-level WS so we don't
    // open a second one (Chrome would reject it).
    this.tabWatcher = new TabWatcher({
      host: this.config.chromeHost,
      port: this.config.chromePort,
      wsUrl: this.config.chromeWsUrl,
      token: this.config.chromeToken,
    });

    const sharedConn = this.client.browserConnection;
    if (sharedConn) {
      this.tabWatcher.useSharedBrowserConnection(sharedConn);
    }

    this.tabWatcher.on(
      'tabChanged',
      async (info: { targetId: string; title: string; url: string }) => {
        await this.switchToTarget(info.targetId, {
          url: info.url,
          title: info.title,
          fromWatcher: true,
        });
      },
    );

    await this.tabWatcher.start();

    // When StealthClient reconnects after a drop, it builds a fresh browser
    // WS — re-inject into TabWatcher and resubscribe to Target.* events.
    this.client.on('reconnected', async () => {
      if (this.tabWatcher && this.client) {
        const newConn = this.client.browserConnection;
        if (newConn) {
          this.tabWatcher.useSharedBrowserConnection(newConn);
          try {
            await this.tabWatcher.resubscribeAfterReconnect();
          } catch (err) {
            this.log.warn(`TabWatcher resubscribe failed: ${(err as Error).message}`);
          }
        }
      }
    });
  }

  /**
   * Disconnect StealthClient, CaptureEngine, and TabWatcher.
   * Idempotent — safe to call when any component is null.
   */
  private async disconnectCdpStack(): Promise<void> {
    if (this.tabWatcher) {
      this.tabWatcher.stop();
      this.tabWatcher = null;
    }

    if (this.capture) {
      try {
        await this.capture.stop();
      } catch {
        /* ignore */
      }
      this.capture = null;
    }

    if (this.client) {
      try {
        await this.client.disconnect();
      } catch {
        /* ignore */
      }
      this.client = null;
    }
  }

  /**
   * Wire capture frame events to the relay (and update mapper for input).
   * Called after both capture and relay are available.
   */
  private wireCaptureToRelay(): void {
    if (!this.capture || !this.relay) return;

    this.capture.on('frame', (frame: Frame) => {
      this.relay!.onFrame(frame);
    });

    if (this.config.inputEnabled && this.mapper) {
      this.capture.on('frame', (frame: Frame) => {
        this.mapper!.updateMetadata(frame.metadata);
      });
    }
  }

  /**
   * Set up input forwarding from relay → InputForwarder.
   * Called once after relay is started.
   */
  private wireInputForwarding(): void {
    if (!this.relay) return;

    // Wire capture → relay (relay is now available)
    if (this.capture) {
      this.wireCaptureToRelay();
    }

    if (this.config.inputEnabled) {
      this.mapper = new CoordinateMapper();
      this.forwarder = new InputForwarder(this.client!, this.mapper);

      // Update coordinate mapper with frame metadata
      if (this.capture) {
        this.capture.on('frame', (frame: Frame) => {
          this.mapper!.updateMetadata(frame.metadata);
        });
      }

      // Wire relay input events → forwarder
      this.relay.on('input:mouse', (e: any) => {
        this.forwarder!.handleMouse(e.message).catch(() => {});
      });
      this.relay.on('input:keyboard', (e: any) => {
        this.forwarder!.handleKeyboard(e.message).catch(() => {});
      });
      this.relay.on('input:scroll', (e: any) => {
        this.forwarder!.handleScroll(e.message).catch(() => {});
      });

      this.log.info('Input forwarding enabled');
    }
  }

  /**
   * Build a cdpStatus broadcast payload from current config.
   */
  private buildCdpStatusPayload(status: 'connected' | 'reconnecting' | 'disconnected'): Record<string, unknown> {
    if (this.config.chromeWsUrl) {
      return { status, wsUrl: this.config.chromeWsUrl };
    }
    return { status, host: this.config.chromeHost, port: this.config.chromePort };
  }

  /**
   * Resolve a DevTools frontend URL for the active target by querying the
   * CDP HTTP discovery endpoint. Returns an absolute URL or null if no
   * suitable endpoint is reachable (e.g. WS-only browserless without HTTP).
   */
  private async buildDevtoolsUrl(): Promise<string | null> {
    const activeId = this.tabWatcher?.activeTargetId;
    if (!activeId) return null;

    let httpBase: string;
    let wsHost: string;
    const wsUrl = this.config.chromeWsUrl;
    if (wsUrl) {
      const u = new URL(wsUrl);
      const scheme = u.protocol === 'wss:' ? 'https:' : 'http:';
      httpBase = `${scheme}//${u.host}`;
      wsHost = u.host;
    } else {
      httpBase = `http://${this.config.chromeHost}:${this.config.chromePort}`;
      wsHost = `${this.config.chromeHost}:${this.config.chromePort}`;
    }

    // Use Chrome's locally bundled DevTools (no Google CDN dependency).
    return `${httpBase}/devtools/inspector.html?ws=${wsHost}/devtools/page/${activeId}`;
  }

  /**
   * Tear down old CDP stack, update config, reconnect.
   * Called by the setCdpHost control action.
   */
  private async reconfigureCdp(opts: {
    wsUrl?: string;
    host?: string;
    port?: number;
    token?: string;
  }): Promise<void> {
    const label = opts.wsUrl ?? `${opts.host ?? this.config.chromeHost}:${opts.port ?? this.config.chromePort}`;

    // Announce reconnecting
    if (this.relay) {
      if (opts.wsUrl) {
        this.relay.broadcastControlEvent('cdpStatus', { status: 'reconnecting', wsUrl: opts.wsUrl });
      } else {
        this.relay.broadcastControlEvent('cdpStatus', {
          status: 'reconnecting',
          host: opts.host ?? this.config.chromeHost,
          port: opts.port ?? this.config.chromePort,
        });
      }
    }

    await this.disconnectCdpStack();

    // Update config
    if (opts.wsUrl !== undefined) this.config.chromeWsUrl = opts.wsUrl;
    if (opts.host !== undefined) this.config.chromeHost = opts.host;
    if (opts.port !== undefined) this.config.chromePort = opts.port;
    if (opts.token !== undefined) this.config.chromeToken = opts.token;

    try {
      await this.connectCdpStack();

      // Recreate InputForwarder bound to the new StealthClient so input isn't dead after host change
      if (this.config.inputEnabled && this.mapper && this.client) {
        this.forwarder = new InputForwarder(this.client, this.mapper);
      }

      // Re-subscribe navigation events on new client
      this.subscribeNavigationEvents();

      // Re-wire tabsChanged for new tabWatcher instance
      if (this.tabWatcher && this.relay) {
        this.tabWatcher.on('tabsChanged', (tabs: unknown) => {
          if (this.relay) {
            this.relay.broadcastControlEvent('tabsChanged', {
              tabs: tabs as Record<string, unknown>[],
            });
          }
        });
        // Emit current tabs to all viewers
        const tabs = this.tabWatcher.getTabs();
        if (tabs.length > 0) {
          this.relay.broadcastControlEvent('tabsChanged', { tabs });
        }
      }

      if (this.relay) {
        this.relay.broadcastControlEvent('cdpStatus', this.buildCdpStatusPayload('connected'));
      }

      this.log.info(`CDP reconfigured to ${label}`);
    } catch (err) {
      if (this.relay) {
        this.relay.broadcastControlEvent('cdpStatus', this.buildCdpStatusPayload('disconnected'));
      }
      throw err;
    }
  }

  /**
   * Switch the viewer to a different CDP target.
   * Shared by tabChanged watcher, selectTab action, and newTab action.
   * The `switching` flag prevents concurrent switches.
   */
  private async switchToTarget(
    targetId: string,
    meta?: { url?: string; title?: string; fromWatcher?: boolean },
  ): Promise<void> {
    if (this.switching) return;
    this.switching = true;
    this.log.info(`Switching to target: ${targetId}`);
    try {
      // 0. Claim the target eagerly so any concurrent TabWatcher poll sees the
      //    new intent and won't snap back to a stale "active" guess.
      if (this.tabWatcher) {
        this.tabWatcher.activeTargetId = targetId;
      }

      // 1. Bring tab to front in Chrome
      if (this.tabWatcher) {
        await this.tabWatcher.activateTarget(targetId);
      }

      // 2. Stop current screencast
      if (this.capture) {
        await this.capture.stop();
      }

      // 3. Switch CDP connection to new target
      await this.client!.switchTarget(targetId);

      // 4. Small delay to let the new page settle
      await new Promise((r) => setTimeout(r, 100));

      // 5. Restart capture on new target
      if (this.capture) {
        await this.capture.restart();
        this.log.info('Screencast restarted on new tab');
      }

      // 6. Re-subscribe navigation events on new target
      this.subscribeNavigationEvents();

      // 7. Update TabWatcher's activeTargetId so it doesn't re-emit tabChanged
      if (this.tabWatcher) {
        this.tabWatcher.activeTargetId = targetId;
      }

      // 8. Broadcast URL/title for the new tab immediately
      if (this.relay) {
        if (meta?.url) {
          this.relay.broadcastControlEvent('urlChanged', { url: meta.url });
        }
        if (meta?.title) {
          this.relay.broadcastControlEvent('titleChanged', { title: meta.title });
        }
        // Refresh tab strip active highlight
        if (this.tabWatcher) {
          const tabs = this.tabWatcher.getTabs();
          // Mark the switched-to tab as active in the broadcast
          const updatedTabs = tabs.map((t) => ({ ...t, active: t.id === targetId }));
          this.relay.broadcastControlEvent('tabsChanged', { tabs: updatedTabs });
        }
      }
    } catch (err) {
      this.log.error(`Failed to switch tab: ${(err as Error).message}`);
      // Keep tabWatcher.activeTargetId pointing at the requested target — clearing
      // it would let the safety poll snap back to pageTabs[0] (= often the wrong tab).
    } finally {
      this.switching = false;
    }
  }

  /** Task 11: Poll cursor every 100ms; broadcast control:event cursorChanged on change */
  private startCursorPolling(): void {
    if (this.cursorPollTimer) clearInterval(this.cursorPollTimer);
    this.lastCursor = '';
    this.cursorPollTimer = setInterval(async () => {
      if (!this.client?.connected || !this.relay) return;
      try {
        const pos = this.forwarder?.getLastMousePosition() ?? { x: 0, y: 0 };
        const px = Math.round(pos.x);
        const py = Math.round(pos.y);
        const resp = await this.client.send('Runtime.evaluate', {
          expression: `(function(){var el=document.elementFromPoint(${px},${py});return el?getComputedStyle(el).cursor:'default';})()`,
          returnByValue: true,
        });
        const cursor = (resp as any)?.result?.value as string | undefined;
        if (cursor && cursor !== this.lastCursor) {
          this.lastCursor = cursor;
          this.relay.broadcastControlEvent('cursorChanged', { cursor });
        }
      } catch {
        // Runtime gone during navigation — silent
      }
    }, 100);
  }

  /** Apply currentZoom via Emulation.setPageScaleFactor. Works on any page including chrome://. */
  private async applyZoom(): Promise<void> {
    if (!this.client?.connected) return;
    await this.client.send('Emulation.setPageScaleFactor', { pageScaleFactor: this.currentZoom });
  }

  /** Task 7: Subscribe Page.frameNavigated + Runtime.executionContextCreated for URL/title push */
  private subscribeNavigationEvents(): void {
    if (!this.client || !this.relay) return;

    try {
      this.client.on('Page.frameNavigated', (params: unknown) => {
        const p = params as { frame: { parentId?: string; url?: string } };
        // Top-frame only (no parentId)
        if (p.frame.parentId != null) return;
        const url = p.frame.url ?? '';
        this.relay!.broadcastControlEvent('urlChanged', { url });
        // Reapply current zoom — setPageScaleFactor resets on navigation
        if (this.currentZoom !== 1) {
          this.applyZoom().catch(() => {});
        }
      });

      this.client.on('Runtime.executionContextCreated', (params: unknown) => {
        const p = params as { context: { auxData?: { isDefault?: boolean; frameId?: string } } };
        // Only top-frame default context
        if (!p.context.auxData?.isDefault) return;
        if (!this.client || !this.relay) return;
        this.client
          .send('Runtime.evaluate', { expression: 'document.title', returnByValue: true })
          .then((resp) => {
            const title = (resp as any)?.result?.value;
            if (title) {
              this.relay!.broadcastControlEvent('titleChanged', { title });
            }
          })
          .catch(() => {});
      });
    } catch {
      // StealthClient may throw if domain blocked — ignore, events are best-effort
    }
  }

  async shutdown(): Promise<void> {
    this.log.info('Shutting down...');
    this.running = false;

    // Task 11: stop cursor polling
    if (this.cursorPollTimer) {
      clearInterval(this.cursorPollTimer);
      this.cursorPollTimer = null;
    }

    // Reverse order teardown with timeouts
    await this.disconnectCdpStack();

    if (this.relay) {
      try {
        await this.relay.stop();
      } catch {
        /* ignore */
      }
      this.relay = null;
    }

    if (this.proxy) {
      try {
        await this.proxy.stop();
      } catch {
        /* ignore */
      }
      this.proxy = null;
    }

    if (this.chrome?.process) {
      try {
        this.chrome.process.kill();
      } catch {
        /* ignore */
      }
      this.chrome = null;
    }

    this.forwarder = null;
    this.mapper = null;

    this.log.info('Shutdown complete');
  }

  get isRunning(): boolean {
    return this.running;
  }

  private openBrowser(url: string): void {
    const { platform } = process;
    const cmd = platform === 'darwin' ? 'open' : platform === 'win32' ? 'start' : 'xdg-open';
    import('child_process')
      .then(({ execFile }) => {
        execFile(cmd, [url], () => {});
      })
      .catch(() => {});
  }
}
