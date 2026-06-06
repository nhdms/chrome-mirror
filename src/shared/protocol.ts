import type { FrameMetadata } from './types.js';

export enum MessageType {
  FRAME = 'frame',
  INPUT_MOUSE = 'input:mouse',
  INPUT_KEYBOARD = 'input:keyboard',
  INPUT_SCROLL = 'input:scroll',
  STATUS = 'status',
  CONFIG = 'config',
  CONTROL = 'control',
  CONTROL_RESPONSE = 'control:response',
  VIEWER_STATS = 'viewer:stats',
  VIEWER_RESIZE = 'viewer:resize',
  CONTROL_EVENT = 'control:event',
}

export interface FrameMessage {
  type: MessageType.FRAME;
  metadata: FrameMetadata;
  // data sent as binary in separate WS message
}

export interface MouseInputMessage {
  type: MessageType.INPUT_MOUSE;
  event: 'mousePressed' | 'mouseReleased' | 'mouseMoved';
  x: number;
  y: number;
  button: 'left' | 'middle' | 'right' | 'none';
  modifiers: number;
  clickCount?: number;
}

export interface KeyboardInputMessage {
  type: MessageType.INPUT_KEYBOARD;
  event: 'keyDown' | 'keyUp' | 'char';
  key: string;
  code: string;
  modifiers: number;
  text?: string;
}

export interface ScrollInputMessage {
  type: MessageType.INPUT_SCROLL;
  x: number;
  y: number;
  deltaX: number;
  deltaY: number;
  modifiers: number;
}

export interface StatusMessage {
  type: MessageType.STATUS;
  connected: boolean;
  capturing: boolean;
  fps: number;
  viewers: number;
}

export interface TabInfo {
  id: string;
  title: string;
  url: string;
  active: boolean;
  faviconUrl?: string;
}

export interface ControlMessage {
  type: MessageType.CONTROL;
  action:
    | 'getText'
    | 'getSelectedText'
    | 'selectAll'
    | 'refresh'
    | 'goBack'
    | 'goForward'
    | 'zoomIn'
    | 'zoomOut'
    | 'zoomReset'
    | 'getUrl'
    | 'getTitle'
    | 'navigate'
    | 'selectTab'
    | 'closeTab'
    | 'newTab'
    | 'setCdpHost';
  requestId: string;
  data?: string | Record<string, unknown>; // string for navigate, object for tab actions
}

export interface ControlResponseMessage {
  type: MessageType.CONTROL_RESPONSE;
  action: string;
  requestId: string;
  data?: string;
  error?: string;
}

/** Viewer → Server: decode/paint performance stats */
export interface ViewerStatsMessage {
  type: MessageType.VIEWER_STATS;
  decodeMs: number;
  paintMs?: number;
  droppedSinceLast: number;
}

/** Viewer → Server: viewport size for viewer-sized capture */
export interface ViewerResizeMessage {
  type: MessageType.VIEWER_RESIZE;
  cssWidth: number;
  cssHeight: number;
  dpr: number;
}

/** Server → Viewer: push events like URL/title changes, cursor, tab list, and CDP status */
export interface ControlEventMessage {
  type: MessageType.CONTROL_EVENT;
  event: 'urlChanged' | 'titleChanged' | 'cursorChanged' | 'tabsChanged' | 'cdpStatus';
  url?: string;
  title?: string;
  cursor?: string;
  tabs?: TabInfo[];
  status?: 'connected' | 'reconnecting' | 'disconnected';
  host?: string;
  port?: number;
}

export type RelayMessage =
  | FrameMessage
  | MouseInputMessage
  | KeyboardInputMessage
  | ScrollInputMessage
  | StatusMessage
  | ControlMessage
  | ControlResponseMessage
  | ViewerStatsMessage
  | ViewerResizeMessage
  | ControlEventMessage;

/**
 * Binary frame wire format (server → viewer):
 *
 * byte 0: flags
 *   bit 0 (0x01) = has-metadata
 *
 * if has-metadata (flags & 0x01):
 *   bytes 1-4: metadata JSON length (uint32 BE)
 *   bytes 5..(5+metaLen-1): metadata JSON (UTF-8)
 *   bytes (5+metaLen)..: JPEG data
 *
 * if !has-metadata:
 *   bytes 1..: JPEG data (reuse last received metadata)
 */
