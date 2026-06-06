#!/usr/bin/env node
import { Command } from 'commander';
import { MirrorSession, DEFAULT_SESSION_CONFIG } from './session.js';
import { launchChrome } from '../launcher/chrome-launcher.js';
import { setGlobalLogLevel, createLogger } from './logger.js';
import { parseCdpHost } from './parse-cdp-host.js';

const log = createLogger('CLI');

const program = new Command();

program
  .name('chrome-mirror')
  .description('Mirror a Chrome browser via CDP without detection')
  .version('0.1.0');

// Global options
program
  .option('--log-level <level>', 'log level (debug|info|warn|error)', 'info')
  .option('-v, --verbose', 'enable debug logging')
  .hook('preAction', (thisCommand) => {
    const opts = thisCommand.opts();
    if (opts.verbose) {
      setGlobalLogLevel('debug');
    } else if (opts.logLevel) {
      setGlobalLogLevel(opts.logLevel);
    }
  });

// mirror command (primary)
program
  .command('mirror')
  .description('Launch Chrome and start mirroring (default command)')
  .option(
    '-p, --port <number>',
    'relay server port',
    process.env.PORT || String(DEFAULT_SESSION_CONFIG.relayPort),
  )
  .option('--cdp-port <number>', 'Chrome CDP port', String(DEFAULT_SESSION_CONFIG.chromePort))
  .option('--cdp-host <host>', 'Chrome CDP host, host:port, or ws:// URL', DEFAULT_SESSION_CONFIG.chromeHost)
  .option('--cdp-url <url>', 'Full browser-level CDP WebSocket URL (e.g. ws://localhost:3003?token=abc)')
  .option('--cdp-token <token>', 'Auth token appended as ?token= to the CDP WS URL')
  .option(
    '-q, --quality <number>',
    'JPEG quality (0-100)',
    String(DEFAULT_SESSION_CONFIG.captureQuality),
  )
  .option('-w, --width <number>', 'max capture width', String(DEFAULT_SESSION_CONFIG.maxWidth))
  .option('-h, --height <number>', 'max capture height', String(DEFAULT_SESSION_CONFIG.maxHeight))
  .option('--headless', 'run Chrome in headless mode')
  .option('--no-input', 'disable input forwarding')
  .option('--no-open', "don't auto-open viewer in browser")
  .option('--chrome-path <path>', 'path to Chrome binary')
  .option('--user-data-dir <path>', 'Chrome user data directory')
  .option('--url <url>', 'URL to navigate to after launch')
  .option('--proxy', 'enable CDP proxy filter')
  .action(async (opts) => {
    // Precedence: --cdp-url > --cdp-host (when it looks like a ws:// URL) > host:port
    let chromeWsUrl: string | undefined;
    let chromeHost: string;
    let chromePort: number;
    if (opts.cdpUrl) {
      chromeWsUrl = opts.cdpUrl;
      chromeHost = DEFAULT_SESSION_CONFIG.chromeHost;
      chromePort = DEFAULT_SESSION_CONFIG.chromePort;
    } else {
      const parsed = parseCdpHost(opts.cdpHost, parseInt(opts.cdpPort));
      if (parsed.wsUrl) {
        chromeWsUrl = parsed.wsUrl;
        chromeHost = DEFAULT_SESSION_CONFIG.chromeHost;
        chromePort = DEFAULT_SESSION_CONFIG.chromePort;
      } else {
        chromeHost = parsed.chromeHost;
        chromePort = parsed.chromePort;
      }
    }
    const session = new MirrorSession({
      relayPort: parseInt(opts.port),
      chromeHost,
      chromePort,
      chromeWsUrl,
      chromeToken: opts.cdpToken,
      captureQuality: parseInt(opts.quality),
      maxWidth: parseInt(opts.width),
      maxHeight: parseInt(opts.height),
      headless: opts.headless ? 'new' : false,
      inputEnabled: opts.input !== false,
      noOpen: opts.open === false,
      chromePath: opts.chromePath,
      userDataDir: opts.userDataDir,
      url: opts.url,
      useProxy: opts.proxy || false,
      connectOnly: false,
    });

    setupShutdown(session);

    try {
      await session.start();
    } catch (err) {
      log.error(`${(err as Error).message}`);
      process.exit(1);
    }
  });

