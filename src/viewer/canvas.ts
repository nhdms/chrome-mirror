type ResizeCallback = (cssWidth: number, cssHeight: number, dpr: number) => void;

export class CanvasManager {
  private canvas: HTMLCanvasElement;
  private container: HTMLElement;
  private worker: Worker | null = null;
  private offscreen: OffscreenCanvas | null = null;
  private remoteWidth = 1920;
  private remoteHeight = 1080;
  private useOffscreen = true;
  private ctx: CanvasRenderingContext2D | null = null;
  private dpr = window.devicePixelRatio || 1;
  private dprMql: MediaQueryList | null = null;
  // Stable DPR handler so we can remove it before re-registering (Task 4 leak fix)
  private dprHandler: (() => void) | null = null;

  // rAF-paced fallback path (Task 3)
  private latestFrame: ArrayBuffer | null = null;
  private decoding = false;
  private rafPending = false;

  // Resize notification (Task 6)
  private resizeCallbacks: ResizeCallback[] = [];
  private resizeDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  // Spinner overlay (Task 8)
  private spinnerEl: HTMLElement | null = null;

  constructor(canvas: HTMLCanvasElement, container?: HTMLElement) {
    this.canvas = canvas;
    this.container = container || canvas.parentElement || document.body;
    this.createSpinner();
    this.setupResize();
  }

  // ---------------------------------------------------------------------------
  // Spinner / loading overlay (Task 8)
  // ---------------------------------------------------------------------------

  private createSpinner(): void {
    const el = document.createElement('div');
    el.className = 'canvas-spinner';
    el.setAttribute('aria-label', 'Connecting...');
    // Insert into canvas parent so it overlays the canvas
    const parent = this.canvas.parentElement;
    if (parent) parent.appendChild(el);
    this.spinnerEl = el;
  }

  showSpinner(): void {
    this.spinnerEl?.classList.add('visible');
  }

  hideSpinner(): void {
    this.spinnerEl?.classList.remove('visible');
  }

  // ---------------------------------------------------------------------------
  // Worker init
  // ---------------------------------------------------------------------------

  initWorker(): Worker | null {
    try {
      this.offscreen = this.canvas.transferControlToOffscreen();
      this.worker = new Worker('worker.js');
      this.worker.postMessage({ type: 'init', canvas: this.offscreen, dpr: this.dpr }, [
        this.offscreen,
      ]);
      this.useOffscreen = true;
      return this.worker;
    } catch {
      this.useOffscreen = false;
      this.ctx = this.canvas.getContext('2d');
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // Fallback render path (Tasks 2+3) — always-keep-newest, rAF-paced
  // ---------------------------------------------------------------------------

  async renderFrame(data: ArrayBuffer): Promise<number> {
    if (this.useOffscreen || !this.ctx) return 0;

    // Always-keep-newest: stash and return immediately; rAF loop picks it up
    this.latestFrame = data;
    if (!this.rafPending && !this.decoding) {
      this.rafPending = true;
      requestAnimationFrame(() => this.doRender());
    }
    return 0; // actual timing reported asynchronously via onRenderComplete callback
  }

  // Callback invoked when the fallback path completes a frame (lets main.ts record decode ms)
  onRenderComplete: ((decodeMs: number) => void) | null = null;

  private async doRender(): Promise<void> {
    this.rafPending = false;
    if (!this.ctx || this.latestFrame === null) return;

    const data = this.latestFrame;
    this.latestFrame = null;
    this.decoding = true;

    const start = performance.now();
    try {
      const blob = new Blob([data], { type: 'image/jpeg' });
      const bitmap = await createImageBitmap(blob);

      const rect = this.canvas.getBoundingClientRect();
      const bufferWidth = Math.round(rect.width * this.dpr);
      const bufferHeight = Math.round(rect.height * this.dpr);

      if (this.canvas.width !== bufferWidth || this.canvas.height !== bufferHeight) {
        this.canvas.width = bufferWidth;
        this.canvas.height = bufferHeight;
      }

      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.ctx.drawImage(bitmap, 0, 0, rect.width, rect.height);
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      bitmap.close();

      const decodeMs = performance.now() - start;
      this.onRenderComplete?.(decodeMs);
    } catch {
      // Corrupt frame — skip
    }

    this.decoding = false;

    // If more frames arrived while decoding, schedule another rAF
    if (this.latestFrame !== null) {
      this.rafPending = true;
      requestAnimationFrame(() => this.doRender());
    }
  }

  // ---------------------------------------------------------------------------
  // Remote size / scale
  // ---------------------------------------------------------------------------

  setRemoteSize(width: number, height: number): void {
    this.remoteWidth = width;
    this.remoteHeight = height;
    this.resize();
  }

  getScale(): { scaleX: number; scaleY: number } {
    const rect = this.canvas.getBoundingClientRect();
    return {
      scaleX: this.remoteWidth / rect.width,
      scaleY: this.remoteHeight / rect.height,
    };
  }

  getOffset(): { offsetX: number; offsetY: number } {
    const rect = this.canvas.getBoundingClientRect();
    return { offsetX: rect.left, offsetY: rect.top };
  }

  // ---------------------------------------------------------------------------
  // Resize notification (Task 6)
  // ---------------------------------------------------------------------------

  onResize(cb: ResizeCallback): void {
    this.resizeCallbacks.push(cb);
  }

  private fireResize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const cssWidth = rect.width;
    const cssHeight = rect.height;
    for (const cb of this.resizeCallbacks) {
      cb(cssWidth, cssHeight, this.dpr);
    }
  }

  // ---------------------------------------------------------------------------
  // Internal resize + DPR watch
  // ---------------------------------------------------------------------------

  private setupResize(): void {
    window.addEventListener('resize', () => this.resize());
    this.watchDpr();

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => this.resize());
      ro.observe(this.container);
    }

