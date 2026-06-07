import type { ViewerConnection } from './connection.js';
import type { InputCapture } from './input.js';
import type { CanvasManager } from './canvas.js';
import type { StatsOverlay } from './ui.js';
import type { TabInfo } from '../shared/protocol.js';

// Task 13: max stored sidebar blocks
const MAX_SIDEBAR_BLOCKS = 10;
// Task 13: long-text threshold
const LONG_TEXT_THRESHOLD = 50000;

/** Generic SVG icon for chrome:// and other non-http URLs */
const GENERIC_FAVICON_SVG =
  'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="none" stroke="%23888" stroke-width="1.5"/><path d="M8 2a9 9 0 014 6 9 9 0 01-4 6 9 9 0 01-4-6 9 9 0 014-6z" fill="none" stroke="%23888" stroke-width="1.2"/><path d="M2 8h12" stroke="%23888" stroke-width="1.2"/></svg>';

function getFaviconUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return `https://www.google.com/s2/favicons?domain=${parsed.hostname}&sz=16`;
    }
  } catch {
    // ignore parse errors
  }
  return GENERIC_FAVICON_SVG;
}

class TabStrip {
  private container: HTMLElement | null;
  private connection: ViewerConnection;
  private sendControl: (action: string, data?: Record<string, unknown>) => Promise<string>;

  constructor(
    connection: ViewerConnection,
    sendControl: (action: string, data?: Record<string, unknown>) => Promise<string>,
  ) {
    this.connection = connection;
    this.sendControl = sendControl;
    this.container = document.getElementById('tab-strip');

    this.connection.on('control:event', (msg: any) => {
      if (msg.event === 'tabsChanged' && Array.isArray(msg.tabs)) {
        this.render(msg.tabs as TabInfo[]);
      }
    });

    // TabStrip loads lazily, so the initial tabsChanged from viewer:connected
    // has already been replayed before this subscriber existed. Pull current
    // tabs explicitly to populate on mount.
    this.sendControl('getTabs')
      .then((data) => {
        try {
          const tabs = JSON.parse(data) as TabInfo[];
          if (Array.isArray(tabs) && tabs.length > 0) this.render(tabs);
        } catch {
          /* ignore */
        }
      })
      .catch(() => {});
  }

  /** Cache of rendered tab elements, keyed by target id. */
  private items = new Map<string, HTMLElement>();
  private newBtn: HTMLElement | null = null;

  private render(tabs: TabInfo[]): void {
    if (!this.container) return;

    // Ensure the "+" button exists once, at the end of the strip.
    if (!this.newBtn) {
      const btn = document.createElement('button');
      btn.className = 'tab-new-btn';
      btn.title = 'New tab';
      btn.textContent = '+';
      btn.addEventListener('click', () => {
        this.sendControl('newTab', {}).catch(() => {});
      });
      this.container.appendChild(btn);
      this.newBtn = btn;
    }

    const incoming = new Set(tabs.map((t) => t.id));

    // Remove tabs no longer present
    for (const [id, el] of this.items) {
      if (!incoming.has(id)) {
        el.remove();
        this.items.delete(id);
      }
    }

    // Upsert + ensure correct order
    let prev: HTMLElement | null = null;
    for (const tab of tabs) {
      let el = this.items.get(tab.id);
      if (!el) {
        el = this.createItem(tab);
        this.items.set(tab.id, el);
      }
      this.updateItem(el, tab);

      // Place el after `prev` (or as first child if prev is null)
      const target = prev ? prev.nextSibling : this.container.firstChild;
      if (el !== target) {
        this.container.insertBefore(el, target);
      }
      prev = el;
    }

    // Keep "+" at the tail
    if (this.newBtn && this.newBtn !== this.container.lastChild) {
      this.container.appendChild(this.newBtn);
    }
  }