// connect command
program
  .command('connect')
  .description('Connect to an existing Chrome instance')
  .option('--cdp-port <number>', 'Chrome CDP port', String(DEFAULT_SESSION_CONFIG.chromePort))
  .option('--cdp-host <host>', 'Chrome CDP host, host:port, or ws:// URL', DEFAULT_SESSION_CONFIG.chromeHost)
  .option('--cdp-url <url>', 'Full browser-level CDP WebSocket URL (e.g. ws://localhost:3003?token=abc)')
  .option('--cdp-token <token>', 'Auth token appended as ?token= to the CDP WS URL')
  .option(
    '-p, --port <number>',
    'relay server port',
    process.env.PORT || String(DEFAULT_SESSION_CONFIG.relayPort),
  )
  .option('-q, --quality <number>', 'JPEG quality', String(DEFAULT_SESSION_CONFIG.captureQuality))
  .option('--no-input', 'disable input forwarding')
  .option('--no-open', "don't auto-open viewer")
  .option('--proxy', 'enable CDP proxy filter')
  .action(async (opts) => {
    // Precedence: --cdp-url > --cdp-host (when it looks like a ws:// URL) > host:port
    let chromeWsUrl: string | undefined;
    let chromeHost: string;
    let chromePort: number;
    if (opts.cdpUrl) {
      chromeWsUrl = opts.cdpUrl;
      chromeHost = DEFAULT_SESSION_CONFIG.chromeHost;
      chromePort = DEFAULT_SESSION_CONFIG.chromePort;
    } else {
      const parsed = parseCdpHost(opts.cdpHost, parseInt(opts.cdpPort));
      if (parsed.wsUrl) {
        chromeWsUrl = parsed.wsUrl;
        chromeHost = DEFAULT_SESSION_CONFIG.chromeHost;
        chromePort = DEFAULT_SESSION_CONFIG.chromePort;
      } else {
        chromeHost = parsed.chromeHost;
        chromePort = parsed.chromePort;
      }
    }
    const session = new MirrorSession({
      chromeHost,
      chromePort,
      chromeWsUrl,
      chromeToken: opts.cdpToken,
      relayPort: parseInt(opts.port),
      captureQuality: parseInt(opts.quality),
      inputEnabled: opts.input !== false,
      noOpen: opts.open === false,
      useProxy: opts.proxy || false,
      connectOnly: true,
    });

    setupShutdown(session);

    try {
      await session.start();
    } catch (err) {
      log.error(`${(err as Error).message}`);
      process.exit(1);
    }
  });

// launch command
program
  .command('launch')
  .description('Launch Chrome with stealth flags (no mirroring)')
  .option('--cdp-port <number>', 'CDP debugging port', String(DEFAULT_SESSION_CONFIG.chromePort))
  .option('--headless', 'run in headless mode')
  .option('--chrome-path <path>', 'path to Chrome binary')
  .option('--user-data-dir <path>', 'user data directory')
  .option('--url <url>', 'URL to open')
  .action(async (opts) => {
    try {
      const instance = await launchChrome({
        port: parseInt(opts.cdpPort),
        headless: opts.headless ? 'new' : false,
        chromePath: opts.chromePath,
        userDataDir: opts.userDataDir,
      });

      log.info(`Chrome launched`);
      log.info(`  CDP: ws://localhost:${instance.port}`);
      log.info(`  WS:  ${instance.wsEndpoint}`);
      log.info(`\nPress Ctrl+C to stop Chrome`);

      // Navigate if URL provided
      if (opts.url) {
        const CDP = (await import('chrome-remote-interface')).default;
        const client = await CDP({ port: instance.port });
        await client.Page.enable();
        await client.Page.navigate({ url: opts.url });
        await client.close();
      }

      // Keep alive until SIGINT
      process.on('SIGINT', () => {
        log.info('Stopping Chrome...');
        try {
          instance.process.kill();
        } catch {
          /* ignore */
        }
        process.exit(0);
      });
    } catch (err) {
      log.error(`${(err as Error).message}`);
      process.exit(1);
    }
  });

function setupShutdown(session: MirrorSession): void {
  let shutdownCount = 0;

  const shutdown = async () => {
    shutdownCount++;
    if (shutdownCount > 1) {
      log.warn('Force exit');
      process.exit(1);
    }
    try {
      await session.shutdown();
      process.exit(0);
    } catch {
      process.exit(1);
    }
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  process.on('uncaughtException', async (err) => {
    log.error(`Uncaught: ${err.message}`);
    try {
      await session.shutdown();
      process.exit(0);
    } catch {
      process.exit(1);
    }
  });

  process.on('unhandledRejection', (reason) => {
    log.error(`Unhandled rejection: ${reason}`);
  });
}

// Default to mirror command when no subcommand given
program.action(async () => {
  // Run mirror command with defaults
  await program.parseAsync(['node', 'chrome-mirror', 'mirror', ...process.argv.slice(2)]);
});

program.parse();
