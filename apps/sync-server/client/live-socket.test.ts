/**
 * The way back: when the live socket cannot be opened (a proxy or firewall that blocks
 * WebSockets), it stands down after two attempts and projects keep working over the long poll.
 */

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { type Stack, startStack } from '../test/harness.ts';
import { LiveSocket } from './live-socket.ts';

let stack: Stack;

before(async () => {
  stack = await startStack();
});

after(async () => {
  await stack.stop();
});

test('a socket that cannot be opened stands down after two tries', async () => {
  const conn = await stack.as('alice');
  // A wrong path is what a proxy that does not pass WebSockets looks like to the client.
  const socket = new LiveSocket({
    url: `${stack.url.replace('http', 'ws')}/v1/not-the-socket`,
    token: async () => conn.sessionToken ?? '',
  });
  assert.equal(socket.available, true);
  const vault = 'a'.repeat(32);
  const channel = 'b'.repeat(32);
  await assert.rejects(socket.next(vault, channel, 0, false));
  assert.equal(socket.available, true);
  await assert.rejects(socket.next(vault, channel, 0, false));
  assert.equal(socket.available, false);
  // Standing down answers at once, without another attempt.
  const started = Date.now();
  await assert.rejects(socket.next(vault, channel, 0, false));
  assert.ok(Date.now() - started < 100);
});

test('the session token is refreshed once when the socket refuses it', async () => {
  const conn = await stack.as('bob');
  let asked = 0;
  const socket = new LiveSocket({
    url: `${stack.url.replace('http', 'ws')}/v1/live/socket`,
    token: async (refresh) => {
      asked += 1;
      if (!refresh) return 'an-old-token';
      await conn.login();
      return conn.sessionToken ?? '';
    },
  });
  // Reading a project nobody may see is refused by the server, but only after the login worked.
  const vault = 'a'.repeat(32);
  await assert.rejects(socket.next(vault, 'b'.repeat(32), 0, false, AbortSignal.timeout(500)));
  assert.equal(asked, 2);
  assert.equal(socket.available, true);
  socket.close();
});
