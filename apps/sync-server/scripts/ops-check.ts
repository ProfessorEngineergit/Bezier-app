/**
 * The operations checks of the 1.5 plan, as one run with JSON results (results/ops/<run>.json):
 *
 *   T-OPS-1  the shipped Caddyfile validates (with Caddy's own image)
 *   T-OPS-2  the image builds and runs as a non-root user, healthy and ready
 *   T-OPS-4  `doctor --json` passes on a good setup and fails on a broken one
 *   T-OPS-5  /metrics is valid exposition text
 *   T-OPS-6  the server's log lines are JSON and hold no contents, names or tokens
 *
 * The Docker checks are skipped, not failed, when no Docker daemon answers.
 *
 *   node scripts/ops-check.ts
 */

import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connection } from '../client/connection.ts';
import { VaultClient } from '../client/vault-client.ts';
import { identity } from '../test/harness.ts';

type Status = 'pass' | 'fail' | 'skip';
const cases: { case: string; status: Status; detail: string }[] = [];
const record = (id: string, status: Status, detail: string) => {
  cases.push({ case: id, status, detail });
  console.log(`${status.padEnd(4)} ${id}: ${detail}`);
};

const here = new URL('..', import.meta.url).pathname;
const run = (cmd: string, args: string[], env: NodeJS.ProcessEnv = {}) =>
  execFileSync(cmd, args, {
    cwd: here,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    stdio: 'pipe',
  });

let docker = false;
try {
  run('docker', ['info', '--format', '{{.ServerVersion}}']);
  docker = true;
} catch {
  // No daemon: the Docker checks are skipped.
}

// T-OPS-1
if (!docker) record('T-OPS-1', 'skip', 'no Docker daemon');
else {
  try {
    run('docker', [
      'run',
      '--rm',
      '-v',
      `${here}deploy/Caddyfile:/etc/caddy/Caddyfile:ro`,
      '-e',
      'BEZIER_DOMAIN=sync.example.org',
      'caddy:2-alpine',
      'caddy',
      'validate',
      '--config',
      '/etc/caddy/Caddyfile',
      '--adapter',
      'caddyfile',
    ]);
    record('T-OPS-1', 'pass', 'Caddyfile is valid');
  } catch (error) {
    record('T-OPS-1', 'fail', String((error as { stderr?: string }).stderr ?? error).slice(-400));
  }
}

// T-OPS-2
if (!docker) record('T-OPS-2', 'skip', 'no Docker daemon');
else {
  const name = `bz-ops-${process.pid}`;
  try {
    run('docker', ['build', '-q', '-f', 'deploy/Dockerfile', '-t', 'bezier-sync:ops-check', '.']);
    run('docker', [
      'run',
      '--rm',
      '-d',
      '--name',
      name,
      '--read-only',
      '--tmpfs',
      '/data:uid=1000,gid=1000',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges:true',
      'bezier-sync:ops-check',
    ]);
    let ready = '';
    for (let i = 0; i < 20 && ready !== '200'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      try {
        ready = run('docker', [
          'exec',
          name,
          'wget',
          '-qS',
          '-O',
          '/dev/null',
          'http://127.0.0.1:8787/readyz',
        ]).trim();
        ready = '200';
      } catch {
        ready = '';
      }
    }
    const user = run('docker', ['exec', name, 'id', '-u']).trim();
    const arch = run('docker', [
      'image',
      'inspect',
      '-f',
      '{{.Architecture}}',
      'bezier-sync:ops-check',
    ]).trim();
    if (ready === '200' && user !== '0')
      record('T-OPS-2', 'pass', `built (${arch}), ready, runs as uid ${user}`);
    else record('T-OPS-2', 'fail', `ready=${ready || 'no'}, uid=${user}`);
  } catch (error) {
    record('T-OPS-2', 'fail', String((error as { stderr?: string }).stderr ?? error).slice(-400));
  } finally {
    try {
      run('docker', ['rm', '-f', name]);
    } catch {
      // Already gone.
    }
  }
}

