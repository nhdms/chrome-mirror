import { describe, it, expect } from 'vitest';
import { getDomain, isDomainSafe, isDomainBlocked, filterCdpMessage } from '../../../src/server/cdp/domain-filter.js';

describe('DomainFilter', () => {
  describe('getDomain', () => {
    it('extracts domain from method string', () => {
      expect(getDomain('Page.enable')).toBe('Page');
      expect(getDomain('Runtime.evaluate')).toBe('Runtime');
      expect(getDomain('Input.dispatchMouseEvent')).toBe('Input');
    });
    it('returns full string if no dot', () => {
      expect(getDomain('nodot')).toBe('nodot');
    });
  });

  describe('isDomainSafe', () => {
    it('returns true for safe domains', () => {
      expect(isDomainSafe('Page.enable')).toBe(true);
      expect(isDomainSafe('DOM.getDocument')).toBe(true);
      expect(isDomainSafe('Input.dispatchMouseEvent')).toBe(true);
      expect(isDomainSafe('Target.getTargets')).toBe(true);
      expect(isDomainSafe('Browser.getVersion')).toBe(true);
    });

    it('returns false for Network (removed from safe domains)', () => {
      expect(isDomainSafe('Network.enable')).toBe(false);
    });

    it('returns false for blocked domains', () => {
      expect(isDomainSafe('HeapProfiler.enable')).toBe(false);
      expect(isDomainSafe('Console.enable')).toBe(false);
      expect(isDomainSafe('Debugger.enable')).toBe(false);
    });
  });

  describe('isDomainBlocked', () => {
    it('returns true for blocked domains', () => {
      expect(isDomainBlocked('Console.enable')).toBe(true);
      expect(isDomainBlocked('Debugger.enable')).toBe(true);
      expect(isDomainBlocked('HeapProfiler.enable')).toBe(true);
      expect(isDomainBlocked('Overlay.enable')).toBe(true);
    });

    it('returns false for safe domains', () => {
      expect(isDomainBlocked('Page.enable')).toBe(false);
      expect(isDomainBlocked('Input.dispatchMouseEvent')).toBe(false);
    });
  });

  describe('filterCdpMessage', () => {
    it('allows messages without method (responses)', () => {
      const result = filterCdpMessage({ id: 1, result: {} });
      expect(result.action).toBe('allow');
    });

    it('allows safe domain methods', () => {
      expect(filterCdpMessage({ id: 1, method: 'Page.enable' }).action).toBe('allow');
      expect(filterCdpMessage({ id: 2, method: 'Input.dispatchMouseEvent' }).action).toBe('allow');
    });

    it('blocks dangerous domain methods', () => {
      const result = filterCdpMessage({ id: 1, method: 'Debugger.enable' });
      expect(result.action).toBe('block');
      expect(result.reason).toContain('Debugger');
    });

    it('blocks Console.enable', () => {
      const result = filterCdpMessage({ id: 1, method: 'Console.enable' });
      expect(result.action).toBe('block');
    });

    it('allows unknown domains (not on blocklist)', () => {
      const result = filterCdpMessage({ id: 1, method: 'CustomDomain.something' });
      expect(result.action).toBe('allow');
    });
  });
});
