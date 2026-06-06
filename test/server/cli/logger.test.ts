import { describe, it, expect } from 'vitest';
import { Logger } from '../../../src/server/cli/logger.js';

describe('Logger', () => {
  it('creates with default level', () => {
    const log = new Logger('Test');
    expect(log).toBeDefined();
  });

  it('creates with specific level', () => {
    const log = new Logger('Test', 'debug');
    expect(log).toBeDefined();
  });

  it('has all log methods', () => {
    const log = new Logger('Test');
    expect(typeof log.debug).toBe('function');
    expect(typeof log.info).toBe('function');
    expect(typeof log.warn).toBe('function');
    expect(typeof log.error).toBe('function');
  });
});
