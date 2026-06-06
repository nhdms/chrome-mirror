/**
 * Frame throughput benchmark — skipped by default in CI.
 *
 * To run manually:
 *   BENCH=1 npx vitest run test/bench --no-coverage
 *
 * The test asserts >=150 frames/sec broadcast capacity (300 frames in <2s).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { WebSocket } from 'ws';
import { RelayServer } from '../../src/server/relay/relay-server.js';
import type { Frame } from '../../src/shared/types.js';

const SKIP = process.env['BENCH'] !== '1';

function makeFakeFrame(seq: number): Frame {
  // ~100KB fake JPEG buffer
  return {
    buffer: Buffer.alloc(100 * 1024, 0xff),
    metadata: {
      timestamp: Date.now(),
      offsetTop: 0,
      pageScaleFactor: 1,
      scrollOffsetX: 0,
      scrollOffsetY: 0,
      deviceWidth: 1920,
      deviceHeight: 1080,
    },
    timestamp: Date.now(),
    sequenceNumber: seq,
  };
}

describe.skipIf(SKIP)('frame throughput benchmark', () => {
  let relay: RelayServer | null = null;

  afterEach(async () => {
    if (relay) {
      await relay.stop();
      relay = null;
    }
  });

  it('broadcasts 300 frames in under 2 seconds (>=150 fps capacity)', async () => {
    relay = new RelayServer({ port: 0, host: '127.0.0.1' });
    await relay.start();

    const port = relay.port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);

    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });

    // Send viewer:resize so relay knows the viewport
    ws.send(JSON.stringify({ type: 'viewer:resize', cssWidth: 1920, cssHeight: 1080, dpr: 1 }));

    let received = 0;
    ws.on('message', () => {
      received++;
    });

    const FRAME_COUNT = 300;
    const start = Date.now();

    for (let i = 0; i < FRAME_COUNT; i++) {
      relay.onFrame(makeFakeFrame(i));
    }

    // Wait until all frames received or timeout
    await new Promise<void>((resolve) => {
      const check = setInterval(() => {
        if (received >= FRAME_COUNT) {
          clearInterval(check);
          resolve();
        }
      }, 10);
      setTimeout(() => {
        clearInterval(check);
        resolve();
      }, 3000);
    });

    const elapsed = Date.now() - start;
    ws.close();

    // Assert throughput
    expect(elapsed).toBeLessThan(2000);
    expect(received).toBeGreaterThanOrEqual(FRAME_COUNT);
  });
});