// T-OPS-4
{
  const good = await mkdtemp(join(tmpdir(), 'bz-doctor-'));
  let okGood = false;
  let okBroken = false;
  try {
    okGood = JSON.parse(
      run('node', ['server/main.ts', 'doctor', '--json'], { BEZIER_SYNC_DATA: good }),
    ).checks.every((c: { ok: boolean }) => c.ok);
  } catch {
    okGood = false;
  }
  try {
    // A short enrollment code is a setup error doctor must catch.
    run('node', ['server/main.ts', 'doctor', '--json'], {
      BEZIER_SYNC_DATA: good,
      BEZIER_SYNC_ENROLLMENT: 'short',
    });
  } catch (error) {
    okBroken = (error as { status?: number }).status === 1;
  }
  await rm(good, { recursive: true });
  record(
    'T-OPS-4',
    okGood && okBroken ? 'pass' : 'fail',
    `good setup ${okGood ? 'passes' : 'FAILS'}, broken setup ${okBroken ? 'fails' : 'PASSES'}`,
  );
}

// T-OPS-5 and T-OPS-6 against a running server process, so its real log is read.
{
  const dir = await mkdtemp(join(tmpdir(), 'bz-logs-'));
  const port = 20_000 + (process.pid % 10_000);
  const child = spawn('node', ['server/main.ts', 'serve'], {
    cwd: here,
    env: {
      ...process.env,
      BEZIER_SYNC_DATA: dir,
      BEZIER_SYNC_PORT: String(port),
      BEZIER_SYNC_ENROLLMENT: 'ops-check-enrollment-0123',
    },
  });
  let out = '';
  child.stdout.on('data', (chunk) => (out += String(chunk)));
  child.stderr.on('data', (chunk) => (out += String(chunk)));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 40; i++) {
    try {
      if ((await fetch(`${url}/healthz`)).ok) break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  // Some real traffic: a failed login, a wrong route, and a member with a named vault.
  await fetch(`${url}/v1/auth/session`, {
    method: 'POST',
    body: JSON.stringify({ userId: 'a'.repeat(32), nonce: 'x', signature: 'AA' }),
  });
  await fetch(`${url}/v1/vaults/${'b'.repeat(32)}`);
  // On this server, so its log is the one that must not show the names.
  const conn = new Connection(url, await identity('alice'));
  await conn.register({ enrollment: 'ops-check-enrollment-0123' });
  await conn.login();
  await new VaultClient(conn).create('Secret project Kranich', 'Alice Example');

  const metrics = await (await fetch(`${url}/metrics`)).text();
  const sample =
    /^[a-zA-Z_:][a-zA-Z0-9_:]*(\{[a-zA-Z_][a-zA-Z0-9_]*="[^"\\\n]*"(,[a-zA-Z_][a-zA-Z0-9_]*="[^"\\\n]*")*\})? -?[0-9.e+-]+$/;
  const bad = metrics.split('\n').filter((l) => l !== '' && !l.startsWith('# ') && !sample.test(l));
  record(
    'T-OPS-5',
    bad.length === 0 ? 'pass' : 'fail',
    bad.length === 0 ? 'exposition is valid' : `bad lines: ${bad.slice(0, 3).join(' | ')}`,
  );

  child.kill();
  await new Promise((resolve) => child.once('exit', resolve));
  const lines = out.split('\n').filter((l) => l.startsWith('{'));
  const problems: string[] = [];
  for (const line of lines) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line);
    } catch {
      problems.push(`not JSON: ${line.slice(0, 60)}`);
      continue;
    }
    if (typeof parsed.time !== 'string' || typeof parsed.event !== 'string')
      problems.push(`no time/event: ${line.slice(0, 60)}`);
    if (/[A-Za-z0-9_+/=-]{41,}/.test(line))
      problems.push(`long token-like string: ${line.slice(0, 80)}`);
    if (/Kranich|Alice Example/.test(line))
      problems.push(`a name in the log: ${line.slice(0, 80)}`);
  }
  await rm(dir, { recursive: true });
  record(
    'T-OPS-6',
    problems.length === 0 && lines.length > 0 ? 'pass' : 'fail',
    problems.length === 0
      ? `${lines.length} log lines, all clean`
      : problems.slice(0, 3).join(' | '),
  );
}

const runId = new Date().toISOString().replace(/[:.]/g, '-');
const dir = new URL('../results/ops/', import.meta.url);
await mkdir(dir, { recursive: true });
await writeFile(
  new URL(`${runId}.json`, dir),
  `${JSON.stringify({ suite: 'ops', run: runId, cases }, null, 1)}\n`,
);
process.exitCode = cases.some((c) => c.status === 'fail') ? 1 : 0;
