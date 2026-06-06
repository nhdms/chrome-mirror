import { describe, it, expect } from 'vitest';
import type { RawTabInfo } from '../../../src/server/cdp/tab-watcher.js';

// Pure filter logic extracted from TabWatcher.checkActiveTarget for unit testing
function filterPageTabs(targets: RawTabInfo[]): RawTabInfo[] {
  return targets.filter(
    (t) =>
      t.type === 'page' &&
      !t.url.startsWith('chrome-extension://') &&
      !t.url.startsWith('devtools://'),
  );
}

describe('tab list filtering', () => {
  const makeTarget = (overrides: Partial<RawTabInfo>): RawTabInfo => ({
    id: 'id-1',
    title: 'Test',
    url: 'https://example.com',
    type: 'page',
    webSocketDebuggerUrl: 'ws://localhost:9222/devtools/page/id-1',
    ...overrides,
  });

  it('keeps normal page targets', () => {
    const targets = [makeTarget({ id: 'a', url: 'https://example.com' })];
    expect(filterPageTabs(targets)).toHaveLength(1);
  });

  it('filters out non-page targets', () => {
    const targets = [
      makeTarget({ id: 'a', type: 'background_page', url: 'chrome-extension://abc/bg.html' }),
      makeTarget({ id: 'b', type: 'service_worker', url: 'chrome-extension://abc/sw.js' }),
      makeTarget({ id: 'c', type: 'page', url: 'https://example.com' }),
    ];
    const filtered = filterPageTabs(targets);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].id).toBe('c');
  });

  it('filters out chrome-extension:// page targets', () => {
    const targets = [
      makeTarget({ id: 'a', type: 'page', url: 'chrome-extension://abc/popup.html' }),
      makeTarget({ id: 'b', type: 'page', url: 'https://example.com' }),
    ];
    const filtered = filterPageTabs(targets);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].id).toBe('b');
  });

  it('filters out devtools:// page targets', () => {
    const targets = [
      makeTarget({ id: 'a', type: 'page', url: 'devtools://devtools/bundled/inspector.html' }),
      makeTarget({ id: 'b', type: 'page', url: 'https://example.com' }),
    ];
    const filtered = filterPageTabs(targets);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].id).toBe('b');
  });

  it('returns empty array when no page targets', () => {
    const targets = [
      makeTarget({ id: 'a', type: 'browser', url: '' }),
      makeTarget({ id: 'b', type: 'service_worker', url: 'chrome-extension://abc/sw.js' }),
    ];
    expect(filterPageTabs(targets)).toHaveLength(0);
  });
});
