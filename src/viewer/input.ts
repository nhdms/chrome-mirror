import type { ViewerConnection } from './connection.js';
import type { CanvasManager } from './canvas.js';
import {
  encodeInput,
  INPUT_KIND_MOUSE_MOVE,
  INPUT_KIND_MOUSE_PRESSED,
  INPUT_KIND_MOUSE_RELEASED,
  INPUT_KIND_WHEEL,
  INPUT_KIND_KEY_DOWN,
  INPUT_KIND_KEY_UP,
} from '../shared/protocol.js';

function getModifiers(e: MouseEvent | KeyboardEvent | WheelEvent | PointerEvent): number {
  let m = 0;
  if (e.altKey) m |= 1;
  if (e.ctrlKey) m |= 2;
  if (e.metaKey) m |= 4;
  if (e.shiftKey) m |= 8;
  return m;
}

function getButton(e: MouseEvent): 'left' | 'middle' | 'right' | 'none' {
  switch (e.button) {
    case 0:
      return 'left';
    case 1:
      return 'middle';
    case 2:
      return 'right';
    default:
      return 'none';
  }
}

export class InputCapture {
  private canvas: HTMLCanvasElement | null = null;
  private connection: ViewerConnection | null = null;
  private canvasManager: CanvasManager | null = null;
  private lastMoveTime = 0;
  private moveThrottleMs = 1000 / 60; // 60 events/s max
  private listeners: Array<
    [EventTarget, string, EventListener, (AddEventListenerOptions | boolean)?]
  > = [];
  private active = false;
  private seq = 0;

  // Task 12: selection rectangle overlay
  private selectionOverlay: HTMLElement | null = null;
  private dragStart: { x: number; y: number } | null = null;

  // Task 15: touch/pointer tracking for two-finger gestures
  private activePointers = new Map<number, { x: number; y: number }>();
  private longPressTimer: ReturnType<typeof setTimeout> | null = null;
  private pinchStartDistance = 0;
  private pinchActive = false;

  init(
    canvas: HTMLCanvasElement,
    connection: ViewerConnection,
    canvasManager: CanvasManager,
  ): void {
    this.canvas = canvas;
    this.connection = connection;
    this.canvasManager = canvasManager;
    this.active = true;

    this.createSelectionOverlay();

    // Mouse/pointer events on canvas
    this.addListener(canvas, 'pointerdown', this.onPointerDown.bind(this));
    this.addListener(canvas, 'pointerup', this.onPointerUp.bind(this));
    this.addListener(canvas, 'pointermove', this.onPointerMove.bind(this));
    this.addListener(canvas, 'wheel', this.onWheel.bind(this), { passive: false });
    this.addListener(canvas, 'contextmenu', (e: Event) => e.preventDefault());

    // Keyboard events on document
    this.addListener(document, 'keydown', this.onKeyDown.bind(this));
    this.addListener(document, 'keyup', this.onKeyUp.bind(this));

    // Make canvas focusable
    canvas.tabIndex = 0;
    canvas.focus();
  }

  private nextSeq(): number {
    return (this.seq = (this.seq + 1) >>> 0);
  }

  private addListener(
    target: EventTarget,
    event: string,
    handler: EventListener,
    options?: AddEventListenerOptions | boolean,
  ): void {
    target.addEventListener(event, handler, options);
    this.listeners.push([target, event, handler, options]);
  }

