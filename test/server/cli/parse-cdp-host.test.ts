import { describe, it, expect } from 'vitest';
import { parseCdpHost, appendTokenToWsUrl } from '../../../src/server/cli/parse-cdp-host.js';

describe('parseCdpHost', () => {
  it('returns plain host with the given portArg when no colon present', () => {
    const result = parseCdpHost('localhost', 9222);
    expect(result).toEqual({ chromeHost: 'localhost', chromePort: 9222 });
  });

  it('extracts embedded port from host:port syntax', () => {
    const result = parseCdpHost('192.168.1.5:9333', 9222);
    expect(result).toEqual({ chromeHost: '192.168.1.5', chromePort: 9333 });
  });

  it('ignores trailing text that is not a valid port', () => {
    const result = parseCdpHost('myhost:abc', 9222);
    expect(result).toEqual({ chromeHost: 'myhost:abc', chromePort: 9222 });
  });

  it('uses last colon for IPv6-style addresses with port', () => {
    // e.g. "somehost:extra:9222" — last segment is the port
    const result = parseCdpHost('somehost:extra:9222', 9000);
    expect(result).toEqual({ chromeHost: 'somehost:extra', chromePort: 9222 });
  });

  it('treats a single leading colon as no-port (colonIdx == 0)', () => {
    const result = parseCdpHost(':9222', 9000);
    expect(result).toEqual({ chromeHost: ':9222', chromePort: 9000 });
  });

  it('uses portArg fallback when embedded port is zero', () => {
    const result = parseCdpHost('host:0', 9222);
    expect(result).toEqual({ chromeHost: 'host:0', chromePort: 9222 });
  });

  // URL-detection tests (Task 5 / Task 8)
  it('detects ws:// URL and returns wsUrl', () => {
    const result = parseCdpHost('ws://localhost:3003', 9222);
    expect(result).toEqual({ wsUrl: 'ws://localhost:3003', chromeHost: '', chromePort: 0 });
  });

  it('detects ws:// URL with token query param', () => {
    const result = parseCdpHost('ws://foo:3003?token=abc', 9222);
    expect(result).toEqual({ wsUrl: 'ws://foo:3003?token=abc', chromeHost: '', chromePort: 0 });
  });

  it('detects wss:// URL and returns wsUrl', () => {
    const result = parseCdpHost('wss://x?token=t', 9222);
    expect(result).toEqual({ wsUrl: 'wss://x?token=t', chromeHost: '', chromePort: 0 });
  });

  it('parses http:// URL to host:port', () => {
    const result = parseCdpHost('http://h:9222', 9000);
    expect(result).toEqual({ chromeHost: 'h', chromePort: 9222 });
  });

  it('parses https:// URL to host:port using URL port', () => {
    const result = parseCdpHost('https://myhost:8443', 9000);
    expect(result).toEqual({ chromeHost: 'myhost', chromePort: 8443 });
  });

  it('plain host:port still works', () => {
    const result = parseCdpHost('h:9222', 9000);
    expect(result).toEqual({ chromeHost: 'h', chromePort: 9222 });
  });

  it('plain IPv4 still works', () => {
    const result = parseCdpHost('1.2.3.4:9333', 9222);
    expect(result).toEqual({ chromeHost: '1.2.3.4', chromePort: 9333 });
  });
});

describe('appendTokenToWsUrl', () => {
  it('appends token with ? when no query string present', () => {
    expect(appendTokenToWsUrl('ws://host:3003', 'abc')).toBe('ws://host:3003?token=abc');
  });

  it('appends token with & when query string already present', () => {
    expect(appendTokenToWsUrl('ws://host:3003?foo=bar', 'abc')).toBe('ws://host:3003?foo=bar&token=abc');
  });

  it('does not duplicate token when token= already in URL', () => {
    expect(appendTokenToWsUrl('ws://host:3003?token=existing', 'new')).toBe('ws://host:3003?token=existing');
  });

  it('returns URL unchanged when token is empty', () => {
    expect(appendTokenToWsUrl('ws://host:3003', '')).toBe('ws://host:3003');
  });
});
