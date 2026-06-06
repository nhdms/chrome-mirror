import { WebSocketServer, WebSocket } from 'ws';
import { filterCdpMessage } from './domain-filter.js';
import { DEFAULT_CDP_PORT, DEFAULT_PROXY_PORT } from '../../shared/constants.js';

export interface CdpProxyOptions {
  listenPort: number;
  targetHost: string;
  targetPort: number;
}

interface ProxyConnection {
  clientWs: WebSocket;
  chromeWs: WebSocket;
}

export class CdpProxy {
  private wss: WebSocketServer | null = null;
  private connections: Set<ProxyConnection> = new Set();
  private options: CdpProxyOptions;

  constructor(options?: Partial<CdpProxyOptions>) {
    this.options = {
      listenPort: options?.listenPort ?? DEFAULT_PROXY_PORT,
      targetHost: options?.targetHost ?? 'localhost',
      targetPort: options?.targetPort ?? DEFAULT_CDP_PORT,
    };
  }

  async start(): Promise<void> {
    this.wss = new WebSocketServer({ port: this.options.listenPort });

    this.wss.on('connection', async (clientWs, req) => {
      // Extract target path from request URL — client connects to ws://proxy:9223/devtools/page/XXX
      const targetPath = req.url || '/';

      // Connect to Chrome's actual CDP endpoint
      const chromeWsUrl = `ws://${this.options.targetHost}:${this.options.targetPort}${targetPath}`;
      const chromeWs = new WebSocket(chromeWsUrl);

      const connection: ProxyConnection = { clientWs, chromeWs };
      this.connections.add(connection);

      chromeWs.on('open', () => {
        // Chrome → Client: forward all messages unmodified
        chromeWs.on('message', (data) => {
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(data);
          }
        });
      });

      // Client → Chrome: filter dangerous commands
      clientWs.on('message', (data) => {
        try {
          const message = JSON.parse(data.toString()) as {
            id?: unknown;
            method?: string;
            [key: string]: unknown;
          };
          const result = filterCdpMessage(message);

          if (result.action === 'block') {
            // Send error response back to client
            const errorResponse = {
              id: message.id,
              error: {
                code: -32601,
                message: result.reason || 'Method blocked by CDP proxy',
              },
            };
            clientWs.send(JSON.stringify(errorResponse));
            return;
          }

          // Forward allowed messages to Chrome
          if (chromeWs.readyState === WebSocket.OPEN) {
            chromeWs.send(data);
          }
        } catch {
          // If we can't parse, forward as-is (could be binary)
          if (chromeWs.readyState === WebSocket.OPEN) {
            chromeWs.send(data);
          }
        }
      });

      // Cleanup on either side closing
      const cleanup = () => {
        this.connections.delete(connection);
        if (clientWs.readyState === WebSocket.OPEN) clientWs.close();
        if (chromeWs.readyState === WebSocket.OPEN) chromeWs.close();
      };

      clientWs.on('close', cleanup);
      chromeWs.on('close', cleanup);
      clientWs.on('error', cleanup);
      chromeWs.on('error', cleanup);
    });

    return new Promise((resolve) => {
      this.wss!.on('listening', resolve);
    });
  }

  async stop(): Promise<void> {
    // Close all proxy connections
    for (const conn of this.connections) {
      if (conn.clientWs.readyState === WebSocket.OPEN) conn.clientWs.close();
      if (conn.chromeWs.readyState === WebSocket.OPEN) conn.chromeWs.close();
    }
    this.connections.clear();

    if (this.wss) {
      await new Promise<void>((resolve) => {
        this.wss!.close(() => resolve());
      });
      this.wss = null;
    }
  }

  get connectionCount(): number {
    return this.connections.size;
  }
}
