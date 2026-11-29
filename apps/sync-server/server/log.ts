/**
 * One JSON line per event, with an ISO 8601 UTC time. Never contents, names or tokens: only
 * what an operator needs to see what happened (`event`, `result`, `code`) and, for failed logins
 * and blocked addresses, the address, so a ban tool like fail2ban can act on it. Elsewhere an
 * address is cut to its network (/24, /48).
 */

import { clock } from './clock.ts';

export type LogFields = Record<string, string | number | boolean | undefined>;

/** Writes one line; errors go to stderr, everything else to stdout. */
export function log(event: string, fields: LogFields = {}, level: 'info' | 'error' = 'info'): void {
  const line = JSON.stringify({ time: clock.iso(), level, event, ...fields });
  if (level === 'error') process.stderr.write(`${line}\n`);
  else process.stdout.write(`${line}\n`);
}

/** An address cut to its network, for lines that do not need the exact one. */
export function network(address: string): string {
  const plain = address.startsWith('::ffff:') ? address.slice(7) : address;
  if (plain.includes('.')) return `${plain.split('.').slice(0, 3).join('.')}.0/24`;
  if (plain.includes(':')) {
    const groups = plain.split(':').filter((g) => g !== '');
    return `${groups.slice(0, 3).join(':')}::/48`;
  }
  return '';
}
