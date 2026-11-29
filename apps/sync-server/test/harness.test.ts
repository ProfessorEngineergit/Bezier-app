/**
 * The harness itself: fixed identities meet on a fresh server, and the test clock makes an
 * invite run out without waiting a day.
 */

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { SyncError } from '../client/connection.ts';
import { VaultClient } from '../client/vault-client.ts';
import { identity, type Stack, startStack } from './harness.ts';

let stack: Stack;

before(async () => {
  stack = await startStack();
});

after(async () => {
  await stack.stop();
});

test('the fixed identities are the same on every run', async () => {
  const a = await identity('alice');
  const b = await identity('alice');
  assert.equal(a.userId, b.userId);
  assert.notEqual(a.userId, (await identity('bob')).userId);
});

test('alice invites bob, and an invite runs out when the clock passes its end', async () => {
  const alice = new VaultClient(await stack.as('alice'));
  const bob = new VaultClient(await stack.as('bob'));
  const carol = new VaultClient(await stack.as('carol'));
  const vault = await alice.create('Gehäuse', 'Alice');

  const { link } = await alice.invite(vault, 'writer');
  assert.equal((await bob.join(link, 'Bob')).role, 'writer');

  const late = await alice.invite(vault, 'reader', { days: 1 });
  await stack.advance(2 * 24 * 60 * 60 * 1000);
  await assert.rejects(carol.join(late.link, 'Carol'), SyncError);
});