  private createItem(tab: TabInfo): HTMLElement {
    const item = document.createElement('div');
    item.dataset.tabId = tab.id;

    const favicon = document.createElement('img');
    favicon.className = 'tab-favicon';
    favicon.onerror = () => {
      favicon.src = GENERIC_FAVICON_SVG;
    };
    item.appendChild(favicon);

    const title = document.createElement('span');
    title.className = 'tab-title';
    item.appendChild(title);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'tab-close';
    closeBtn.title = 'Close tab';
    closeBtn.innerHTML =
      '<svg width="10" height="10" viewBox="0 0 10 10" fill="none"><path d="M2 2l6 6M8 2l-6 6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.sendControl('closeTab', { targetId: tab.id }).catch(() => {});
    });
    item.appendChild(closeBtn);

    item.addEventListener('click', () => {
      this.sendControl('selectTab', { targetId: tab.id }).catch(() => {});
    });

    return item;
  }

  private updateItem(el: HTMLElement, tab: TabInfo): void {
    el.className = 'tab-item' + (tab.active ? ' active' : '');
    el.title = tab.title || tab.url;

    const favicon = el.querySelector('.tab-favicon') as HTMLImageElement | null;
    const newFavicon = getFaviconUrl(tab.url);
    if (favicon && favicon.dataset.src !== newFavicon) {
      favicon.src = newFavicon;
      favicon.dataset.src = newFavicon;
    }

    const title = el.querySelector('.tab-title') as HTMLElement | null;
    const newTitle = tab.title || tab.url || 'New Tab';
    if (title && title.textContent !== newTitle) {
      title.textContent = newTitle;
    }
  }
}

export class Toolbar {
  private connection: ViewerConnection;
  private inputCapture: InputCapture | null = null;
  private canvasManager: CanvasManager | null = null;
  private statsOverlay: StatsOverlay | null = null;
  private pendingRequests = new Map<string, (data: string) => void>();
  private sidebarVisible = false;
  private viewOnly = false;
  private currentUrl = '';

  // Task 9: latency dot element
  private latencyDot: HTMLElement | null = null;

  // Issue 2: CDP status indicator
  private cdpStatusEl: HTMLElement | null = null;

  // Issue 3: settings modal
  private settingsModalOverlay: HTMLElement | null = null;
  private settingsHostInput: HTMLInputElement | null = null;

  constructor(connection: ViewerConnection) {
    this.connection = connection;
    this.setupButtons();
    this.setupResponseHandler();
    this.setupAddressBar();
    this.setupControlEventHandler();
    this.setupKeyboardShortcuts();
    this.createLatencyDot();
    this.createSettingsModal();

    // Tab strip — uses sendControl bound to this toolbar's pending-request map
    new TabStrip(connection, (action, data) => this.sendControl(action, data));

    // Task 7: single initial fetch on connect (no polling interval)
    this.connection.on('stateChange', (state: string) => {
      if (state === 'connected') {
        setTimeout(() => this.fetchPageInfo(), 500);
      }
    });
  }

  setInputCapture(inputCapture: InputCapture): void {
    this.inputCapture = inputCapture;
  }

  setCanvasManager(canvasManager: CanvasManager): void {
    this.canvasManager = canvasManager;
  }

  setStatsOverlay(overlay: StatsOverlay): void {
    this.statsOverlay = overlay;
  }

  // Task 9: latency indicator
  private createLatencyDot(): void {
    const titleBar = document.querySelector('.title-bar');
    if (!titleBar) return;
    const dot = document.createElement('span');
    dot.id = 'latency-dot';
    dot.className = 'latency-dot';
    dot.title = 'RTT latency';
    titleBar.appendChild(dot);
    this.latencyDot = dot;
  }

  updateLatency(rttMs: number): void {
    if (!this.latencyDot) return;
    this.latencyDot.classList.remove('latency-green', 'latency-amber', 'latency-red');
    if (rttMs < 100) {
      this.latencyDot.classList.add('latency-green');
    } else if (rttMs < 250) {
      this.latencyDot.classList.add('latency-amber');
    } else {
      this.latencyDot.classList.add('latency-red');
    }
    this.latencyDot.title = `RTT: ${Math.round(rttMs)}ms`;
  }

  // Task 7: consume server-pushed control events
  private setupControlEventHandler(): void {
    this.connection.on('control:event', (msg: any) => {
      if (msg.event === 'urlChanged' && msg.url !== undefined) {
        this.updateAddressBar(msg.url as string);
      } else if (msg.event === 'titleChanged' && msg.title !== undefined) {
        const titleEl = document.getElementById('page-title');
        if (titleEl) titleEl.textContent = msg.title as string;
        document.title = `${msg.title} - Chrome Mirror`;
      } else if (msg.event === 'cursorChanged' && msg.cursor !== undefined) {
        this.applyCursor(msg.cursor as string);
      } else if (msg.event === 'cdpStatus') {
        this.updateCdpStatus(
          msg.status as 'connected' | 'reconnecting' | 'disconnected',
          msg.host as string | undefined,
          msg.port as number | undefined,
          msg.wsUrl as string | undefined,
        );
      }
    });
  }