  private normalizeCoords(e: MouseEvent): { x: number; y: number } {
    const rect = this.canvas!.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) / rect.width,
      y: (e.clientY - rect.top) / rect.height,
    };
  }

  private send(buf: ArrayBuffer): void {
    this.connection?.sendBinary(buf);
  }

  // Task 12: create selection overlay div
  private createSelectionOverlay(): void {
    const existing = document.querySelector('.selection-overlay');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.className = 'selection-overlay';
    overlay.style.display = 'none';
    const parent = this.canvas?.parentElement;
    if (parent) parent.appendChild(overlay);
    this.selectionOverlay = overlay;
  }

  private updateSelectionOverlay(
    start: { x: number; y: number },
    current: { x: number; y: number },
  ): void {
    if (!this.selectionOverlay || !this.canvas) return;
    const rect = this.canvas.getBoundingClientRect();
    const x1 = Math.min(start.x, current.x) - rect.left;
    const y1 = Math.min(start.y, current.y) - rect.top;
    const w = Math.abs(current.x - start.x);
    const h = Math.abs(current.y - start.y);
    const el = this.selectionOverlay;
    el.style.display = 'block';
    el.style.left = `${x1}px`;
    el.style.top = `${y1}px`;
    el.style.width = `${w}px`;
    el.style.height = `${h}px`;
  }

  private hideSelectionOverlay(): void {
    if (this.selectionOverlay) {
      this.selectionOverlay.style.display = 'none';
    }
    this.dragStart = null;
  }

  // Task 15: two-finger scroll helper
  private getTwoPointerMidpoint(): { x: number; y: number } | null {
    if (this.activePointers.size !== 2) return null;
    const pts = [...this.activePointers.values()];
    return {
      x: (pts[0].x + pts[1].x) / 2,
      y: (pts[0].y + pts[1].y) / 2,
    };
  }

  private getTwoPointerDistance(): number {
    if (this.activePointers.size !== 2) return 0;
    const pts = [...this.activePointers.values()];
    const dx = pts[0].x - pts[1].x;
    const dy = pts[0].y - pts[1].y;
    return Math.sqrt(dx * dx + dy * dy);
  }

  private onPointerDown(e: Event): void {
    const me = e as PointerEvent;
    me.preventDefault();
    this.canvas?.setPointerCapture(me.pointerId);
    this.canvas?.focus();

    // Track pointer for gestures (Task 15)
    this.activePointers.set(me.pointerId, { x: me.clientX, y: me.clientY });

    // Task 15: long-press detection for right-click synthesis (single pointer only)
    if (this.activePointers.size === 1 && me.pointerType === 'touch') {
      const startX = me.clientX;
      const startY = me.clientY;
      this.longPressTimer = setTimeout(() => {
        this.longPressTimer = null;
        const { x, y } = this.normalizeCoords(me);
        // Synthesize right-click
        this.send(
          encodeInput({
            kind: INPUT_KIND_MOUSE_PRESSED,
            button: 'right',
            modifiers: 0,
            clickCount: 1,
            x,
            y,
            seq: this.nextSeq(),
          }),
        );
        this.send(
          encodeInput({
            kind: INPUT_KIND_MOUSE_RELEASED,
            button: 'right',
            modifiers: 0,
            x,
            y,
            seq: this.nextSeq(),
          }),
        );
      }, 500);
      // Store start for movement check
      (me as any)._longPressStart = { x: startX, y: startY };
    }

    // Task 15: init pinch distance when second pointer arrives
    if (this.activePointers.size === 2) {
      this.pinchStartDistance = this.getTwoPointerDistance();
      this.pinchActive = true;
      // Cancel long press when second finger appears
      if (this.longPressTimer) {
        clearTimeout(this.longPressTimer);
        this.longPressTimer = null;
      }
      return; // Don't forward mousedown for two-finger gestures
    }

    const { x, y } = this.normalizeCoords(me);

    // Task 12: start selection rect on left button drag
    if (me.button === 0) {
      this.dragStart = { x: me.clientX, y: me.clientY };
    }

    this.send(
      encodeInput({
        kind: INPUT_KIND_MOUSE_PRESSED,
        button: getButton(me),
        modifiers: getModifiers(me),
        clickCount: me.detail || 1,
        x,
        y,
        seq: this.nextSeq(),
      }),
    );
  }

  private onPointerUp(e: Event): void {
    const me = e as PointerEvent;
    me.preventDefault();

    // Clear long press timer
    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }

    // Task 15: pinch end — reset canvas scale
    if (this.pinchActive && this.activePointers.size <= 2) {
      this.pinchActive = false;
      if (this.canvas) {
        this.canvas.style.transform = '';
      }
    }

    this.activePointers.delete(me.pointerId);

    // Task 12: hide selection overlay on mouseup
    this.hideSelectionOverlay();

    if (this.activePointers.size >= 2) return; // Still multi-touch

    const { x, y } = this.normalizeCoords(me);
    this.send(
      encodeInput({
        kind: INPUT_KIND_MOUSE_RELEASED,
        button: getButton(me),
        modifiers: getModifiers(me),
        x,
        y,
        seq: this.nextSeq(),
      }),
    );
  }

  private onPointerMove(e: Event): void {
    const me = e as PointerEvent;
    me.preventDefault();

    const prev = this.activePointers.get(me.pointerId);
    this.activePointers.set(me.pointerId, { x: me.clientX, y: me.clientY });

    // Cancel long press on movement > 10px
    if (this.longPressTimer && prev) {
      const dx = me.clientX - prev.x;
      const dy = me.clientY - prev.y;
      if (Math.sqrt(dx * dx + dy * dy) > 10) {
        clearTimeout(this.longPressTimer);
        this.longPressTimer = null;
      }
    }

    // Task 15: two-finger scroll
    if (this.activePointers.size === 2 && !this.pinchActive) {
      if (prev) {
        const mid = this.getTwoPointerMidpoint();
        if (mid && this.canvas) {
          const rect = this.canvas.getBoundingClientRect();
          const nx = (mid.x - rect.left) / rect.width;
          const ny = (mid.y - rect.top) / rect.height;
          const dy = me.clientY - prev.y;
          this.send(
            encodeInput({
              kind: INPUT_KIND_WHEEL,
              modifiers: 0,
              x: nx,
              y: ny,
              deltaX: 0,
              deltaY: -dy * 3,
              seq: this.nextSeq(),
            }),
          );
        }
      }
      return;
    }

    // Task 15: pinch — adjust local CSS scale (cosmetic only, no server forward)
    if (this.pinchActive && this.activePointers.size === 2) {
      const dist = this.getTwoPointerDistance();
      if (this.pinchStartDistance > 0 && this.canvas) {
        const scale = Math.max(0.5, Math.min(3, dist / this.pinchStartDistance));
        this.canvas.style.transform = `scale(${scale})`;
      }
      return;
    }

    // Task 12: update selection overlay during left-button drag
    if (this.dragStart && me.buttons === 1) {
      this.updateSelectionOverlay(this.dragStart, { x: me.clientX, y: me.clientY });
    }

    // Throttle to 60 Hz
    const now = performance.now();
    if (now - this.lastMoveTime < this.moveThrottleMs) return;
    this.lastMoveTime = now;

    const { x, y } = this.normalizeCoords(me);
    this.send(
      encodeInput({
        kind: INPUT_KIND_MOUSE_MOVE,
        modifiers: getModifiers(me),
        x,
        y,
        seq: this.nextSeq(),
      }),
    );
  }

  private onWheel(e: Event): void {
    const we = e as WheelEvent;
    we.preventDefault();
    const { x, y } = this.normalizeCoords(we);
    this.send(
      encodeInput({
        kind: INPUT_KIND_WHEEL,
        modifiers: getModifiers(we),
        x,
        y,
        deltaX: we.deltaX,
        deltaY: we.deltaY,
        seq: this.nextSeq(),
      }),
    );
  }

  private onKeyDown(e: Event): void {
    const ke = e as KeyboardEvent;
    if (document.activeElement !== this.canvas) return;

    // Allow copy, paste, select all to work as normal browser shortcuts
    if ((ke.ctrlKey || ke.metaKey) && (ke.key === 'c' || ke.key === 'v' || ke.key === 'a')) {
      return;
    }

    ke.preventDefault();
    this.send(
      encodeInput({
        kind: INPUT_KIND_KEY_DOWN,
        modifiers: getModifiers(ke),
        key: ke.key,
        code: ke.code,
        text: ke.key.length === 1 ? ke.key : undefined,
        seq: this.nextSeq(),
      }),
    );
  }

  private onKeyUp(e: Event): void {
    const ke = e as KeyboardEvent;
    if (document.activeElement !== this.canvas) return;

    // Allow copy, paste, select all
    if ((ke.ctrlKey || ke.metaKey) && (ke.key === 'c' || ke.key === 'v' || ke.key === 'a')) {
      return;
    }

    ke.preventDefault();
    this.send(
      encodeInput({
        kind: INPUT_KIND_KEY_UP,
        modifiers: getModifiers(ke),
        key: ke.key,
        code: ke.code,
        seq: this.nextSeq(),
      }),
    );
  }

  destroy(): void {
    this.active = false;
    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
    for (const [target, event, handler, options] of this.listeners) {
      target.removeEventListener(
        event,
        handler,
        options as EventListenerOptions | boolean | undefined,
      );
    }
    this.listeners = [];
    this.activePointers.clear();
    this.selectionOverlay?.remove();
    this.selectionOverlay = null;
  }

  get enabled(): boolean {
    return this.active;
  }

  setEnabled(enabled: boolean): void {
    if (enabled && !this.active && this.canvas && this.connection && this.canvasManager) {
      this.init(this.canvas, this.connection, this.canvasManager);
    } else if (!enabled && this.active) {
      this.destroy();
    }
  }
}
