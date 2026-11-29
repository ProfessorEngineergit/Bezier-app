/**
 * Checks a running server from outside, the way Bezier reaches it: through its public address,
 * a proxy or tunnel in between. Makes two fresh accounts (open servers) or uses an enrollment
 * code, shares a vault, sends live edits both ways over the socket, uploads one large object, and
 * deletes the vault at the end. Writes results/public/<run>.json and exits non-zero on a failure.
 *
 *   node scripts/smoke-public.ts https://sync.example.org [enrollment code]
 *
 * It makes two accounts each run, so on an open server it uses two of the address's daily ten.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { Connection } from '../client/connection.ts';
import { LiveSocket } from '../client/live-socket.ts';
import { VaultClient } from '../client/vault-client.ts';
import { newIdentity } from '../protocol/identity.ts';

const base = (process.argv[2] ?? '').replace(/\/+$/, '');
const enrollment = process.argv[3] ?? '';
/** A server on this machine, to try the script itself: no proxy, so no HTTPS and no hidden metrics. */
const local = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base);
if (!base.startsWith('https://') && !local) {
  console.error('Give the server’s public https:// address.');
  process.exit(2);
}

type Status = 'pass' | 'note' | 'fail';
/** Thrown for something the server's own settings allow on purpose: reported, not failed. */
class Note extends Error {}
const cases: { case: string; status: Status; detail: string; ms: number }[] = [];
async function check(name: string, run: () => Promise<string>): Promise<void> {
  const started = Date.now();
  try {
    const detail = await run();
    cases.push({ case: name, status: 'pass', detail, ms: Date.now() - started });
    console.log(`pass ${name}: ${detail}`);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const status: Status = error instanceof Note ? 'note' : 'fail';
    cases.push({ case: name, status, detail, ms: Date.now() - started });
    console.log(`${status === 'note' ? 'note' : 'FAIL'} ${name}: ${detail}`);
  }
}
const expect = (ok: boolean, message: string) => {
  if (!ok) throw new Error(message);
};

await check('https and HSTS', async () => {
  if (local) return 'skipped on this machine';
  const res = await fetch(`${base}/v1/health`);
  const hsts = res.headers.get('strict-transport-security') ?? '';
  expect(res.ok, `health answered ${res.status}`);
  expect(hsts.includes('max-age='), 'no Strict-Transport-Security header');
  return hsts;
});

await check('readiness', async () => {
  const res = await fetch(`${base}/readyz`);
  expect(res.status === 200, `readyz answered ${res.status}`);
  return 'ready';
});

await check('metrics are not public', async () => {
  if (local) return 'skipped on this machine';
  const res = await fetch(`${base}/metrics`);
  expect(res.status === 403, `metrics answered ${res.status}`);
  return '403';
});

await check('test routes do not exist', async () => {
  const res = await fetch(`${base}/__test/clock`, { method: 'POST', body: '{"advanceMs":1}' });
  expect(res.status === 404, `test clock answered ${res.status}`);
  return '404';
});

await check('nothing but the API is served', async () => {
  for (const path of ['/', '/server/auth.ts', '/package.json', '/.env']) {
    const res = await fetch(`${base}${path}`);
    expect(res.status === 404, `${path} answered ${res.status}`);
  }
  return 'all 404';
});

const wsUrl = `${base.replace(/^http/, 'ws')}/v1/live/socket`;

await check('a socket that does not log in is closed', async () => {
  const socket = new WebSocket(wsUrl);
  const code = await new Promise<number>((resolve, reject) => {
    socket.addEventListener('close', (event) => resolve(event.code));
    socket.addEventListener('error', () => reject(new Error('the socket did not open')));
    setTimeout(() => reject(new Error('not closed within 10 s')), 10_000);
  });
  expect(code === 1008, `closed with ${code}`);
  return 'closed with 1008 after the login deadline';
});

