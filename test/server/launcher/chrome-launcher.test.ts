import { describe, it, expect } from 'vitest';
import { buildLaunchArgs, findChromePath } from '../../../src/server/launcher/chrome-launcher.js';

describe('ChromeLauncher', () => {
  describe('buildLaunchArgs', () => {
    it('includes stealth flags by default', () => {
      const args = buildLaunchArgs();
      expect(args).toContain('--disable-blink-features=AutomationControlled');
      expect(args).toContain('--no-first-run');
      expect(args).toContain('--no-default-browser-check');
    });

    it('includes remote debugging port', () => {
      const args = buildLaunchArgs({ port: 9333 });
      expect(args).toContain('--remote-debugging-port=9333');
    });

    it('defaults to port 9222', () => {
      const args = buildLaunchArgs();
      expect(args).toContain('--remote-debugging-port=9222');
    });

    it('adds headless=new when requested', () => {
      const args = buildLaunchArgs({ headless: 'new' });
      expect(args).toContain('--headless=new');
    });

    it('does not add --headless when headless is false', () => {
      const args = buildLaunchArgs({ headless: false });
      expect(args.some(a => a.includes('headless'))).toBe(false);
    });

    it('includes user-data-dir', () => {
      const args = buildLaunchArgs({ userDataDir: '/tmp/test-profile' });
      expect(args).toContain('--user-data-dir=/tmp/test-profile');
    });

    it('includes window size', () => {
      const args = buildLaunchArgs({ windowSize: { width: 1280, height: 720 } });
      expect(args).toContain('--window-size=1280,720');
    });

    it('appends extra args', () => {
      const args = buildLaunchArgs({ extraArgs: ['--mute-audio', '--disable-gpu'] });
      expect(args).toContain('--mute-audio');
      expect(args).toContain('--disable-gpu');
    });
  });

  describe('findChromePath', () => {
    it('returns a string or null', () => {
      const result = findChromePath();
      expect(result === null || typeof result === 'string').toBe(true);
    });
  });
});
