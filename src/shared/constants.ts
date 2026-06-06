import type { CaptureConfig } from './types.js';

export const DEFAULT_CDP_HOST = 'localhost';
export const DEFAULT_CDP_PORT = 9222;
export const DEFAULT_RELAY_PORT = 3000;
export const DEFAULT_CAPTURE_CONFIG: CaptureConfig = {
  format: 'jpeg',
  quality: 70,
  maxWidth: 1920,
  maxHeight: 1080,
  everyNthFrame: 1,
};

export const SAFE_CDP_DOMAINS = ['Page', 'DOM', 'Input', 'Target', 'Browser', 'Runtime'] as const;

export const PROTOCOL_VERSION = 2;
export const BLOCKED_CDP_DOMAINS = ['Console', 'Debugger', 'HeapProfiler', 'Overlay'] as const;

export const DEFAULT_PROXY_PORT = 9223;
