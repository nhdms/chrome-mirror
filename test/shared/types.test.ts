import { describe, it, expect } from 'vitest';
import { MessageType } from '../../src/shared/protocol.js';
import { DEFAULT_CDP_PORT, SAFE_CDP_DOMAINS } from '../../src/shared/constants.js';

describe('shared types', () => {
  it('MessageType enum has expected values', () => {
    expect(MessageType.FRAME).toBe('frame');
    expect(MessageType.INPUT_MOUSE).toBe('input:mouse');
  });

  it('constants are defined', () => {
    expect(DEFAULT_CDP_PORT).toBe(9222);
    expect(SAFE_CDP_DOMAINS).toContain('Page');
    expect(SAFE_CDP_DOMAINS).toContain('Runtime');
  });
});
