/**
 * `node server/main.ts doctor [--json]`: checks a server's setup and says what is wrong in
 * plain words, or as JSON for scripts. Exits non-zero when any check fails. Reads only this
 * machine, and, if BEZIER_SYNC_PUBLIC_URL is set, that one address over HTTPS.
 */

import { diskFree } from './metrics.ts';
import type { Store } from './store.ts';

export interface Check {
  name: string;
  ok: boolean;
  /** What was found, in a sentence. */
  detail: string;
  /** A problem worth knowing that does not fail the run. */
  warning?: boolean;
}

/** Below this the server should stop taking writes (and soon will, see the 1.5 plan). */
const LOW_DISK = 2 * 1024 ** 3;

export async function doctor(store: Store, env: NodeJS.ProcessEnv): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (check: Check) => checks.push(check);

  for (const [i, replica] of store.replicas.entries()) {
    const label = i === 0 ? 'primary storage' : `copy ${i}`;
    try {
      await store.write(`doctor-check`, new TextEncoder().encode(String(Date.now())));
      add({ name: label, ok: replica.ok, detail: replica.ok ? 'writable' : 'last write failed' });
    } catch (error) {
      add({ name: label, ok: false, detail: `cannot write: ${String(error)}` });
    }
    const free = diskFree(replica.path);
    add({
      name: `${label}: free space`,
      ok: free < 0 || free >= LOW_DISK,
      detail: free < 0 ? 'unknown' : `${(free / 1024 ** 3).toFixed(1)} GB free`,
    });
  }

  const host = env.BEZIER_SYNC_HOST ?? '127.0.0.1';
  const loopback = host === '127.0.0.1' || host === '::1' || host === 'localhost';
  add({
    name: 'listen address',
    ok: true,
    warning: !loopback && env.BEZIER_SYNC_TRUST_PROXY !== '1',
    detail: loopback
      ? `${host}, reachable through the proxy only`
      : `${host}: reachable from the network; put it behind the proxy and set BEZIER_SYNC_TRUST_PROXY=1`,
  });
  add({
    name: 'test mode',
    ok: env.BEZIER_SYNC_TEST_MODE !== '1' || loopback,
    detail: env.BEZIER_SYNC_TEST_MODE === '1' ? 'on (this machine only)' : 'off',
  });
  const enrollment = env.BEZIER_SYNC_ENROLLMENT ?? '';
  add({
    name: 'registration',
    ok: enrollment === '' || enrollment.length >= 16,
    detail:
      enrollment === ''
        ? env.BEZIER_SYNC_OPEN === '1'
          ? 'open to anyone'
          : 'invites only'
        : enrollment.length >= 16
          ? 'open with the enrollment code'
          : 'enrollment code shorter than 16 characters',
  });
  const open = env.BEZIER_SYNC_OPEN === '1';
  const limited =
    (env.BEZIER_SYNC_QUOTA_MB ?? '') !== '' || (await store.readJson('space.json')) !== null;
  add({
    name: 'open accounts',
    ok: !open || limited,
    detail: !open
      ? 'off'
      : limited
        ? 'on, with room set per person'
        : 'on without any room limit: set one with `space default --vault-mb …`',
  });
  const origins = env.BEZIER_SYNC_ORIGINS ?? '';
  add({
    name: 'allowed origins',
    ok: true,
    warning: origins === '' || origins.split(',').includes('*'),
    detail: origins === '' || origins.includes('*') ? 'any origin' : origins,
  });

  const url = env.BEZIER_SYNC_PUBLIC_URL;
  if (url !== undefined && url !== '') {
    try {
      const res = await fetch(new URL('/v1/health', url), { signal: AbortSignal.timeout(10_000) });
      const hsts = res.headers.get('strict-transport-security') ?? '';
      add({ name: 'public address', ok: res.ok, detail: `${url} answered ${res.status}` });
      add({
        name: 'HTTPS only (HSTS)',
        ok: url.startsWith('https://') && hsts.includes('max-age='),
        detail: hsts === '' ? 'no Strict-Transport-Security header' : hsts,
      });
      const date = Date.parse(res.headers.get('date') ?? '');
      if (!Number.isNaN(date)) {
        const skew = Math.abs(Date.now() - date) / 1000;
        add({
          name: 'clock',
          ok: skew < 120,
          detail: `${skew.toFixed(0)} s off the public address`,
        });
      }
    } catch (error) {
      add({ name: 'public address', ok: false, detail: `${url} did not answer: ${String(error)}` });
    }
  }
  return checks;
}

/** The checks as lines a person reads. */
export function describe(checks: readonly Check[]): string {
  return checks
    .map((c) => `${c.ok ? (c.warning === true ? 'warn' : 'ok  ') : 'FAIL'}  ${c.name}: ${c.detail}`)
    .join('\n');
}