  // Issue 2: Update the CDP status dot
  private _lastCdpStatus: string = '';
  private updateCdpStatus(
    status: 'connected' | 'reconnecting' | 'disconnected',
    host?: string,
    port?: number,
    wsUrl?: string,
  ): void {
    const el = this.cdpStatusEl ?? document.getElementById('cdp-status');
    if (!el) return;
    this.cdpStatusEl = el;

    el.classList.remove('cdp-connected', 'cdp-reconnecting', 'cdp-disconnected');
    el.classList.add(`cdp-${status}`);

    const textEl = el.querySelector('.cdp-status-text');
    if (textEl) {
      textEl.textContent = 'CDP';
    }

    const endpoint = wsUrl ? wsUrl : (host && port ? `${host}:${port}` : host ?? '');
    const labels: Record<string, string> = {
      connected: `CDP connected${endpoint ? ': ' + endpoint : ''}`,
      reconnecting: `CDP reconnecting${endpoint ? ' to ' + endpoint : ''}...`,
      disconnected: `CDP disconnected`,
    };
    el.title = labels[status] ?? 'CDP';

    // Show a toast when reconnect succeeds (transition from non-connected → connected)
    if (status === 'connected' && this._lastCdpStatus !== 'connected') {
      this.showToast(`Connected to ${endpoint || 'CDP'}`);
    } else if (status === 'disconnected' && this._lastCdpStatus === 'reconnecting') {
      this.showToast('CDP connection failed');
    }
    this._lastCdpStatus = status;
  }

  // Issue 3: Build the settings modal and wire it up
  private createSettingsModal(): void {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay hidden';
    overlay.id = 'settings-modal-overlay';

    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'CDP Settings');

    modal.innerHTML = `
      <div class="modal-title">CDP Settings</div>
      <div class="modal-field">
        <label class="modal-label" for="settings-host-input">CDP Host</label>
        <input id="settings-host-input" class="modal-input" type="text" placeholder="localhost:9222 or ws://host:port?token=xxx" spellcheck="false" autocomplete="off" />
        <span class="modal-hint">Format: host, host:port, or ws://host:port[?token=…] (e.g. ws://localhost:3003?token=abc)</span>
      </div>
      <div id="settings-current-host" class="modal-hint" style="display:none"></div>
      <div class="modal-actions">
        <button id="settings-cancel-btn" class="modal-btn modal-btn-secondary">Cancel</button>
        <button id="settings-connect-btn" class="modal-btn modal-btn-primary">Connect</button>
      </div>
    `;

    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    this.settingsModalOverlay = overlay;
    this.settingsHostInput = modal.querySelector('#settings-host-input');

