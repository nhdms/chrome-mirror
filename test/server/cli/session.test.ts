import { describe, it, expect } from 'vitest';
import { MirrorSession, DEFAULT_SESSION_CONFIG } from '../../../src/server/cli/session.js';

describe('MirrorSession', () => {
  it('creates with default config', () => {
    const session = new MirrorSession();
    expect(session.isRunning).toBe(false);
  });

  it('creates with custom config', () => {
    const session = new MirrorSession({ relayPort: 4000 });
    expect(session.isRunning).toBe(false);
  });

  it('default config has expected values', () => {
    expect(DEFAULT_SESSION_CONFIG.chromePort).toBe(9222);
    expect(DEFAULT_SESSION_CONFIG.relayPort).toBe(3000);
    expect(DEFAULT_SESSION_CONFIG.captureQuality).toBe(70);
    expect(DEFAULT_SESSION_CONFIG.inputEnabled).toBe(true);
    expect(DEFAULT_SESSION_CONFIG.headless).toBe(false);
  });

  it('shutdown is safe to call when not started', async () => {
    const session = new MirrorSession();
    await session.shutdown(); // Should not throw
    expect(session.isRunning).toBe(false);
  });
});