export const FRAME_FLAG_HAS_META = 0x01;

// ---------------------------------------------------------------------------
// Binary input wire format (viewer → server)
// ---------------------------------------------------------------------------
//
// Layout (little-endian):
//   byte  0    : kind   (1=mouseMove, 2=mousePressed, 3=mouseReleased,
//                        4=wheel, 5=keyDown, 6=keyUp)
//   byte  1    : button (0=none,1=left,2=middle,3=right) — 0 for non-mouse
//   byte  2    : modifiers bitmask (alt=1, ctrl=2, meta=4, shift=8)
//   byte  3    : clickCount (mousePressed only; 0 elsewhere)
//   bytes  4-7 : float32 x  (normalized 0..1) — 0 for keyboard
//   bytes  8-11: float32 y  (normalized 0..1) — 0 for keyboard
//   bytes 12-15: float32 deltaX (wheel only) — 0 elsewhere
//   bytes 16-19: float32 deltaY (wheel only) — 0 elsewhere
//   bytes 20-23: uint32  seq (monotonic per viewer)
//   keyboard only (kind 5/6), appended after byte 23:
//     byte 24  : keyLen   (uint8, length of key string in bytes, >= 1)
//     byte 25  : codeLen  (uint8, length of code string in bytes)
//     byte 26  : textLen  (uint8, length of text string in bytes, may be 0)
//     bytes 27..: keyBytes, codeBytes, textBytes (UTF-8)

export const INPUT_KIND_MOUSE_MOVE = 1;
export const INPUT_KIND_MOUSE_PRESSED = 2;
export const INPUT_KIND_MOUSE_RELEASED = 3;
export const INPUT_KIND_WHEEL = 4;
export const INPUT_KIND_KEY_DOWN = 5;
export const INPUT_KIND_KEY_UP = 6;

export const INPUT_BUTTON_NONE = 0;
export const INPUT_BUTTON_LEFT = 1;
export const INPUT_BUTTON_MIDDLE = 2;
export const INPUT_BUTTON_RIGHT = 3;

/** Fixed header size (bytes 0-23). */
export const INPUT_HEADER_SIZE = 24;

// Discriminated union for decoded input ----------------------------------------

export interface ParsedMouseMove {
  kind: typeof INPUT_KIND_MOUSE_MOVE;
  button: number;
  modifiers: number;
  x: number;
  y: number;
  seq: number;
}

export interface ParsedMousePressed {
  kind: typeof INPUT_KIND_MOUSE_PRESSED;
  button: number;
  modifiers: number;
  clickCount: number;
  x: number;
  y: number;
  seq: number;
}

export interface ParsedMouseReleased {
  kind: typeof INPUT_KIND_MOUSE_RELEASED;
  button: number;
  modifiers: number;
  x: number;
  y: number;
  seq: number;
}

export interface ParsedWheel {
  kind: typeof INPUT_KIND_WHEEL;
  modifiers: number;
  x: number;
  y: number;
  deltaX: number;
  deltaY: number;
  seq: number;
}

export interface ParsedKeyDown {
  kind: typeof INPUT_KIND_KEY_DOWN;
  modifiers: number;
  key: string;
  code: string;
  text: string;
  seq: number;
}

export interface ParsedKeyUp {
  kind: typeof INPUT_KIND_KEY_UP;
  modifiers: number;
  key: string;
  code: string;
  seq: number;
}

export type ParsedInput =
  | ParsedMouseMove
  | ParsedMousePressed
  | ParsedMouseReleased
  | ParsedWheel
  | ParsedKeyDown
  | ParsedKeyUp;

// Encode helpers ---------------------------------------------------------------

const enc = new TextEncoder();
const dec = new TextDecoder();

