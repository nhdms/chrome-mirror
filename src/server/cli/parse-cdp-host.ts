/**
 * Parse a CDP host argument into a connection descriptor.
 *
 * Supported input formats:
 *   ws://host:port[?token=…]   — full browser-level WebSocket URL (direct connect, no HTTP discovery)
 *   wss://host:port[?token=…]  — same over TLS
 *   http://host:port            — parsed to host:port
 *   https://host:port           — parsed to host:port
 *   host:port                   — plain host with embedded port
 *   host                        — plain host, use portArg as fallback port
 *
 * When a ws:// / wss:// URL is detected the return value has `wsUrl` set and
 * `chromeHost` / `chromePort` left undefined (and vice-versa for host:port inputs).
 */
export function parseCdpHost(
  hostArg: string,
  portArg: number,
): { wsUrl?: string; chromeHost: string; chromePort: number } {
  // ws:// or wss:// → direct WebSocket URL
  if (/^wss?:\/\//i.test(hostArg)) {
    return { wsUrl: hostArg, chromeHost: '', chromePort: 0 };
  }

  // http:// or https:// → extract host:port
  if (/^https?:\/\//i.test(hostArg)) {
    try {
      const u = new URL(hostArg);
      const host = u.hostname;
      const port = u.port ? parseInt(u.port, 10) : portArg;
      return { chromeHost: host, chromePort: port };
    } catch {
      // fall through to plain host:port handling
    }
  }

  // Plain "host" or "host:port"
  const colonIdx = hostArg.lastIndexOf(':');
  if (colonIdx > 0) {
    const maybePart = hostArg.slice(colonIdx + 1);
    const parsed = parseInt(maybePart, 10);
    if (!isNaN(parsed) && parsed > 0) {
      return { chromeHost: hostArg.slice(0, colonIdx), chromePort: parsed };
    }
  }
  return { chromeHost: hostArg, chromePort: portArg };
}

/**
 * Append a token query parameter to a WebSocket URL.
 * If token is already present in the URL it is not duplicated.
 */
export function appendTokenToWsUrl(wsUrl: string, token: string): string {
  if (!token) return wsUrl;
  if (wsUrl.includes('token=')) return wsUrl;
  const sep = wsUrl.includes('?') ? '&' : '?';
  return `${wsUrl}${sep}token=${encodeURIComponent(token)}`;
}
