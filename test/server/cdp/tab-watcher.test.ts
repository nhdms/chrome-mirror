import { describe, it, expect } from 'vitest';
import { TabWatcher } from '../../../src/server/cdp/tab-watcher.js';

describe('TabWatcher', () => {
  it('creates with default options', () => {
    const watcher = new TabWatcher();
    expect(watcher.currentTargetId).toBeNull();
  });

  it('creates with custom options', () => {
    const watcher = new TabWatcher({ host: '127.0.0.1', port: 9333, pollIntervalMs: 1000 });
    expect(watcher.currentTargetId).toBeNull();
  });

  it('stop is safe when not started', () => {
    const watcher = new TabWatcher();
    watcher.stop(); // should not throw
  });
});
