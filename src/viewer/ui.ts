import type { StatsTracker } from './stats.js';

export class StatusIndicator {
  private el: HTMLElement;
  private dot: HTMLElement;
  private text: HTMLElement;

  constructor() {
    this.el = document.getElementById('status')!;
    this.dot = this.el.querySelector('.status-dot')!;
    this.text = this.el.querySelector('.status-text')!;
  }

  update(state: string): void {
    this.el.className = `status ${state}`;
    const labels: Record<string, string> = {
      connected: 'Connected',
      disconnected: 'Disconnected',
      connecting: 'Connecting...',
      reconnecting: 'Reconnecting...',
    };
    this.text.textContent = labels[state] || state;
  }
}

// Task 14: stats overlay throttled to 4Hz, shows p50/p95, drops/s, KB/s, RTT
export class StatsOverlay {
  private el: HTMLElement;
  private content: HTMLElement;
  private visible = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private tracker: StatsTracker) {
    this.el = document.getElementById('stats')!;
    this.content = document.getElementById('stats-content')!;
  }

  toggle(): void {
    this.visible = !this.visible;
    this.el.classList.toggle('hidden', !this.visible);

    if (this.visible && !this.timer) {
      // 4Hz = 250ms interval
      this.timer = setInterval(() => this.render(), 250);
      this.render();
    } else if (!this.visible && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private render(): void {
    const s = this.tracker.getStats();
    this.content.innerHTML = [
      `FPS: ${s.fps}`,
      `Decode p50: ${s.decodeP50}ms  p95: ${s.decodeP95}ms`,
      `E2E p50: ${s.e2eP50}ms  p95: ${s.e2eP95}ms`,
      `Drops/s: ${s.dropsPerSec}`,
      `KB/s: ${s.kbps}`,
      `RTT: ${s.rttMs}ms`,
    ].join('<br>');
  }

  destroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