function buttonByte(button: 'left' | 'middle' | 'right' | 'none'): number {
  switch (button) {
    case 'left':
      return INPUT_BUTTON_LEFT;
    case 'middle':
      return INPUT_BUTTON_MIDDLE;
    case 'right':
      return INPUT_BUTTON_RIGHT;
    default:
      return INPUT_BUTTON_NONE;
  }
}

function buttonName(b: number): 'left' | 'middle' | 'right' | 'none' {
  switch (b) {
    case INPUT_BUTTON_LEFT:
      return 'left';
    case INPUT_BUTTON_MIDDLE:
      return 'middle';
    case INPUT_BUTTON_RIGHT:
      return 'right';
    default:
      return 'none';
  }
}

// Keep buttonName accessible for consumers (InputForwarder).
export { buttonName as inputButtonName };

export type EncodeMouseMove = {
  kind: typeof INPUT_KIND_MOUSE_MOVE;
  button?: 'left' | 'middle' | 'right' | 'none';
  modifiers: number;
  x: number;
  y: number;
  seq: number;
};
export type EncodeMousePressed = {
  kind: typeof INPUT_KIND_MOUSE_PRESSED;
  button: 'left' | 'middle' | 'right' | 'none';
  modifiers: number;
  clickCount: number;
  x: number;
  y: number;
  seq: number;
};
export type EncodeMouseReleased = {
  kind: typeof INPUT_KIND_MOUSE_RELEASED;
  button: 'left' | 'middle' | 'right' | 'none';
  modifiers: number;
  x: number;
  y: number;
  seq: number;
};
export type EncodeWheel = {
  kind: typeof INPUT_KIND_WHEEL;
  modifiers: number;
  x: number;
  y: number;
  deltaX: number;
  deltaY: number;
  seq: number;
};
export type EncodeKeyDown = {
  kind: typeof INPUT_KIND_KEY_DOWN;
  modifiers: number;
  key: string;
  code: string;
  text?: string;
  seq: number;
};
export type EncodeKeyUp = {
  kind: typeof INPUT_KIND_KEY_UP;
  modifiers: number;
  key: string;
  code: string;
  seq: number;
};

export type EncodeInput =
  | EncodeMouseMove
  | EncodeMousePressed
  | EncodeMouseReleased
  | EncodeWheel
  | EncodeKeyDown
  | EncodeKeyUp;

/**
 * Encode an input event into the binary wire format.
 * Pure function — no DOM required.
 */
export function encodeInput(input: EncodeInput): ArrayBuffer {
  if (input.kind === INPUT_KIND_KEY_DOWN || input.kind === INPUT_KIND_KEY_UP) {
    const keyBytes = enc.encode(input.kind === INPUT_KIND_KEY_DOWN ? input.key : input.key);
    const codeBytes = enc.encode(input.kind === INPUT_KIND_KEY_DOWN ? input.code : input.code);
    const textBytes =
      input.kind === INPUT_KIND_KEY_DOWN && input.text ? enc.encode(input.text) : new Uint8Array(0);
    const totalLen = INPUT_HEADER_SIZE + 3 + keyBytes.length + codeBytes.length + textBytes.length;
    const buf = new ArrayBuffer(totalLen);
    const view = new DataView(buf);
    const u8 = new Uint8Array(buf);
    view.setUint8(0, input.kind);
    view.setUint8(1, INPUT_BUTTON_NONE);
    view.setUint8(2, input.modifiers & 0xff);
    view.setUint8(3, 0);
    view.setFloat32(4, 0, true);
    view.setFloat32(8, 0, true);
    view.setFloat32(12, 0, true);
    view.setFloat32(16, 0, true);
    view.setUint32(20, input.seq >>> 0, true);
    view.setUint8(INPUT_HEADER_SIZE, keyBytes.length);
    view.setUint8(INPUT_HEADER_SIZE + 1, codeBytes.length);
    view.setUint8(INPUT_HEADER_SIZE + 2, textBytes.length);
    u8.set(keyBytes, INPUT_HEADER_SIZE + 3);
    u8.set(codeBytes, INPUT_HEADER_SIZE + 3 + keyBytes.length);
    u8.set(textBytes, INPUT_HEADER_SIZE + 3 + keyBytes.length + codeBytes.length);
    return buf;
  }

  const buf = new ArrayBuffer(INPUT_HEADER_SIZE);
  const view = new DataView(buf);

  view.setUint8(0, input.kind);

  if (input.kind === INPUT_KIND_MOUSE_MOVE) {
    view.setUint8(1, input.button ? buttonByte(input.button) : INPUT_BUTTON_NONE);
  } else if (input.kind === INPUT_KIND_MOUSE_PRESSED || input.kind === INPUT_KIND_MOUSE_RELEASED) {
    view.setUint8(1, buttonByte(input.button));
  } else {
    view.setUint8(1, INPUT_BUTTON_NONE);
  }

  view.setUint8(2, input.modifiers & 0xff);
  view.setUint8(
    3,
    input.kind === INPUT_KIND_MOUSE_PRESSED ? (input as EncodeMousePressed).clickCount : 0,
  );
  view.setFloat32(4, input.x, true);
  view.setFloat32(8, input.y, true);
  view.setFloat32(12, input.kind === INPUT_KIND_WHEEL ? (input as EncodeWheel).deltaX : 0, true);
  view.setFloat32(16, input.kind === INPUT_KIND_WHEEL ? (input as EncodeWheel).deltaY : 0, true);
  view.setUint32(20, input.seq >>> 0, true);

  return buf;
}

