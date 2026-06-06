import { describe, it, expect } from 'vitest';
import { StealthClient } from '../../../src/server/cdp/stealth-client.js';

describe('StealthClient', () => {
  it('creates with default options', () => {
    const client = new StealthClient();
    expect(client.connected).toBe(false);
  });

  it('creates with custom options', () => {
    const client = new StealthClient({ host: '127.0.0.1', port: 9333 });
    expect(client.connected).toBe(false);
  });

  it('rejects send when not connected', async () => {
    const client = new StealthClient();
    await expect(client.send('Page.enable')).rejects.toThrow('Not connected');
  });

  it('rejects send for blocked domains', async () => {
    const client = new StealthClient();
    // Mock a connected state by setting internal client
    // We test the domain validation logic
    (client as any).client = {}; // Fake client to bypass "not connected"
    (client as any)._connected = true;

    await expect(client.send('Console.enable')).rejects.toThrow('Blocked');
    await expect(client.send('Debugger.enable')).rejects.toThrow('Blocked');
    await expect(client.send('HeapProfiler.enable')).rejects.toThrow('Blocked');
  });

  it('throws when subscribing to blocked domain events', () => {
    const client = new StealthClient();
    expect(() => client.on('Console.messageAdded', () => {})).toThrow('blocked');
  });

  it('allows subscribing to safe domain events', () => {
    const client = new StealthClient();
    // Should not throw — no client connected so it just registers
    expect(() => client.on('connected', () => {})).not.toThrow();
  });
});
