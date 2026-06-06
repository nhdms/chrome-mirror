import { describe, it, expect } from 'vitest';
import { resolveNavigationUrl } from '../../../src/server/cli/session.js';

describe('resolveNavigationUrl', () => {
  it('passes through https:// URLs unchanged', () => {
    expect(resolveNavigationUrl('https://example.com')).toBe('https://example.com');
  });

  it('passes through http:// URLs unchanged', () => {
    expect(resolveNavigationUrl('http://example.com/path?q=1')).toBe(
      'http://example.com/path?q=1',
    );
  });

  it('passes through chrome:// URLs unchanged', () => {
    expect(resolveNavigationUrl('chrome://settings')).toBe('chrome://settings');
    expect(resolveNavigationUrl('chrome://flags')).toBe('chrome://flags');
  });

  it('passes through about: URLs unchanged', () => {
    expect(resolveNavigationUrl('about:blank')).toBe('about:blank');
  });

  it('passes through file:// URLs unchanged', () => {
    expect(resolveNavigationUrl('file:///Users/test/index.html')).toBe(
      'file:///Users/test/index.html',
    );
  });

  it('passes through view-source: URLs unchanged', () => {
    expect(resolveNavigationUrl('view-source:https://example.com')).toBe(
      'view-source:https://example.com',
    );
  });

  it('prepends https:// to bare hostnames', () => {
    expect(resolveNavigationUrl('example.com')).toBe('https://example.com');
  });

  it('prepends https:// to hostnames with paths', () => {
    expect(resolveNavigationUrl('example.com/path')).toBe('https://example.com/path');
  });

  it('prepends https:// to search queries without a scheme', () => {
    expect(resolveNavigationUrl('google.com/search?q=test')).toBe(
      'https://google.com/search?q=test',
    );
  });
});