await check('a foreign origin cannot open the socket', async () => {
  // A server with BEZIER_SYNC_ORIGINS unset takes any origin. Logins are tokens, not cookies, so
  // that is a choice the server's owner may make; it is reported, not failed.
  const socket = new WebSocket(wsUrl, {
    headers: { Origin: 'https://evil.example.org' },
  } as unknown as string[]);
  const opened = await new Promise<boolean>((resolve) => {
    socket.addEventListener('open', () => resolve(true));
    socket.addEventListener('error', () => resolve(false));
    socket.addEventListener('close', () => resolve(false));
    setTimeout(() => resolve(false), 10_000);
  });
  if (opened) {
    socket.close();
    throw new Note('opened: this server takes any origin (BEZIER_SYNC_ORIGINS unset)');
  }
  return 'refused';
});

const people: Connection[] = [];
let vaultId = '';

await check('two accounts, a shared vault', async () => {
  for (let i = 0; i < 2; i++) {
    const conn = new Connection(base, await newIdentity());
    await conn.register({ enrollment });
    await conn.login();
    people.push(conn);
  }
  const [alice, bob] = people;
  if (alice === undefined || bob === undefined) throw new Error('no accounts');
  const vaults = new VaultClient(alice);
  const vault = await vaults.create('Smoke test', 'Smoke A');
  vaultId = vault.id;
  await new VaultClient(bob).join((await vaults.invite(vault, 'writer')).link, 'Smoke B');
  return 'made, shared, joined';
});

await check('live edits both ways over the socket, timed', async () => {
  const [alice, bob] = people;
  if (alice === undefined || bob === undefined || vaultId === '') throw new Error('no vault');
  const channel = 'e'.repeat(32);
  const a = new LiveSocket({ url: wsUrl, token: async () => alice.sessionToken ?? '' });
  const b = new LiveSocket({ url: wsUrl, token: async () => bob.sessionToken ?? '' });
  const times: number[] = [];
  let after = 0;
  // Edit 0 opens and logs in both sockets; it is not timed.
  for (let n = 0; n <= 20; n++) {
    const waiting = a.next(vaultId, channel, after, false);
    const sent = Date.now();
    const seq = await b.change({
      vault: vaultId,
      channel,
      id: n.toString(16).padStart(24, '0'),
      sealed: 'c21va2U',
    });
    const got = await waiting;
    expect(
      got.edits.some((e) => e.seq === seq),
      `edit ${n} did not arrive`,
    );
    if (n > 0) times.push(Date.now() - sent);
    after = seq;
  }
  a.close();
  b.close();
  times.sort((x, y) => x - y);
  const p50 = times[Math.floor(times.length * 0.5)] ?? 0;
  const p95 = times[Math.floor(times.length * 0.95)] ?? 0;
  return `20 edits, p50 ${p50} ms, p95 ${p95} ms (send to arrival, through the proxy)`;
});

await check('a 12 MB object goes up whole', async () => {
  const [alice] = people;
  if (alice === undefined || vaultId === '') throw new Error('no vault');
  const bytes = new Uint8Array(12 * 1024 * 1024);
  for (let i = 0; i < bytes.length; i += 65_536)
    crypto.getRandomValues(bytes.subarray(i, i + 65_536));
  const hash = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
  const started = Date.now();
  await alice.call('PUT', `/v1/vaults/${vaultId}/objects/${hash}`, bytes);
  const seconds = (Date.now() - started) / 1000;
  return `uploaded in ${seconds.toFixed(1)} s (${((12 * 8) / seconds).toFixed(1)} Mbit/s)`;
});

await check('the test vault is gone afterwards', async () => {
  const [alice] = people;
  if (alice === undefined || vaultId === '') throw new Error('no vault');
  const vaults = new VaultClient(alice);
  const handle = (await vaults.list()).find((v) => v.id === vaultId);
  if (handle !== undefined) await vaults.remove(handle);
  expect(
    (await vaults.list()).every((v) => v.id !== vaultId),
    'vault still listed',
  );
  return 'deleted';
});

const run = new Date().toISOString().replace(/[:.]/g, '-');
const dir = new URL('../results/public/', import.meta.url);
await mkdir(dir, { recursive: true });
await writeFile(
  new URL(`${run}.json`, dir),
  `${JSON.stringify({ suite: 'public', run, base, cases }, null, 1)}\n`,
);
process.exitCode = cases.some((c) => c.status === 'fail') ? 1 : 0;
