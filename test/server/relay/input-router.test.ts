import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { InputRouter } from '../../../src/server/relay/input-router.js';
import {
  encodeInput,
  INPUT_KIND_MOUSE_MOVE,
  INPUT_KIND_MOUSE_PRESSED,
  INPUT_KIND_MOUSE_RELEASED,
  INPUT_KIND_WHEEL,
  INPUT_KIND_KEY_DOWN,
  INPUT_KIND_KEY_UP,
} from '../../../src/shared/protocol.js';

// ─── Binary handleBinary tests ───────────────────────────────────────────────

describe('InputRouter.handleBinary', () => {
  let router: InputRouter;

  beforeEach(() => {
    vi.useFakeTimers();
    router = new InputRouter();
  });

  afterEach(() => {
    router.stop();
    vi.useRealTimers();
  });

  it('emits mouse event for mousePressed (binary)', () => {
    const handler = vi.fn();
    router.on('mouse', handler);

    const buf = encodeInput({
      kind: INPUT_KIND_MOUSE_PRESSED,
      button: 'left',
      modifiers: 0,
      clickCount: 1,
      x: 0.5,
      y: 0.5,
      seq: 1,
    });

    router.handleBinary('v1', buf);
    expect(handler).toHaveBeenCalledOnce();
    const { viewerId, message } = handler.mock.calls[0][0];
    expect(viewerId).toBe('v1');
    expect(message.event).toBe('mousePressed');
    expect(message.x).toBeCloseTo(0.5, 5);
    expect(message.button).toBe('left');
  });

  it('emits mouse event for mouseReleased (binary)', () => {
    const handler = vi.fn();
    router.on('mouse', handler);

    router.handleBinary('v1', encodeInput({
      kind: INPUT_KIND_MOUSE_RELEASED,
      button: 'right',
      modifiers: 0,
      x: 0.1,
      y: 0.2,
      seq: 2,
    }));

    expect(handler).toHaveBeenCalledOnce();
    expect(handler.mock.calls[0][0].message.event).toBe('mouseReleased');
    expect(handler.mock.calls[0][0].message.button).toBe('right');
  });

  it('emits scroll event for wheel (binary)', () => {
    const handler = vi.fn();
    router.on('scroll', handler);

    router.handleBinary('v1', encodeInput({
      kind: INPUT_KIND_WHEEL,
      modifiers: 0,
      x: 0.3,
      y: 0.6,
      deltaX: -10,
      deltaY: 50,
      seq: 3,
    }));

    expect(handler).toHaveBeenCalledOnce();
    const msg = handler.mock.calls[0][0].message;
    expect(msg.deltaY).toBeCloseTo(50, 1);
  });

  it('emits keyboard event for keyDown (binary)', () => {
    const handler = vi.fn();
    router.on('keyboard', handler);

    router.handleBinary('v1', encodeInput({
      kind: INPUT_KIND_KEY_DOWN,
      modifiers: 0,
      key: 'a',
      code: 'KeyA',
      text: 'a',
      seq: 4,
    }));

    expect(handler).toHaveBeenCalledOnce();
    const msg = handler.mock.calls[0][0].message;
    expect(msg.event).toBe('keyDown');
    expect(msg.key).toBe('a');
  });

  it('emits keyboard event for keyUp (binary)', () => {
    const handler = vi.fn();
    router.on('keyboard', handler);

    router.handleBinary('v1', encodeInput({
      kind: INPUT_KIND_KEY_UP,
      modifiers: 0,
      key: 'Enter',
      code: 'Enter',
      seq: 5,
    }));

    expect(handler).toHaveBeenCalledOnce();
    expect(handler.mock.calls[0][0].message.event).toBe('keyUp');
  });

  it('ignores malformed binary', () => {
    const handler = vi.fn();
    router.on('mouse', handler);
    router.handleBinary('v1', new ArrayBuffer(3)); // too short
    expect(handler).not.toHaveBeenCalled();
  });

  it('ignores binary with unknown kind', () => {
    const handler = vi.fn();
    router.on('mouse', handler);
    const buf = new ArrayBuffer(24);
    new DataView(buf).setUint8(0, 99);
    router.handleBinary('v1', buf);
    expect(handler).not.toHaveBeenCalled();
  });
});

// ─── Coalescing tests ─────────────────────────────────────────────────────────