    // Initial resize — use rAF to ensure layout is computed
    requestAnimationFrame(() => this.resize());
  }

  // Task 4: Fix DPR-change listener leak — remove old handler before re-registering
  private watchDpr(): void {
    // Remove old listener if any
    if (this.dprMql && this.dprHandler) {
      this.dprMql.removeEventListener('change', this.dprHandler);
    }

    this.dprHandler = () => {
      this.dpr = window.devicePixelRatio || 1;
      this.resize();
      if (this.worker) {
        this.worker.postMessage({ type: 'dpr', dpr: this.dpr });
      }
      // Re-register for the next DPR change (query string changes with DPR)
      this.watchDpr();
    };

    this.dprMql = window.matchMedia(`(resolution: ${this.dpr}dppx)`);
    this.dprMql.addEventListener('change', this.dprHandler);
  }

  notifyResize(): void {
    this.resize();
  }

  private resize(): void {
    const vw = this.container.clientWidth;
    const vh = this.container.clientHeight;
    if (vw === 0 || vh === 0) return;
    const aspect = this.remoteWidth / this.remoteHeight;

    let w: number, h: number;
    if (vw / vh > aspect) {
      h = vh;
      w = vh * aspect;
    } else {
      w = vw;
      h = vw / aspect;
    }

    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;

    if (!this.useOffscreen && this.ctx) {
      const bufferWidth = Math.round(w * this.dpr);
      const bufferHeight = Math.round(h * this.dpr);
      if (this.canvas.width !== bufferWidth || this.canvas.height !== bufferHeight) {
        this.canvas.width = bufferWidth;
        this.canvas.height = bufferHeight;
      }
    }

    // Debounce resize callbacks (Task 6) — 250ms
    if (this.resizeDebounceTimer !== null) {
      clearTimeout(this.resizeDebounceTimer);
    }
    this.resizeDebounceTimer = setTimeout(() => {
      this.resizeDebounceTimer = null;
      this.fireResize();
    }, 250);
  }

  // ---------------------------------------------------------------------------
  // Fullscreen
  // ---------------------------------------------------------------------------

  toggleFullscreen(): void {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  }
}
