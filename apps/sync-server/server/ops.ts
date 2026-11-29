/**
 * Routes for whoever runs the server, outside the API: `/healthz` (the process answers),
 * `/readyz` (storage can be written and every copy is healthy), `/metrics` (metrics.ts), and in
 * test mode `/__test/clock`, which moves the server's clock forward so tests reach expiries
 * without waiting. Test mode only listens on this machine (main.ts refuses anything else).
 */

import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { clock } from './clock.ts';
import { exposition } from './metrics.ts';
import type { Store } from './store.ts';

export interface OpsOptions {
  store: Store;
  /** Lets `/metrics` be read from elsewhere with this bearer token; else this machine only. */
  metricsToken?: string | undefined;
  testMode?: boolean | undefined;
}

/** Answers an ops route and returns true, or returns false for anything else. */
export async function ops(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  options: OpsOptions,
): Promise<boolean> {
  const { store } = options;
  if (path === '/healthz') {
    text(res, 200, 'ok\n');
    return true;
  }
  if (path === '/readyz') {
    const ready = store.replicas.every((replica) => replica.ok) && (await writable(store));
    text(res, ready ? 200 : 503, ready ? 'ready\n' : 'not ready\n');
    return true;
  }
  if (path === '/metrics') {
    if (!allowedMetrics(req, options.metricsToken)) {
      text(res, 403, 'forbidden\n');
      return true;
    }
    const replicas = store.replicas;
    const body = exposition(
      replicas[0]?.path ?? '.',
      replicas.filter((replica) => replica.ok).length,
      replicas.length,
    );
    res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4' }).end(body);
    return true;
  }
  if (path.startsWith('/__test/')) {
    if (options.testMode !== true || !local(req)) return false;
    if (path === '/__test/clock' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req)) as { advanceMs?: number; reset?: boolean };
      if (body.reset === true) clock.reset();
      if (typeof body.advanceMs === 'number' && body.advanceMs > 0) clock.advance(body.advanceMs);
      text(res, 200, `${JSON.stringify({ now: clock.iso() })}\n`);
      return true;
    }
  }
  return false;
}

/** Whether the connection comes from this machine. */
export function local(req: IncomingMessage): boolean {
  const address = req.socket.remoteAddress ?? '';
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function allowedMetrics(req: IncomingMessage, token: string | undefined): boolean {
  if (token === undefined) return local(req);
  const given = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7)
    : '';
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function writable(store: Store): Promise<boolean> {
  try {
    await store.write('ready-check', new TextEncoder().encode(clock.iso()));
    return true;
  } catch {
    return false;
  }
}

async function readBody(req: IncomingMessage): Promise<string> {
  let body = '';
  for await (const chunk of req) {
    body += String(chunk);
    if (body.length > 4096) break;
  }
  return body || '{}';
}

function text(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end(body);
}
