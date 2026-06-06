import { SAFE_CDP_DOMAINS, BLOCKED_CDP_DOMAINS } from '../../shared/constants.js';

export interface FilterResult {
  action: 'allow' | 'block';
  reason?: string;
}

export function getDomain(method: string): string {
  const dot = method.indexOf('.');
  return dot > 0 ? method.substring(0, dot) : method;
}

export function isDomainSafe(method: string): boolean {
  const domain = getDomain(method);
  return (SAFE_CDP_DOMAINS as readonly string[]).includes(domain);
}

export function isDomainBlocked(method: string): boolean {
  const domain = getDomain(method);
  return (BLOCKED_CDP_DOMAINS as readonly string[]).includes(domain);
}

export function filterCdpMessage(message: {
  method?: string;
  [key: string]: unknown;
}): FilterResult {
  if (!message.method) {
    // Responses (id + result) or malformed — allow through
    return { action: 'allow' };
  }

  if (isDomainBlocked(message.method)) {
    return {
      action: 'block',
      reason: `Blocked CDP method "${message.method}" — domain "${getDomain(message.method)}" is on the blocklist`,
    };
  }

  return { action: 'allow' };
}
