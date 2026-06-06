export class StatsTracker {
  private frameTimes: number[] = [];
  private decodeTimes: number[] = [];
  private frameSizes: number[] = [];
  private windowSize = 60;
  private lastFpsCalcTime = 0;
  private currentFps = 0;

  // Task 5: dropped frame tracking (frames received but coalesced/not rendered)
  private droppedSinceLastReport = 0;

  // Task 9: ping RTT
  private lastRtt = 0;

  // Task 4: rolling histograms (last 300 samples)
  private readonly HISTOGRAM_SIZE = 300;
  private e2eLatencies: number[] = []; // sendT → recvT (network proxy)
  private paintTimes: number[] = []; // rAF paint ms

  // Task 4: debug logging
  private debugMode = false;
  private debugIntervalId: ReturnType<typeof setInterval> | null = null;

  constructor() {
    if (typeof window !== 'undefined') {
      this.debugMode = new URLSearchParams(window.location.search).get('debug') === '1';
      if (this.debugMode) {
        this.debugIntervalId = setInterval(() => this.logDebug(), 2000);
      }
    }
  }

  private logDebug(): void {
    const s = this.getStats();
    // eslint-disable-next-line no-console
    console.log(
      `[chrome-mirror] fps=${s.fps} decode=${s.decodeMs}ms p50=${s.decodeP50}ms p95=${s.decodeP95}ms ` +
        `e2eP50=${s.e2eP50}ms e2eP95=${s.e2eP95}ms rtt=${s.rttMs}ms kb/s=${s.kbps}`,
    );
  }

  recordFrame(sizeBytes: number): void {
    const now = performance.now();
    this.frameTimes.push(now);
    this.frameSizes.push(sizeBytes);

    if (this.frameTimes.length > this.windowSize) {
      this.frameTimes.shift();
      this.frameSizes.shift();
    }

    // Calculate FPS every second
    if (now - this.lastFpsCalcTime >= 1000) {
      const recentFrames = this.frameTimes.filter((t) => t > now - 1000);
      this.currentFps = recentFrames.length;
      this.lastFpsCalcTime = now;
    }
  }

  recordDecode(ms: number): void {
    this.decodeTimes.push(ms);
    if (this.decodeTimes.length > this.windowSize) {
      this.decodeTimes.shift();
    }
  }

  /** Task 4: record e2e latency (sendT → recvT proxy for network) */
  recordE2E(ms: number): void {
    this.e2eLatencies.push(ms);
    if (this.e2eLatencies.length > this.HISTOGRAM_SIZE) {
      this.e2eLatencies.shift();
    }
  }

  /** Task 4: record paint time (rAF ms) */
  recordPaint(ms: number): void {
    this.paintTimes.push(ms);
    if (this.paintTimes.length > this.HISTOGRAM_SIZE) {
      this.paintTimes.shift();
    }
  }

  recordDrop(): void {
    this.droppedSinceLastReport++;
  }

  recordRtt(ms: number): void {
    this.lastRtt = ms;
  }

  /** Task 5: rolling average decode ms for sending to server */
  getRecentDecodeMs(): number {
    if (this.decodeTimes.length === 0) return 0;
    const sum = this.decodeTimes.reduce((a, b) => a + b, 0);
    return Math.round((sum / this.decodeTimes.length) * 10) / 10;
  }

  /** Task 5: consumed and reset on each stats report */
  getAndResetDroppedSinceLast(): number {
    const n = this.droppedSinceLastReport;
    this.droppedSinceLastReport = 0;
    return n;
  }

  private percentile(sorted: number[], p: number): number {
    if (sorted.length === 0) return 0;
    return sorted[Math.floor(sorted.length * p)] ?? 0;
  }

  getStats() {
    const avgDecodeMs =
      this.decodeTimes.length > 0
        ? this.decodeTimes.reduce((a, b) => a + b, 0) / this.decodeTimes.length
        : 0;

    // Task 4: decode p50/p95
    const sortedDecode = [...this.decodeTimes].sort((a, b) => a - b);
    const decodeP50 = Math.round(this.percentile(sortedDecode, 0.5) * 10) / 10;
    const decodeP95 = Math.round(this.percentile(sortedDecode, 0.95) * 10) / 10;

    // Task 4: e2e p50/p95
    const sortedE2e = [...this.e2eLatencies].sort((a, b) => a - b);
    const e2eP50 = Math.round(this.percentile(sortedE2e, 0.5) * 10) / 10;
    const e2eP95 = Math.round(this.percentile(sortedE2e, 0.95) * 10) / 10;

    // Task 4: paint p50/p95
    const sortedPaint = [...this.paintTimes].sort((a, b) => a - b);
    const paintP50 = Math.round(this.percentile(sortedPaint, 0.5) * 10) / 10;
    const paintP95 = Math.round(this.percentile(sortedPaint, 0.95) * 10) / 10;

    const avgFrameSize =
      this.frameSizes.length > 0
        ? this.frameSizes.reduce((a, b) => a + b, 0) / this.frameSizes.length
        : 0;

    // KB/s: sum of recent frame sizes over the window duration
    const now = performance.now();
    const windowMs = this.frameTimes.length >= 2 ? now - this.frameTimes[0] : 1000;
    const recentBytes = this.frameSizes.reduce((a, b) => a + b, 0);
    const kbps = windowMs > 0 ? recentBytes / 1024 / (windowMs / 1000) : 0;

    return {
      fps: this.currentFps,
      decodeMs: Math.round(avgDecodeMs * 10) / 10,
      decodeP50,
      decodeP95,
      e2eP50,
      e2eP95,
      paintP50,
      paintP95,
      frameSizeKB: Math.round((avgFrameSize / 1024) * 10) / 10,
      totalFrames: this.frameTimes.length,
      dropsPerSec: this.droppedSinceLastReport, // snapshot (not reset here)
      kbps: Math.round(kbps),
      rttMs: Math.round(this.lastRtt),
    };
  }
}
