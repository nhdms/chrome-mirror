import { EventEmitter } from 'events';
import {
  MessageType,
  type MouseInputMessage,
  type KeyboardInputMessage,
  type ScrollInputMessage,
  decodeInput,
  inputButtonName,
  INPUT_KIND_MOUSE_MOVE,
  INPUT_KIND_MOUSE_PRESSED,
  INPUT_KIND_MOUSE_RELEASED,
  INPUT_KIND_WHEEL,
  INPUT_KIND_KEY_DOWN,
  INPUT_KIND_KEY_UP,
  type ParsedInput,
} from '../../shared/protocol.js';

export interface InputEvent {
  viewerId: string;
  message: MouseInputMessage | KeyboardInputMessage | ScrollInputMessage;
}

// Warn once if a JSON input message arrives (legacy path no longer supported).
let _warnedJsonInput = false;

/** Coalesces mouse-move events: keeps only the latest per viewer. */
class InputCoalescer {
  private pending = new Map<string, { viewerId: string; message: MouseInputMessage }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private onFlush: (viewerId: string, message: MouseInputMessage) => void;

  constructor(onFlush: (viewerId: string, message: MouseInputMessage) => void) {
    this.onFlush = onFlush;
    this.timer = setInterval(() => this.flushAll(), 16);
    // Don't keep the Node.js process alive just for coalescing.
    if (this.timer.unref) this.timer.unref();
  }

  /** Queue or replace the pending move for a viewer. */
  enqueue(viewerId: string, message: MouseInputMessage): void {
    this.pending.set(viewerId, { viewerId, message });
  }

  /** Flush any pending move for a specific viewer and return it. */
  flushViewer(viewerId: string): void {
    const entry = this.pending.get(viewerId);
    if (entry) {
      this.pending.delete(viewerId);
      this.onFlush(entry.viewerId, entry.message);
    }
  }

  /** Drop all pending moves for a viewer (on disconnect). */
  dropViewer(viewerId: string): void {
    this.pending.delete(viewerId);
  }

  /** Flush all pending moves (called by the interval timer). */
  private flushAll(): void {
    for (const [viewerId, entry] of this.pending) {
      this.pending.delete(viewerId);
      this.onFlush(entry.viewerId, entry.message);
    }
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.pending.clear();
  }
}

export class InputRouter extends EventEmitter {
  private coalescer: InputCoalescer;

  constructor() {
    super();
    this.coalescer = new InputCoalescer((viewerId, message) => {
      this.emit('mouse', { viewerId, message } as InputEvent);
    });
  }

  /** Handle a binary (ArrayBuffer | Buffer) input message from a viewer. */
  handleBinary(viewerId: string, data: ArrayBuffer | Buffer): void {
    // Buffer.buffer may be a SharedArrayBuffer; copy into a plain ArrayBuffer.
    const ab: ArrayBuffer = Buffer.isBuffer(data)
      ? (data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer)
      : (data as ArrayBuffer);

    const parsed = decodeInput(ab);
    if (!parsed) return;

    this.routeParsed(viewerId, parsed);
  }

  /** Handle a text (JSON) message — only CONTROL traffic; input kinds are rejected. */
  handleMessage(viewerId: string, data: string): void {
    try {
      const message = JSON.parse(data);
      if (!message || !message.type) return;

      const t: string = message.type as string;

      // Binary-only input kinds: warn once and drop.
      if (
        t === MessageType.INPUT_MOUSE ||
        t === MessageType.INPUT_KEYBOARD ||
        t === MessageType.INPUT_SCROLL
      ) {
        if (!_warnedJsonInput) {
          _warnedJsonInput = true;
          console.warn(
            '[InputRouter] received JSON input message — binary format required; ignoring',
          );
        }
        return;
      }

      if (t === 'control' || t === MessageType.CONTROL) {
        this.emit('control', { viewerId, message });
        return;
      }

      // Unknown text message — ignore.
    } catch {
      // Malformed JSON — discard.
    }
  }

  /** Call when a viewer disconnects to drop any pending coalesced move. */
  dropViewer(viewerId: string): void {
    this.coalescer.dropViewer(viewerId);
  }

  /** Stop the coalescer timer. Must be called on server shutdown. */
  stop(): void {
    this.coalescer.stop();
  }

  private routeParsed(viewerId: string, parsed: ParsedInput): void {
    switch (parsed.kind) {
      case INPUT_KIND_MOUSE_MOVE: {
        const msg: MouseInputMessage = {
          type: MessageType.INPUT_MOUSE,
          event: 'mouseMoved',
          x: parsed.x,
          y: parsed.y,
          button: inputButtonName(parsed.button),
          modifiers: parsed.modifiers,
        };
        this.coalescer.enqueue(viewerId, msg);
        break;
      }

      case INPUT_KIND_MOUSE_PRESSED: {
        // Flush any pending move first (preserve causal order).
        this.coalescer.flushViewer(viewerId);
        const msg: MouseInputMessage = {
          type: MessageType.INPUT_MOUSE,
          event: 'mousePressed',
          x: parsed.x,
          y: parsed.y,
          button: inputButtonName(parsed.button),
          modifiers: parsed.modifiers,
          clickCount: parsed.clickCount,
        };
        this.emit('mouse', { viewerId, message: msg } as InputEvent);
        break;
      }

      case INPUT_KIND_MOUSE_RELEASED: {
        this.coalescer.flushViewer(viewerId);
        const msg: MouseInputMessage = {
          type: MessageType.INPUT_MOUSE,
          event: 'mouseReleased',
          x: parsed.x,
          y: parsed.y,
          button: inputButtonName(parsed.button),
          modifiers: parsed.modifiers,
        };
        this.emit('mouse', { viewerId, message: msg } as InputEvent);
        break;
      }

      case INPUT_KIND_WHEEL: {
        this.coalescer.flushViewer(viewerId);
        const msg: ScrollInputMessage = {
          type: MessageType.INPUT_SCROLL,
          x: parsed.x,
          y: parsed.y,
          deltaX: parsed.deltaX,
          deltaY: parsed.deltaY,
          modifiers: parsed.modifiers,
        };
        this.emit('scroll', { viewerId, message: msg } as InputEvent);
        break;
      }

      case INPUT_KIND_KEY_DOWN: {
        this.coalescer.flushViewer(viewerId);
        const msg: KeyboardInputMessage = {
          type: MessageType.INPUT_KEYBOARD,
          event: 'keyDown',
          key: parsed.key,
          code: parsed.code,
          modifiers: parsed.modifiers,
          text: parsed.text || undefined,
        };
        this.emit('keyboard', { viewerId, message: msg } as InputEvent);
        break;
      }

      case INPUT_KIND_KEY_UP: {
        this.coalescer.flushViewer(viewerId);
        const msg: KeyboardInputMessage = {
          type: MessageType.INPUT_KEYBOARD,
          event: 'keyUp',
          key: parsed.key,
          code: parsed.code,
          modifiers: parsed.modifiers,
        };
        this.emit('keyboard', { viewerId, message: msg } as InputEvent);
        break;
      }
    }
  }
}
