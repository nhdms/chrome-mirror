import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MirrorSession } from '../../../src/server/cli/session.js';

/**
 * Focused tests for MirrorSession.switchToTarget() behaviour.
 * The method is private — we access it via `(session as any)` cast.
 * All CDP/relay collaborators are replaced with plain vi.fn() stubs.
 */
describe('MirrorSession.switchToTarget', () => {
  let session: MirrorSession;
  let s: any; // typed-escape hatch for private members

  // Minimal stub factories
  const makeCapture = () => ({
    stop: vi.fn().mockResolvedValue(undefined),
    restart: vi.fn().mockResolvedValue(undefined),
    on: vi.fn(),
  });

  const makeClient = () => ({
    connected: true,
    switchTarget: vi.fn().mockResolvedValue(undefined),
    send: vi.fn().mockResolvedValue({}),
    on: vi.fn(),
  });

  const makeTabWatcher = (targetId = 'target-1') => ({
    activeTargetId: targetId,
    activateTarget: vi.fn().mockResolvedValue(undefined),
    getTabs: vi.fn().mockReturnValue([{ id: targetId, title: 'Tab', url: 'about:blank', active: true }]),
  });

  const makeRelay = () => ({
    broadcastControlEvent: vi.fn(),
  });

  beforeEach(() => {
    session = new MirrorSession({ inputEnabled: false });
    s = session as any;
  });

  it('calls activateTarget, stop, switchTarget, restart in order', async () => {
    const capture = makeCapture();
    const client = makeClient();
    const tabWatcher = makeTabWatcher();
    const relay = makeRelay();

    s.capture = capture;
    s.client = client;
    s.tabWatcher = tabWatcher;
    s.relay = relay;

    const order: string[] = [];
    tabWatcher.activateTarget.mockImplementation(async () => { order.push('activate'); });
    capture.stop.mockImplementation(async () => { order.push('stop'); });
    client.switchTarget.mockImplementation(async () => { order.push('switch'); });
    capture.restart.mockImplementation(async () => { order.push('restart'); });

    await s.switchToTarget('target-2');

    expect(order).toEqual(['activate', 'stop', 'switch', 'restart']);
  });

  it('updates tabWatcher.activeTargetId to the new target', async () => {
    const capture = makeCapture();
    const client = makeClient();
    const tabWatcher = makeTabWatcher('old-target');
    const relay = makeRelay();

    s.capture = capture;
    s.client = client;
    s.tabWatcher = tabWatcher;
    s.relay = relay;

    await s.switchToTarget('new-target');

    expect(tabWatcher.activeTargetId).toBe('new-target');
  });

  it('prevents concurrent switches via switching guard', async () => {
    const capture = makeCapture();
    const client = makeClient();
    const tabWatcher = makeTabWatcher();
    const relay = makeRelay();

    s.capture = capture;
    s.client = client;
    s.tabWatcher = tabWatcher;
    s.relay = relay;

    // Make stop slow so first switch is still in progress when second is called
    let resolveStop!: () => void;
    capture.stop.mockImplementation(
      () => new Promise<void>((r) => { resolveStop = r; }),
    );

    const first = s.switchToTarget('target-A');
    // Second call while first is still awaiting capture.stop — should be a no-op
    await s.switchToTarget('target-B');

    // switchTarget should NOT have been called yet (first switch blocked in stop)
    expect(client.switchTarget).not.toHaveBeenCalled();

    // Let the first switch complete
    resolveStop();
    await first;

    // Only one switch completed — to target-A
    expect(client.switchTarget).toHaveBeenCalledTimes(1);
    expect(client.switchTarget).toHaveBeenCalledWith('target-A');
  });

  it('resets switching flag even when an error occurs', async () => {
    const capture = makeCapture();
    const client = makeClient();
    const tabWatcher = makeTabWatcher();
    const relay = makeRelay();

    s.capture = capture;
    s.client = client;
    s.tabWatcher = tabWatcher;
    s.relay = relay;

    client.switchTarget.mockRejectedValue(new Error('CDP error'));

    await s.switchToTarget('target-X'); // should not throw

    // Guard should be released so subsequent switches work
    expect(s.switching).toBe(false);
  });
});