/**
 * Decode a binary input buffer into a ParsedInput.
 * Returns null if the buffer is malformed.
 * Pure function — no DOM required.
 */
export function decodeInput(buffer: ArrayBuffer): ParsedInput | null {
  if (buffer.byteLength < INPUT_HEADER_SIZE) return null;

  const view = new DataView(buffer);
  const kind = view.getUint8(0);
  const button = view.getUint8(1);
  const modifiers = view.getUint8(2);
  const clickCount = view.getUint8(3);
  const x = view.getFloat32(4, true);
  const y = view.getFloat32(8, true);
  const deltaX = view.getFloat32(12, true);
  const deltaY = view.getFloat32(16, true);
  const seq = view.getUint32(20, true);

  switch (kind) {
    case INPUT_KIND_MOUSE_MOVE:
      if (buffer.byteLength !== INPUT_HEADER_SIZE) return null;
      return { kind, button, modifiers, x, y, seq };

    case INPUT_KIND_MOUSE_PRESSED:
      if (buffer.byteLength !== INPUT_HEADER_SIZE) return null;
      return { kind, button, modifiers, clickCount, x, y, seq };

    case INPUT_KIND_MOUSE_RELEASED:
      if (buffer.byteLength !== INPUT_HEADER_SIZE) return null;
      return { kind, button, modifiers, x, y, seq };

    case INPUT_KIND_WHEEL:
      if (buffer.byteLength !== INPUT_HEADER_SIZE) return null;
      return { kind, modifiers, x, y, deltaX, deltaY, seq };

    case INPUT_KIND_KEY_DOWN:
    case INPUT_KIND_KEY_UP: {
      if (buffer.byteLength < INPUT_HEADER_SIZE + 3) return null;
      const u8 = new Uint8Array(buffer);
      const keyLen = u8[INPUT_HEADER_SIZE];
      const codeLen = u8[INPUT_HEADER_SIZE + 1];
      const textLen = u8[INPUT_HEADER_SIZE + 2];
      const expectedLen = INPUT_HEADER_SIZE + 3 + keyLen + codeLen + textLen;
      if (buffer.byteLength !== expectedLen) return null;
      if (keyLen < 1) return null;
      let offset = INPUT_HEADER_SIZE + 3;
      const key = dec.decode(u8.subarray(offset, offset + keyLen));
      offset += keyLen;
      const code = dec.decode(u8.subarray(offset, offset + codeLen));
      offset += codeLen;
      const text = textLen > 0 ? dec.decode(u8.subarray(offset, offset + textLen)) : '';
      if (kind === INPUT_KIND_KEY_DOWN) {
        return { kind, modifiers, key, code, text, seq };
      }
      return { kind, modifiers, key, code, seq };
    }

    default:
      return null;
  }
}
