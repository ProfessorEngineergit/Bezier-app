import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { clock } from './clock.ts';
import { createSyncServer, type ServerOptions } from './http.ts';
import { Store } from './store.ts';

const servers: { close: () => Promise<void> }[] = [];

async function start(options: Omit<ServerOptions, 'store'>) {
  const dir = await mkdtemp(join(tmpdir(), 'bezier-sync-ops-'));
  const server = createSyncServer({ store: new Store(join(dir, 'data')), ...options });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  servers.push({
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      await rm(dir, { recursive: true });
    },
  });
  return url;
}

after(async () => {
  clock.reset();
  for (const s of servers) await s.close();
});

test('health and readiness answer without a session', async () => {
  const url = await start({});
  assert.equal((await fetch(`${url}/healthz`)).status, 200);
  const ready = await fetch(`${url}/readyz`);
  assert.equal(ready.status, 200);
  assert.equal(await ready.text(), 'ready\n');
});

test('metrics are aggregates only, read from this machine or with the token', async () => {
  const url = await start({ metricsToken: 'm'.repeat(32) });
  assert.equal((await fetch(`${url}/metrics`)).status, 403);
  await fetch(`${url}/v1/vaults/${'a'.repeat(32)}`);
  const res = await fetch(`${url}/metrics`, {
    headers: { Authorization: `Bearer ${'m'.repeat(32)}` },
  });
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.match(body, /bezier_sync_requests_total\{area="vaults",status="401"\} \d+/);
  assert.match(body, /bezier_sync_disk_free_bytes \d+/);
  // No id ever becomes a label.
  assert.ok(!body.includes('a'.repeat(32)));

  const open = await start({});
  assert.equal((await fetch(`${open}/metrics`)).status, 200);
});

test('the test clock exists only in test mode', async () => {
  const plain = await start({});
  const refused = await fetch(`${plain}/__test/clock`, { method: 'POST', body: '{"advanceMs":1}' });
  assert.equal(refused.status, 404);

  const testing = await start({ testMode: true });
  const before = clock.now();
  const res = await fetch(`${testing}/__test/clock`, {
    method: 'POST',
    body: JSON.stringify({ advanceMs: 3_600_000 }),
  });
  assert.equal(res.status, 200);
  assert.ok(clock.now() - before >= 3_600_000);
  await fetch(`${testing}/__test/clock`, { method: 'POST', body: '{"reset":true}' });
  assert.ok(Math.abs(clock.now() - Date.now()) < 1000);
});

test('a login challenge runs out when the clock moves past it', async () => {
  const url = await start({ testMode: true });
  const { nonce } = (await (
    await fetch(`${url}/v1/auth/challenge`, { method: 'POST', body: '{}' })
  ).json()) as { nonce: string };
  await fetch(`${url}/__test/clock`, {
    method: 'POST',
    body: JSON.stringify({ advanceMs: 600_000 }),
  });
  const res = await fetch(`${url}/v1/auth/session`, {
    method: 'POST',
    body: JSON.stringify({ userId: 'a'.repeat(32), nonce, signature: 'AA' }),
  });
  assert.equal(res.status, 401);
  assert.match(((await res.json()) as { message: string }).message, /took too long/);
  await fetch(`${url}/__test/clock`, { method: 'POST', body: '{"reset":true}' });
});
