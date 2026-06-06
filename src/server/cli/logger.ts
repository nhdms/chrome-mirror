export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
const COLORS: Record<LogLevel, string> = {
  debug: '\x1b[90m',
  info: '\x1b[36m',
  warn: '\x1b[33m',
  error: '\x1b[31m',
};
const RESET = '\x1b[0m';

export class Logger {
  private component: string;
  private level: number;

  constructor(component: string, level: LogLevel = 'info') {
    this.component = component;
    this.level = LEVELS[level];
  }

  debug(msg: string, ...args: unknown[]): void {
    this.log('debug', msg, ...args);
  }
  info(msg: string, ...args: unknown[]): void {
    this.log('info', msg, ...args);
  }
  warn(msg: string, ...args: unknown[]): void {
    this.log('warn', msg, ...args);
  }
  error(msg: string, ...args: unknown[]): void {
    this.log('error', msg, ...args);
  }

  private log(level: LogLevel, msg: string, ...args: unknown[]): void {
    if (LEVELS[level] < this.level) return;
    const time = new Date().toLocaleTimeString();
    const color = COLORS[level];
    const prefix = `${color}[${time}] [${this.component}]${RESET}`;
    console.log(`${prefix} ${msg}`, ...args);
  }
}

let globalLevel: LogLevel = 'info';

export function setGlobalLogLevel(level: LogLevel): void {
  globalLevel = level;
}

export function createLogger(component: string): Logger {
  return new Logger(component, globalLevel);
}
