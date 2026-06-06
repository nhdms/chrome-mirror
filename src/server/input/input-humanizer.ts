export interface HumanizerConfig {
  enabled: boolean;
  jitterPx: number;
  delayVarianceRatio: number;
}

interface Point {
  x: number;
  y: number;
}

const DEFAULT_CONFIG: HumanizerConfig = {
  enabled: false,
  jitterPx: 1.5,
  delayVarianceRatio: 0.2,
};

export class InputHumanizer {
  private config: HumanizerConfig;

  constructor(config?: Partial<HumanizerConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  get enabled(): boolean {
    return this.config.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.config.enabled = enabled;
  }

  addJitter(x: number, y: number): Point {
    if (!this.config.enabled) return { x, y };
    const jitter = this.config.jitterPx;
    return {
      x: x + gaussianRandom() * jitter,
      y: y + gaussianRandom() * jitter,
    };
  }

  humanizeDelay(baseMs: number): number {
    if (!this.config.enabled) return baseMs;
    const variance = this.config.delayVarianceRatio;
    const factor = 1 + gaussianRandom() * variance;
    return Math.max(baseMs * 0.5, Math.min(baseMs * 2.0, baseMs * factor));
  }

  generateMousePath(from: Point, to: Point, steps = 10): Point[] {
    if (!this.config.enabled) return [to];

    const points: Point[] = [];
    // Quadratic bezier with random control point
    const cx = (from.x + to.x) / 2 + gaussianRandom() * 20;
    const cy = (from.y + to.y) / 2 + gaussianRandom() * 20;

    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const mt = 1 - t;
      const x = mt * mt * from.x + 2 * mt * t * cx + t * t * to.x;
      const y = mt * mt * from.y + 2 * mt * t * cy + t * t * to.y;
      points.push(this.addJitter(x, y));
    }

    return points;
  }
}

// Box-Muller transform for gaussian random
function gaussianRandom(): number {
  let u = 0,
    v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}