    // Close on overlay background click
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) this.closeSettingsModal();
    });

    // Cancel button
    modal.querySelector('#settings-cancel-btn')?.addEventListener('click', () => {
      this.closeSettingsModal();
    });

    // Connect button
    modal.querySelector('#settings-connect-btn')?.addEventListener('click', () => {
      this.submitCdpHostChange();
    });

    // Enter key in input
    this.settingsHostInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.submitCdpHostChange();
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        this.closeSettingsModal();
      }
      e.stopPropagation();
    });
  }

  private openSettingsModal(): void {
    if (!this.settingsModalOverlay) return;
    this.settingsModalOverlay.classList.remove('hidden');
    this.settingsHostInput?.focus();

    // Subscribe once to next cdpStatus to update the "currently connected" hint
    const onCdpStatus = (msg: any) => {
      if (msg.event === 'cdpStatus') {
        const el = this.settingsModalOverlay?.querySelector('#settings-current-host') as HTMLElement | null;
        if (el) {
          if (msg.wsUrl) {
            el.textContent = `Currently connected to: ${msg.wsUrl}`;
            el.style.display = '';
          } else if (msg.host) {
            el.textContent = `Currently connected to: ${msg.host}:${msg.port ?? ''}`;
            el.style.display = '';
          }
        }
      }
    };
    this.connection.on('control:event', onCdpStatus);
  }

  private closeSettingsModal(): void {
    if (!this.settingsModalOverlay) return;
    this.settingsModalOverlay.classList.add('hidden');
    if (this.settingsHostInput) this.settingsHostInput.value = '';
  }

  private submitCdpHostChange(): void {
    const host = this.settingsHostInput?.value.trim();
    if (!host) return;
    this.closeSettingsModal();
    this.showToast(`Reconnecting to ${host}...`);
    this.sendControl('setCdpHost', { host })
      .then((result) => {
        if (result.startsWith('error:')) {
          this.showToast(`Failed: ${result.replace('error: ', '')}`);
        }
        // Success toast will arrive via cdpStatus event
      })
      .catch(() => {
        this.showToast('Connection failed');
      });
  }

  // Task 11: whitelist-sanitized cursor pass-through
  private readonly ALLOWED_CURSORS = new Set([
    'default',
    'pointer',
    'text',
    'wait',
    'progress',
    'crosshair',
    'move',
    'grab',
    'grabbing',
    'ew-resize',
    'ns-resize',
    'nesw-resize',
    'nwse-resize',
    'not-allowed',
    'help',
    'zoom-in',
    'zoom-out',
    'all-scroll',
    'col-resize',
    'row-resize',
  ]);

  private applyCursor(cursor: string): void {
    const canvas = document.getElementById('mirror-canvas') as HTMLCanvasElement | null;
    if (!canvas) return;
    canvas.style.cursor = this.ALLOWED_CURSORS.has(cursor) ? cursor : 'default';
  }

  // Task 10: keyboard shortcuts (capture phase, before InputCapture forwards)
  private setupKeyboardShortcuts(): void {
    document.addEventListener(
      'keydown',
      (e: KeyboardEvent) => {
        const isMod = e.ctrlKey || e.metaKey;

        // Ctrl/Cmd+L → focus address bar
        if (isMod && e.key === 'l') {
          e.preventDefault();
          e.stopPropagation();
          const input = document.getElementById('address-input') as HTMLInputElement;
          input?.focus();
          return;
        }

        // Ctrl/Cmd+B → toggle sidebar
        if (isMod && e.key === 'b') {
          e.preventDefault();
          e.stopPropagation();
          this.toggleSidebar();
          return;
        }

        // F11 → toggle fullscreen
        if (e.key === 'F11') {
          e.preventDefault();
          e.stopPropagation();
          this.canvasManager?.toggleFullscreen();
          return;
        }

        // Esc — close settings modal if open; blur address bar if focused; else exit fullscreen
        if (e.key === 'Escape') {
          if (
            this.settingsModalOverlay &&
            !this.settingsModalOverlay.classList.contains('hidden')
          ) {
            e.preventDefault();
            e.stopPropagation();
            this.closeSettingsModal();
            return;
          }
          const input = document.getElementById('address-input') as HTMLInputElement;
          if (document.activeElement === input) {
            e.preventDefault();
            e.stopPropagation();
            input.value = this.currentUrl;
            input.blur();
            return;
          }
          if (document.fullscreenElement) {
            e.preventDefault();
            e.stopPropagation();
            document.exitFullscreen().catch(() => {});
            return;
          }
        }

        // ? → toggle stats overlay
        if (e.key === '?' && !isMod) {
          e.preventDefault();
          e.stopPropagation();
          this.statsOverlay?.toggle();
          return;
        }
      },
      true /* capture phase */,
    );
  }

  private setupButtons(): void {
    // Navigation
    document
      .getElementById('btn-refresh')
      ?.addEventListener('click', () => this.navigate('refresh'));
    document.getElementById('btn-back')?.addEventListener('click', () => this.navigate('goBack'));
    document
      .getElementById('btn-forward')
      ?.addEventListener('click', () => this.navigate('goForward'));

    // Zoom
    document.getElementById('btn-zoom-in')?.addEventListener('click', () => this.zoom('zoomIn'));
    document.getElementById('btn-zoom-out')?.addEventListener('click', () => this.zoom('zoomOut'));
    document.getElementById('zoom-level')?.addEventListener('click', () => this.zoom('zoomReset'));

    // Copy
    document.getElementById('btn-copy-page')?.addEventListener('click', () => this.copyPageText());
    document
      .getElementById('btn-copy-selection')
      ?.addEventListener('click', () => this.copySelectedText());

    // View-only
    document
      .getElementById('btn-view-only')
      ?.addEventListener('click', () => this.toggleViewOnly());

    // Sidebar
    document.getElementById('btn-sidebar')?.addEventListener('click', () => this.toggleSidebar());
    document
      .getElementById('btn-sidebar-close')
      ?.addEventListener('click', () => this.toggleSidebar());
    document
      .getElementById('btn-sidebar-refresh')
      ?.addEventListener('click', () => this.refreshSidebarText());
    document
      .getElementById('btn-sidebar-copy')
      ?.addEventListener('click', () => this.copySidebarText());
    document
      .getElementById('btn-sidebar-clear')
      ?.addEventListener('click', () => this.clearSidebar());

    // Fullscreen
    document.getElementById('btn-fullscreen')?.addEventListener('click', () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(() => {});
      } else {
        document.exitFullscreen().catch(() => {});
      }
    });

    // DevTools — request a frontend URL from the server and open it
    document.getElementById('btn-devtools')?.addEventListener('click', async () => {
      try {
        const url = await this.sendControl('openDevtools');
        if (url) {
          window.open(url, '_blank', 'noopener');
        } else {
          alert('DevTools unavailable: the CDP host has no HTTP discovery endpoint reachable from this browser.');
        }
      } catch (err) {
        alert(`Failed to open DevTools: ${(err as Error).message}`);
      }
    });

    // Settings (Issue 3)
    document.getElementById('btn-settings')?.addEventListener('click', () => {
      this.openSettingsModal();
    });
  }

  private setupAddressBar(): void {
    const input = document.getElementById('address-input') as HTMLInputElement;
    if (!input) return;

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const url = input.value.trim();
        if (url) {
          this.navigateToUrl(url);
          input.blur();
        }
      }
      if (e.key === 'Escape') {
        input.value = this.currentUrl;
        input.blur();
      }
      // Stop propagation so keyboard input doesn't go to remote
      e.stopPropagation();
    });

    // Select all on focus
    input.addEventListener('focus', () => {
      setTimeout(() => input.select(), 0);
    });
  }

  private async navigateToUrl(url: string): Promise<void> {
    try {
      const result = await this.sendControl('navigate', url);
      if (result) {
        this.updateAddressBar(result);
      }
    } catch {
      this.showToast('Navigation failed');
    }
  }

  private async fetchPageInfo(): Promise<void> {
    try {
      const [url, title] = await Promise.all([
        this.sendControl('getUrl'),
        this.sendControl('getTitle'),
      ]);

      if (url && url !== this.currentUrl) {
        this.updateAddressBar(url);
      }

      if (title) {
        const titleEl = document.getElementById('page-title');
        if (titleEl) titleEl.textContent = title;
        document.title = `${title} - Chrome Mirror`;
      }
    } catch {
      // Silently fail
    }
  }

  private updateAddressBar(url: string): void {
    this.currentUrl = url;
    const input = document.getElementById('address-input') as HTMLInputElement;
    if (input && document.activeElement !== input) {
      input.value = url;
    }
  }

  private setupResponseHandler(): void {
    this.connection.on('control:response', (msg: any) => {
      const resolve = this.pendingRequests.get(msg.requestId);
      if (resolve) {
        this.pendingRequests.delete(msg.requestId);
        resolve(msg.data || msg.error || '');
      }
    });
  }

  private sendControl(action: string, data?: string | Record<string, unknown>): Promise<string> {
    return new Promise((resolve) => {
      const requestId = crypto.randomUUID();
      this.pendingRequests.set(requestId, resolve);
      const msg: any = { type: 'control', action, requestId };
      if (data !== undefined) msg.data = data;
      this.connection.send(msg);

      setTimeout(() => {
        if (this.pendingRequests.has(requestId)) {
          this.pendingRequests.delete(requestId);
          resolve('');
        }
      }, 5000);
    });
  }

  // --- Copy ---

  private async copyPageText(): Promise<void> {
    const btn = document.getElementById('btn-copy-page');
    if (!btn) return;
    btn.classList.add('loading');
    try {
      const text = await this.sendControl('getText');
      if (text) {
        await navigator.clipboard.writeText(text);
        this.showToast('Page text copied!');
      } else {
        this.showToast('No text found');
      }
    } catch {
      this.showToast('Copy failed');
    } finally {
      btn.classList.remove('loading');
    }
  }

  private async copySelectedText(): Promise<void> {
    const btn = document.getElementById('btn-copy-selection');
    if (!btn) return;
    btn.classList.add('loading');
    try {
      const text = await this.sendControl('getSelectedText');
      if (text) {
        await navigator.clipboard.writeText(text);
        this.showToast('Selection copied!');
      } else {
        this.showToast('No text selected');
      }
    } catch {
      this.showToast('Copy failed');
    } finally {
      btn.classList.remove('loading');
    }
  }

  // --- Navigation ---

  private async navigate(action: 'refresh' | 'goBack' | 'goForward'): Promise<void> {
    try {
      await this.sendControl(action);
    } catch {
      /* silent */
    }
  }

  // --- Zoom ---

  private async zoom(action: 'zoomIn' | 'zoomOut' | 'zoomReset'): Promise<void> {
    try {
      const level = await this.sendControl(action);
      const zoomEl = document.getElementById('zoom-level');
      if (zoomEl && level) {
        zoomEl.textContent = Math.round(parseFloat(level) * 100) + '%';
      }
    } catch {
      /* silent */
    }
  }

  // --- View-only ---

  private toggleViewOnly(): void {
    this.viewOnly = !this.viewOnly;
    const btn = document.getElementById('btn-view-only');
    if (this.viewOnly) {
      btn?.classList.add('active');
      this.inputCapture?.setEnabled(false);
      this.showToast('View-only mode');
    } else {
      btn?.classList.remove('active');
      this.inputCapture?.setEnabled(true);
      this.showToast('Interactive mode');
    }
  }

  // --- Sidebar ---

  toggleSidebar(): void {
    this.sidebarVisible = !this.sidebarVisible;
    const sidebar = document.getElementById('sidebar');
    if (this.sidebarVisible) {
      sidebar?.classList.remove('hidden');
      this.refreshSidebarText();
    } else {
      sidebar?.classList.add('hidden');
    }
    setTimeout(() => this.canvasManager?.notifyResize(), 310);
  }

  // Task 13: virtualized sidebar — use <pre> for long text, limit to 10 blocks, defer with rIC
  private async refreshSidebarText(): Promise<void> {
    const content = document.getElementById('sidebar-content');
    if (!content) return;

    const loadingEl = document.createElement('div');
    loadingEl.className = 'sidebar-loading';
    loadingEl.textContent = 'Fetching text...';
    content.appendChild(loadingEl);
    content.scrollTop = content.scrollHeight;

    try {
      const text = await this.sendControl('getText');
      loadingEl.remove();
      if (text) {
        const placeholder = content.querySelector('.sidebar-placeholder');
        if (placeholder) placeholder.remove();

        const createBlock = () => {
          const block = document.createElement('div');
          block.className = 'sidebar-text-block';

          const timestamp = document.createElement('div');
          timestamp.className = 'sidebar-timestamp';
          timestamp.textContent = new Date().toLocaleTimeString();
          block.appendChild(timestamp);

          if (text.length > LONG_TEXT_THRESHOLD) {
            const textEl = document.createElement('pre');
            textEl.className = 'sidebar-text sidebar-text-long';
            textEl.textContent = text;
            block.appendChild(textEl);
          } else {
            const textEl = document.createElement('div');
            textEl.className = 'sidebar-text';
            textEl.textContent = text;
            block.appendChild(textEl);
          }

          content.appendChild(block);
          content.scrollTop = content.scrollHeight;

          // Prune oldest blocks if over limit
          const blocks = content.querySelectorAll('.sidebar-text-block');
          if (blocks.length > MAX_SIDEBAR_BLOCKS) {
            for (let i = 0; i <= blocks.length - MAX_SIDEBAR_BLOCKS - 1; i++) {
              blocks[i]?.remove();
            }
          }
        };

        if (typeof requestIdleCallback !== 'undefined') {
          requestIdleCallback(createBlock);
        } else {
          createBlock();
        }
      }
    } catch {
      loadingEl.textContent = 'Failed to load';
      setTimeout(() => loadingEl.remove(), 2000);
    }
  }

  private clearSidebar(): void {
    const content = document.getElementById('sidebar-content');
    if (content) {
      content.innerHTML = '<p class="sidebar-placeholder">Click refresh to load page text</p>';
    }
  }

  private async copySidebarText(): Promise<void> {
    const content = document.getElementById('sidebar-content');
    if (!content?.textContent) return;
    try {
      await navigator.clipboard.writeText(content.textContent);
      this.showToast('Text copied!');
    } catch {
      this.showToast('Copy failed');
    }
  }

  // --- Toast ---

  private showToast(message: string): void {
    const existing = document.querySelector('.toolbar-toast');
    if (existing) existing.remove();
    const toast = document.createElement('div');
    toast.className = 'toolbar-toast';
    toast.textContent = message;
    document.body.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('show'));
    setTimeout(() => {
      toast.classList.remove('show');
      setTimeout(() => toast.remove(), 300);
    }, 2000);
  }
}
