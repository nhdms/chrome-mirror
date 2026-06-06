import { ViewerConnection } from './connection.js';
import { CanvasManager } from './canvas.js';
import { StatsTracker } from './stats.js';
import { StatusIndicator, StatsOverlay } from './ui.js';
import { InputCapture } from './input.js';

function init(): void {
  const canvasEl = document.getElementById('mirror-canvas') as HTMLCanvasElement;
  const canvasArea = document.getElementById('canvas-area')!;

  const canvas = new CanvasManager(canvasEl, canvasArea);
  const connection = new ViewerConnection();
  const stats = new StatsTracker();
  const statusUI = new StatusIndicator();
  const statsOverlay = new StatsOverlay(stats);

  const worker = canvas.initWorker();

  // Show spinner while connecting/reconnecting (Task 8)
  canvas.showSpinner();

  // Task 4: wire e2e latency recording
  connection.onE2ELatency = (ms) => stats.recordE2E(ms);

  connection.on('stateChange', (state: string) => {
    statusUI.update(state);
    if (state === 'connecting' || state === 'reconnecting') {
      canvas.showSpinner();
    }
    // Hide spinner on connected — first frame will also hide it, but cover both paths
    if (state === 'connected') {
      // Keep spinner until first frame arrives; it will be hidden there
    }
    if (state === 'disconnected') {
      canvas.showSpinner();
    }
  });

  let firstFrame = true;
  // Task 3: toolbar loaded lazily after first frame (or 500ms timeout)
  let toolbarLoaded = false;

  const loadToolbar = () => {
    if (toolbarLoaded) return;
    toolbarLoaded = true;
    import('./toolbar.js')
      .then(({ Toolbar }) => {
        const toolbar = new Toolbar(connection);
        toolbar.setInputCapture(inputCapture);
        toolbar.setCanvasManager(canvas);
        toolbar.setStatsOverlay(statsOverlay);

        connection.on('pong', (msg: any) => {
          if (typeof msg.t === 'number') {
            const rtt = performance.now() - msg.t;
            stats.recordRtt(rtt);
            toolbar.updateLatency(rtt);
          }
        });
      })
      .catch(() => {});
  };

  // Task 3: 500ms timeout fallback
  setTimeout(loadToolbar, 500);

  connection.on('frame', (data: ArrayBuffer, metadata: any) => {
    // Hide spinner on first frame (Task 8)
    if (firstFrame) {
      firstFrame = false;
      canvas.hideSpinner();
      // Task 3: load toolbar after first frame
      loadToolbar();
    }

    stats.recordFrame(data.byteLength);

    // Task 4: paint timing via rAF
    const paintStart = performance.now();

    if (worker) {
      worker.postMessage({ type: 'frame', data }, [data]);
      // rAF after worker ack records paintT (approximation)
      requestAnimationFrame(() => {
        stats.recordPaint(performance.now() - paintStart);
      });
    } else {
      // Track drops in fallback path (rAF coalescing happens inside renderFrame)
      canvas.renderFrame(data);
      requestAnimationFrame(() => {
        stats.recordPaint(performance.now() - paintStart);
      });
    }

    if (metadata) {
      canvas.setRemoteSize(
        metadata.deviceWidth || metadata.width,
        metadata.deviceHeight || metadata.height,
      );
    }
  });

  // On reconnect, reset firstFrame so spinner hides again after first new frame
  connection.on('stateChange', (state: string) => {
    if (state === 'reconnecting') {
      firstFrame = true;
    }
  });

  if (worker) {
    // Wire drop tracking: if a frame was skipped (latestFrame overwritten), stats.recordDrop()
    // The worker doesn't report drops directly; we approximate from the worker's perspective.
    // For now track drops via the frame-arrival count vs rendered count.
    worker.onmessage = (event) => {
      if (event.data.type === 'rendered') {
        stats.recordDecode(event.data.decodeMs);
        if (event.data.width && event.data.height) {
          canvas.setRemoteSize(event.data.width, event.data.height);
        }
      } else if (event.data.type === 'dropped') {
        stats.recordDrop();
      }
    };
  } else {
    // Fallback path: hook into render completion
    canvas.onRenderComplete = (ms) => {
      stats.recordDecode(ms);
    };
  }

  // Task 5: Send viewer:stats every 1s
  setInterval(() => {
    if (connection.getState() === 'connected') {
      connection.send({
        type: 'viewer:stats',
        decodeMs: stats.getRecentDecodeMs(),
        droppedSinceLast: stats.getAndResetDroppedSinceLast(),
      });
    }
  }, 1000);

  // Task 6: Send viewer:resize on connect and on canvas resize (debounced 250ms)
  const sendResize = (cssWidth: number, cssHeight: number, dpr: number) => {
    if (connection.getState() === 'connected') {
      connection.send({ type: 'viewer:resize', cssWidth, cssHeight, dpr });
    }
  };

  canvas.onResize(sendResize);

  // Send on connect
  connection.on('stateChange', (state: string) => {
    if (state === 'connected') {
      const rect = canvasEl.getBoundingClientRect();
      sendResize(
        rect.width || canvasArea.clientWidth,
        rect.height || canvasArea.clientHeight,
        window.devicePixelRatio || 1,
      );
    }
  });

  // Task 9: Ping/pong RTT — send every 2s
  setInterval(() => {
    if (connection.getState() === 'connected') {
      connection.send({ type: 'ping', t: performance.now() });
    }
  }, 2000);

  const inputCapture = new InputCapture();
  inputCapture.init(canvasEl, connection, canvas);

  connection.connect();
}

document.addEventListener('DOMContentLoaded', init);
