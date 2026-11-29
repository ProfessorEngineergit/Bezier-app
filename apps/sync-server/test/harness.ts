/**
 * The test harness: a real server on this machine in test mode, the fixed test identities, and
 * a way to move the server's clock. Used by the suites in test/ and by an agent running the
 * runbook (test/README.md).
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connection } from '../client/connection.ts';
import { type Identity, importIdentity } from '../protocol/identity.ts';
import { createSyncServer, type ServerOptions } from '../server/http.ts';
import { Store } from '../server/store.ts';

export type Name = 'alice' | 'bob' | 'carol' | 'dave' | 'mallory' | 'eve';

export const ENROLLMENT = 'test-enrollment-code-0123456789';

/** One of the fixed identities in test/fixtures/identities/. */
export async function identity(name: Name): Promise<Identity> {
  const file = new URL(`./fixtures/identities/${name}.json`, import.meta.url);
  return importIdentity((await readFile(file, 'utf8')).trim());
}

export interface Stack {
  url: string;
  dir: string;
  /** Moves the server's clock forward. */
  advance(ms: number): Promise<void>;
  /** A connection as `name`, registered and logged in. */
  as(name: Name): Promise<Connection>;
  stop(): Promise<void>;
}

export async function startStack(options: Partial<ServerOptions> = {}): Promise<Stack> {
  const dir = await mkdtemp(join(tmpdir(), 'bezier-sync-harness-'));
  const server = createSyncServer({
    store: new Store(join(dir, 'primary'), [join(dir, 'replica')]),
    enrollmentCode: ENROLLMENT,
    publicRateLimit: 10_000,
    testMode: true,
    ...options,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const clockCall = (body: object) =>
    fetch(`${url}/__test/clock`, { method: 'POST', body: JSON.stringify(body) });
  return {
    url,
    dir,
    advance: async (ms) => void (await clockCall({ advanceMs: ms })),
    as: async (name) => {
      const connection = new Connection(url, await identity(name));
      // Every stack starts empty, so a fixture identity registers the first time it is used.
      if (!(await connection.isRegistered())) {
        await connection.register({ enrollment: ENROLLMENT });
        await connection.login();
      }
      return connection;
    },
    stop: async () => {
      await clockCall({ reset: true });
      await new Promise((resolve) => server.close(resolve));
      await rm(dir, { recursive: true });
    },
  };
}
