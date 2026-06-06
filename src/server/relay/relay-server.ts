import { createServer, type Server } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { EventEmitter } from 'events';
import type { Frame } from '../../shared/types.js';
import { DEFAULT_RELAY_PORT } from '../../shared/constants.js';
import { MessageType } from '../../shared/protocol.js';
import { FrameBuffer } from './frame-buffer.js';
import { ViewerManager } from './viewer-manager.js';
import { InputRouter, type InputEvent } from './input-router.js';
import { StaticServer } from './static-server.js';

export interface RelayOptions {
  port?: number;
  staticDir?: string;
  host?: string;
}

export interface RelayStats {
  viewers: number;
  framesBroadcast: number;
  bytesSent: number;
}

/** Task 5: callback to supply capture-side metrics for /metrics endpoint */
export interface MetricsProvider {
  quality: number;
  fps: number;
}

export class RelayServer extends EventEmitter {
  private httpServer: Server | null = null;
  private wss: WebSocketServer | null = null;
  private frameBuffer = new FrameBuffer();
  private viewerManager = new ViewerManager();
  private inputRouter = new InputRouter();
  private staticServer: StaticServer;
  private options: Required<RelayOptions>;
  private framesBroadcast = 0;
  private startedAt = Date.now();
  private metricsProvider: (() => MetricsProvider) | null = null;

  constructor(options?: RelayOptions) {
    super();
    this.options = {
      port: options?.port ?? DEFAULT_RELAY_PORT,
      staticDir: options?.staticDir ?? 'dist/viewer',
      host: options?.host ?? 'localhost',
    };
    this.staticServer = new StaticServer(this.options.staticDir);

    // Forward input events
    this.inputRouter.on('mouse', (e: InputEvent) => this.emit('input:mouse', e));
    this.inputRouter.on('keyboard', (e: InputEvent) => this.emit('input:keyboard', e));
    this.inputRouter.on('scroll', (e: InputEvent) => this.emit('input:scroll', e));
    this.inputRouter.on('control', (e: InputEvent) => this.emit('input:control', e));
  }

  /** Task 5: set a callback that supplies capture-side metrics for /metrics */
  setMetricsProvider(fn: () => MetricsProvider): void {
    this.metricsProvider = fn;
  }

  private handleMetrics(res: import('http').ServerResponse): void {
    const viewers = this.viewerManager.getViewers();
    const uptime = Math.floor((Date.now() - this.startedAt) / 1000);
    const capture = this.metricsProvider ? this.metricsProvider() : { quality: 0, fps: 0 };

    const lines: string[] = [
      '# HELP chrome_mirror_viewers_total Current viewer count',
      '# TYPE chrome_mirror_viewers_total gauge',
      `chrome_mirror_viewers_total ${viewers.length}`,
      '',
      '# HELP chrome_mirror_frames_sent_total Frames sent per viewer',
      '# TYPE chrome_mirror_frames_sent_total counter',
      ...viewers.map((v) => `chrome_mirror_frames_sent_total{viewer="${v.id}"} ${v.framesSent}`),
      '',
      '# HELP chrome_mirror_frames_skipped_total Frames skipped (backpressure) per viewer',
      '# TYPE chrome_mirror_frames_skipped_total counter',
      ...viewers.map(
        (v) => `chrome_mirror_frames_skipped_total{viewer="${v.id}"} ${v.framesSkipped}`,
      ),
      '',
      '# HELP chrome_mirror_avg_frame_bytes EMA of frame size per viewer',
      '# TYPE chrome_mirror_avg_frame_bytes gauge',
      ...viewers.map(
        (v) => `chrome_mirror_avg_frame_bytes{viewer="${v.id}"} ${Math.round(v.avgFrameBytes)}`,
      ),
      '',
      '# HELP chrome_mirror_quality_current Current capture quality',
      '# TYPE chrome_mirror_quality_current gauge',
      `chrome_mirror_quality_current ${capture.quality}`,
      '',
      '# HELP chrome_mirror_capture_fps Current capture FPS',
      '# TYPE chrome_mirror_capture_fps gauge',
      `chrome_mirror_capture_fps ${capture.fps}`,
      '',
      '# HELP chrome_mirror_uptime_seconds Server uptime in seconds',
      '# TYPE chrome_mirror_uptime_seconds counter',
      `chrome_mirror_uptime_seconds ${uptime}`,
      '',
    ];

    const body = lines.join('\n');
    res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4' });
    res.end(body);
  }