describe('InputRouter mouse-move coalescing', () => {
  let router: InputRouter;

  beforeEach(() => {
    vi.useFakeTimers();
    router = new InputRouter();
  });

  afterEach(() => {
    router.stop();
    vi.useRealTimers();
  });

  it('coalesces multiple mouse-move events — only one emitted per tick', () => {
    const handler = vi.fn();
    router.on('mouse', handler);

    router.handleBinary('v1', encodeInput({ kind: INPUT_KIND_MOUSE_MOVE, modifiers: 0, x: 0.1, y: 0.1, seq: 1 }));
    router.handleBinary('v1', encodeInput({ kind: INPUT_KIND_MOUSE_MOVE, modifiers: 0, x: 0.2, y: 0.2, seq: 2 }));
    router.handleBinary('v1', encodeInput({ kind: INPUT_KIND_MOUSE_MOVE, modifiers: 0, x: 0.3, y: 0.3, seq: 3 }));

    // Not yet emitted.
    expect(handler).not.toHaveBeenCalled();

    // Advance timer past 16ms flush interval.
    vi.advanceTimersByTime(16);

    expect(handler).toHaveBeenCalledOnce();
    // Should be the last position.
    expect(handler.mock.calls[0][0].message.x).toBeCloseTo(0.3, 5);
  });

  it('non-move event flushes pending move first (causal order)', () => {
    const order: string[] = [];
    router.on('mouse', (e: { message: { event: string } }) => order.push(e.message.event));

    // Queue a move.
    router.handleBinary('v1', encodeInput({ kind: INPUT_KIND_MOUSE_MOVE, modifiers: 0, x: 0.5, y: 0.5, seq: 1 }));
    // Immediately followed by a press — should flush move first.
    router.handleBinary('v1', encodeInput({ kind: INPUT_KIND_MOUSE_PRESSED, button: 'left', modifiers: 0, clickCount: 1, x: 0.5, y: 0.5, seq: 2 }));

    expect(order).toEqual(['mouseMoved', 'mousePressed']);
  });

  it('wheel event flushes pending move first', () => {
    const mouseCalls: string[] = [];
    const scrollCalls: string[] = [];
    router.on('mouse', (e: { message: { event: string } }) => mouseCalls.push(e.message.event));
    router.on('scroll', () => scrollCalls.push('scroll'));

    router.handleBinary('v1', encodeInput({ kind: INPUT_KIND_MOUSE_MOVE, modifiers: 0, x: 0.5, y: 0.5, seq: 1 }));
    router.handleBinary('v1', encodeInput({ kind: INPUT_KIND_WHEEL, modifiers: 0, x: 0.5, y: 0.5, deltaX: 0, deltaY: 10, seq: 2 }));

    // Move emitted first, then scroll.
    expect(mouseCalls).toHaveLength(1);
    expect(scrollCalls).toHaveLength(1);
  });

  it('dropViewer clears pending move on disconnect', () => {
    const handler = vi.fn();
    router.on('mouse', handler);

    router.handleBinary('v1', encodeInput({ kind: INPUT_KIND_MOUSE_MOVE, modifiers: 0, x: 0.5, y: 0.5, seq: 1 }));
    router.dropViewer('v1');

    vi.advanceTimersByTime(16);

    expect(handler).not.toHaveBeenCalled();
  });

  it('coalesces independently per viewer', () => {
    const handler = vi.fn();
    router.on('mouse', handler);

    router.handleBinary('v1', encodeInput({ kind: INPUT_KIND_MOUSE_MOVE, modifiers: 0, x: 0.1, y: 0.1, seq: 1 }));
    router.handleBinary('v2', encodeInput({ kind: INPUT_KIND_MOUSE_MOVE, modifiers: 0, x: 0.9, y: 0.9, seq: 1 }));

    vi.advanceTimersByTime(16);

    // One event per viewer.
    expect(handler).toHaveBeenCalledTimes(2);
    const ids = handler.mock.calls.map((c: [{ viewerId: string }]) => c[0].viewerId).sort();
    expect(ids).toEqual(['v1', 'v2']);
  });
});

// ─── Text handleMessage: control still works, JSON input is rejected ──────────

describe('InputRouter.handleMessage (text)', () => {
  let router: InputRouter;

  beforeEach(() => {
    vi.useFakeTimers();
    router = new InputRouter();
  });

  afterEach(() => {
    router.stop();
    vi.useRealTimers();
  });

  it('emits control event from text message', () => {
    const handler = vi.fn();
    router.on('control', handler);

    router.handleMessage('v1', JSON.stringify({ type: 'control', action: 'refresh', requestId: 'r1' }));
    expect(handler).toHaveBeenCalledOnce();
    expect(handler.mock.calls[0][0].viewerId).toBe('v1');
  });

  it('ignores JSON input:mouse text messages (binary-only)', () => {
    const handler = vi.fn();
    router.on('mouse', handler);

    router.handleMessage('v1', JSON.stringify({
      type: 'input:mouse',
      event: 'mousePressed',
      x: 0.5,
      y: 0.5,
      button: 'left',
      modifiers: 0,
    }));
    expect(handler).not.toHaveBeenCalled();
  });

  it('ignores malformed JSON', () => {
    const handler = vi.fn();
    router.on('mouse', handler);
    router.handleMessage('v1', 'not json');
    expect(handler).not.toHaveBeenCalled();
  });

  it('ignores messages without type', () => {
    const handler = vi.fn();
    router.on('mouse', handler);
    router.handleMessage('v1', JSON.stringify({ x: 1, y: 2 }));
    expect(handler).not.toHaveBeenCalled();
  });
});
