export interface MirrorConfig {
  cdpHost: string;
  cdpPort: number;
  relayPort: number;
  viewerPort: number;
  capture: CaptureConfig;
}

export interface CaptureConfig {
  format: 'jpeg' | 'png';
  quality: number;
  maxWidth: number;
  maxHeight: number;
  everyNthFrame: number;
}

export interface FrameMetadata {
  timestamp: number;
  offsetTop: number;
  pageScaleFactor: number;
  scrollOffsetX: number;
  scrollOffsetY: number;
  deviceWidth: number;
  deviceHeight: number;
  /** Actual JPEG pixel dimensions — undefined when provider cannot determine pre-decode */
  frameWidth?: number;
  frameHeight?: number;
  /** Server-side capture timestamp (Date.now()) — for e2e latency tracing */
  captureT?: number;
  /** Server-side send timestamp (Date.now() right before ws.send) — for e2e latency tracing */
  sendT?: number;
  /** Monotonic frame sequence number — for e2e tracing */
  seq?: number;
}

export interface Frame {
  buffer: Buffer;
  metadata: FrameMetadata;
  timestamp: number;
  sequenceNumber: number;
}

export interface CaptureStats {
  fps: number;
  avgFrameSize: number;
  currentQuality: number;
  provider: 'screencast' | 'screenshot';
  frameCount: number;
}

export interface ConnectOptions {
  host: string;
  port: number;
  secure?: boolean;
  /** Full browser-level CDP WebSocket URL (e.g. ws://localhost:3003?token=abc).
   *  When set, host/port are ignored for the actual connection. */
  wsUrl?: string;
  /** Optional auth token appended as ?token= query param. */
  token?: string;
}

export interface LaunchOptions {
  port?: number;
  userDataDir?: string;
  headless?: 'new' | false;
  windowSize?: { width: number; height: number };
  extraArgs?: string[];
  chromePath?: string;
}

export interface ChromeInstance {
  process: import('child_process').ChildProcess;
  port: number;
  wsEndpoint: string;
}
