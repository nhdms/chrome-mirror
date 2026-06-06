import type { StealthClient } from '../cdp/stealth-client.js';
import type {
  MouseInputMessage,
  KeyboardInputMessage,
  ScrollInputMessage,
} from '../../shared/protocol.js';
import { CoordinateMapper } from './coordinate-mapper.js';

const BUTTON_MAP: Record<string, string> = {
  left: 'left',
  middle: 'middle',
  right: 'right',
  none: 'none',
};

function isValidCoord(v: number): boolean {
  return isFinite(v) && v >= 0 && v <= 1;
}

export class InputForwarder {
  private client: StealthClient;
  private mapper: CoordinateMapper;
  private enabled = true;
  private droppedCount = 0;
  // Task 11: last known mouse position in viewport pixels
  private lastMouseX = 0;
  private lastMouseY = 0;

  constructor(client: StealthClient, mapper: CoordinateMapper) {
    this.client = client;
    this.mapper = mapper;
  }

  /** Task 11: expose last mapped mouse position for cursor polling */
  getLastMousePosition(): { x: number; y: number } {
    return { x: this.lastMouseX, y: this.lastMouseY };
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  get dropped(): number {
    return this.droppedCount;
  }

  async handleMouse(msg: MouseInputMessage): Promise<void> {
    if (!this.enabled || !this.client.connected) return;

    if (!isValidCoord(msg.x) || !isValidCoord(msg.y)) {
      this.droppedCount++;
      return;
    }

    // Mask modifiers to valid range.
    msg = { ...msg, modifiers: (msg.modifiers || 0) & 0xff };

    const { x, y } = this.mapper.mapToViewport(msg.x, msg.y);
    this.lastMouseX = x;
    this.lastMouseY = y;

    await this.client.send('Input.dispatchMouseEvent', {
      type: msg.event,
      x,
      y,
      button: BUTTON_MAP[msg.button] || 'none',
      clickCount: msg.clickCount || 0,
      modifiers: msg.modifiers || 0,
    });
  }

  async handleKeyboard(msg: KeyboardInputMessage): Promise<void> {
    if (!this.enabled || !this.client.connected) return;

    const params: Record<string, unknown> = {
      type: msg.event,
      key: msg.key,
      code: msg.code,
      modifiers: msg.modifiers || 0,
    };

    // Map common keys to windowsVirtualKeyCode
    const vkCode = getVirtualKeyCode(msg.key, msg.code);
    if (vkCode) {
      params.windowsVirtualKeyCode = vkCode;
      params.nativeVirtualKeyCode = vkCode;
    }

    await this.client.send('Input.dispatchKeyEvent', params);

    // For printable keyDown, also send a char event
    if (msg.event === 'keyDown' && msg.text && msg.text.length === 1) {
      await this.client.send('Input.dispatchKeyEvent', {
        type: 'char',
        text: msg.text,
        key: msg.key,
        code: msg.code,
        modifiers: msg.modifiers || 0,
      });
    }
  }

  async handleScroll(msg: ScrollInputMessage): Promise<void> {
    if (!this.enabled || !this.client.connected) return;

    if (!isValidCoord(msg.x) || !isValidCoord(msg.y)) {
      this.droppedCount++;
      return;
    }

    msg = { ...msg, modifiers: (msg.modifiers || 0) & 0xff };

    const { x, y } = this.mapper.mapToViewport(msg.x, msg.y);

    await this.client.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x,
      y,
      deltaX: msg.deltaX,
      deltaY: msg.deltaY,
      modifiers: msg.modifiers || 0,
    });
  }
}

function getVirtualKeyCode(key: string, code: string): number | null {
  // Common mappings
  const KEY_MAP: Record<string, number> = {
    Backspace: 8,
    Tab: 9,
    Enter: 13,
    Escape: 27,
    Space: 32,
    ArrowLeft: 37,
    ArrowUp: 38,
    ArrowRight: 39,
    ArrowDown: 40,
    Delete: 46,
    Home: 36,
    End: 35,
    PageUp: 33,
    PageDown: 34,
    F1: 112,
    F2: 113,
    F3: 114,
    F4: 115,
    F5: 116,
    F6: 117,
    F7: 118,
    F8: 119,
    F9: 120,
    F10: 121,
    F11: 122,
    F12: 123,
  };

  if (KEY_MAP[key]) return KEY_MAP[key];

  // Letters
  if (code.startsWith('Key') && code.length === 4) {
    return code.charCodeAt(3);
  }
  // Digits
  if (code.startsWith('Digit') && code.length === 6) {
    return code.charCodeAt(5);
  }
  // Space
  if (key === ' ') return 32;

  return null;
}
