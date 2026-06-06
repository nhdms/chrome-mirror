import { spawn, type ChildProcess } from 'child_process';
import { existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { LaunchOptions, ChromeInstance } from '../../shared/types.js';
import { DEFAULT_CDP_PORT } from '../../shared/constants.js';

const CHROME_PATHS: Record<string, string[]> = {
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ],
  linux: [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    '/snap/bin/chromium',
  ],
  win32: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
  ],
};

export function findChromePath(): string | null {
  const platform = process.platform;
  const paths = CHROME_PATHS[platform] || [];
  for (const p of paths) {
    if (p && existsSync(p)) return p;
  }
  return null;
}

export function buildLaunchArgs(options: LaunchOptions = {}): string[] {
  const port = options.port ?? DEFAULT_CDP_PORT;
  const userDataDir = options.userDataDir ?? join(tmpdir(), `chrome-mirror-profile-${port}`);
  const windowSize = options.windowSize ?? { width: 1920, height: 1080 };

  const args: string[] = [
    `--remote-debugging-port=${port}`,
    '--disable-blink-features=AutomationControlled',
    `--user-data-dir=${userDataDir}`,
    `--window-size=${windowSize.width},${windowSize.height}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
  ];

  if (options.headless === 'new') {
    args.push('--headless=new');
  }
  // If headless is false or undefined, don't add --headless flag (visible browser)

  if (options.extraArgs) {
    args.push(...options.extraArgs);
  }

  return args;
}

async function waitForCdpEndpoint(host: string, port: number, timeoutMs = 10000): Promise<string> {
  const start = Date.now();
  const url = `http://${host}:${port}/json/version`;

  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        const data = (await res.json()) as { webSocketDebuggerUrl: string };
        return data.webSocketDebuggerUrl;
      }
    } catch {
      // Chrome not ready yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  throw new Error(`Chrome CDP endpoint not available at ${url} after ${timeoutMs}ms`);
}

export async function launchChrome(options: LaunchOptions = {}): Promise<ChromeInstance> {
  const chromePath = options.chromePath ?? findChromePath();
  if (!chromePath) {
    throw new Error('Chrome not found. Provide chromePath in options or install Chrome.');
  }

  const port = options.port ?? DEFAULT_CDP_PORT;
  const args = buildLaunchArgs(options);

  return new Promise<ChromeInstance>((resolve, reject) => {
    const proc: ChildProcess = spawn(chromePath, args, {
      detached: false,
      stdio: 'ignore',
    });

    proc.once('error', (err) => {
      reject(new Error(`Failed to launch Chrome: ${err.message}`));
    });

    waitForCdpEndpoint('localhost', port)
      .then((wsEndpoint) => resolve({ process: proc, port, wsEndpoint }))
      .catch(reject);
  });
}