  async start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.httpServer = createServer((req, res) => {
        if (req.method === 'GET' && req.url === '/metrics') {
          this.handleMetrics(res);
          return;
        }
        this.staticServer.handleRequest(req, res);
      });

      this.wss = new WebSocketServer({ server: this.httpServer, perMessageDeflate: false });

      this.wss.on('connection', (ws) => {
        const viewer = this.viewerManager.addViewer(ws);
        this.emit('viewer:connected', viewer.id);

        // Send latest frame immediately using ViewerManager (consistent wire format)
        const latestFrame = this.frameBuffer.getFrame();
        if (latestFrame) {
          this.viewerManager.sendInitialFrame(ws, latestFrame);
        }

        // Handle viewer messages
        ws.on('message', (data, isBinary) => {
          if (isBinary) {
            // Binary messages are always input events.
            const buf: Buffer = Array.isArray(data) ? Buffer.concat(data) : (data as Buffer);
            this.inputRouter.handleBinary(viewer.id, buf);
            return;
          }

          const text = (data as Buffer).toString();
          // Try to parse new viewer message types before passing to input router
          try {
            const msg = JSON.parse(text);
            if (msg?.type === MessageType.VIEWER_STATS) {
              this.emit('viewer:stats', {
                viewerId: viewer.id,
                decodeMs: msg.decodeMs as number,
                droppedSinceLast: msg.droppedSinceLast as number,
              });
              return;
            }
            if (msg?.type === MessageType.VIEWER_RESIZE) {
              this.emit('viewer:resize', {
                viewerId: viewer.id,
                width: msg.cssWidth as number,
                height: msg.cssHeight as number,
                dpr: msg.dpr as number,
              });
              return;
            }
            // Task 9: ping/pong RTT — echo t back to same viewer
            if (msg?.type === 'ping') {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'pong', t: msg.t }));
              }
              return;
            }
          } catch {
            // Not JSON or missing type — fall through to input router
          }
          this.inputRouter.handleMessage(viewer.id, text);
        });

        ws.on('close', () => {
          this.inputRouter.dropViewer(viewer.id);
          this.viewerManager.removeViewer(viewer.id);
          this.emit('viewer:disconnected', viewer.id);
        });

        ws.on('error', () => {
          this.viewerManager.removeViewer(viewer.id);
        });
      });

      this.viewerManager.startHeartbeat();

      const tryListen = (port: number, attemptsLeft: number): void => {
        const onError = (err: NodeJS.ErrnoException): void => {
          if (err.code === 'EADDRINUSE' && attemptsLeft > 0) {
            this.httpServer!.removeListener('error', onError);
            tryListen(port + 1, attemptsLeft - 1);
            return;
          }
          reject(err);
        };
        this.httpServer!.once('error', onError);
        this.httpServer!.listen(port, this.options.host, () => {
          this.httpServer!.removeListener('error', onError);
          this.options.port = port;
          resolve();
        });
      };
      tryListen(this.options.port, 10);
    });
  }

  onFrame(frame: Frame): void {
    this.frameBuffer.setFrame(frame);
    this.viewerManager.broadcastFrame(frame);
    this.framesBroadcast++;
  }

  async stop(): Promise<void> {
    this.inputRouter.stop();
    this.viewerManager.stopHeartbeat();
    this.viewerManager.disconnectAll();

    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }

    if (this.httpServer) {
      await new Promise<void>((resolve) => {
        this.httpServer!.close(() => resolve());
      });
      this.httpServer = null;
    }
  }

  getStats(): RelayStats {
    return {
      viewers: this.viewerManager.viewerCount,
      framesBroadcast: this.framesBroadcast,
      bytesSent: 0, // TODO: track actual bytes
    };
  }

  sendToViewer(viewerId: string, message: object): void {
    this.viewerManager.sendToViewer(viewerId, JSON.stringify(message));
  }

  broadcastControlEvent(event: string, payload: Record<string, unknown>): void {
    this.viewerManager.broadcastText(
      JSON.stringify({ type: MessageType.CONTROL_EVENT, event, ...payload }),
    );
  }

  get port(): number {
    // When started with port 0, read the OS-assigned port from the server address
    const addr = this.httpServer?.address();
    if (addr && typeof addr === 'object' && addr.port) {
      return addr.port;
    }
    return this.options.port;
  }
}
