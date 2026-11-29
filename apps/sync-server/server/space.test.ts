/**
 * An open server: anyone can make an account, an address only so many a day, and each vault
 * gets the room of the person who made it, more for the groups the server's owner names.
 */

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Connection, SyncError } from '../client/connection.ts';
import { VaultClient } from '../client/vault-client.ts';
import { newIdentity } from '../protocol/identity.ts';
import { identity, type Stack, startStack } from '../test/harness.ts';
import { Space } from './space.ts';
import { Store } from './store.ts';

let stack: Stack;

before(async () => {
  // The harness also sets an enrollment code; these accounts come without it, through the open door.
  stack = await startStack({ openRegistration: true });
});

after(async () => {
  await stack.stop();
});

async function stranger(): Promise<Connection> {
  const conn = new Connection(stack.url, await newIdentity());
  await conn.register({ enrollment: '' });
  await conn.login();
  return conn;
}

test('anyone can make an account on an open server, but an address only ten a day', async () => {
  for (let i = 0; i < 10; i++) await stranger();
  await assert.rejects(
    stranger(),
    (error: unknown) => error instanceof SyncError && error.status === 429,
  );
  // A new day, a new allowance.
  await stack.advance(24 * 60 * 60 * 1000);
  await stranger();
});

test('a vault has its maker’s room, and a group gets more', async () => {
  const store = new Store(`${stack.dir}/primary`, [`${stack.dir}/replica`]);
  const space = new Space(store);
  const alice = await identity('alice');
  await space.write({
    default: { vaultMb: 1, vaults: 1 },
    groups: { team: { vaultMb: 50, vaults: 3 } },
    users: {},
  });

  const conn = new Connection(stack.url, alice);
  await conn.register({ enrollment: '' });
  await conn.login();
  const client = new VaultClient(conn);
  const first = await client.create('One', 'Alice');
  assert.equal((await client.get(first.id)).usage.limit, 1024 * 1024);
  // Everyone may own one vault here.
  await assert.rejects(
    client.create('Two', 'Alice'),
    (e: unknown) => e instanceof SyncError && e.status === 429,
  );

  await space.write({
    default: { vaultMb: 1, vaults: 1 },
    groups: { team: { vaultMb: 50, vaults: 3 } },
    users: { [alice.userId]: 'team' },
  });
  assert.equal((await client.get(first.id)).usage.limit, 50 * 1024 * 1024);
  await client.create('Two', 'Alice');
});

test('room needs sensible numbers, and only known groups can be given', async () => {
  const space = new Space(new Store(`${stack.dir}/primary`));
  await assert.rejects(space.write({ default: { vaultMb: 0, vaults: 1 }, groups: {}, users: {} }));
  await assert.rejects(
    space.write({
      default: { vaultMb: 1, vaults: 1 },
      groups: {},
      users: { ['a'.repeat(32)]: 'nobody' },
    }),
  );
});
