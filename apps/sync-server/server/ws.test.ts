/**
 * The live socket against a real server: login as the first message and within its time, the
 * origin check, edits going both ways with their numbers, resent edits recorded once, readers
 * kept from writing, text frames refused, and a device catching up from where it was.
 */

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { VaultClient } from '../client/vault-client.ts';
import {
  decodeLive,
  encodeLive,
  LIVE_VERSION,
  type LiveMessage,
  type LiveType,
  type Payloads,
  TYPE,
} from '../protocol/live-wire.ts';
import { type Stack, startStack } from '../test/harness.ts';

let stack: Stack;
let vault = '';
let aliceToken = '';
let bobToken = '';
let carolToken = '';
const channel = 'c'.repeat(32);

before(async () => {
  stack = await startStack({ liveAuthMs: 300, allowedOrigins: ['https://app.example.org'] });
  const aliceConn = await stack.as('alice');
  const bobConn = await stack.as('bob');
  const carolConn = await stack.as('carol');
  const alice = new VaultClient(aliceConn);
  const handle = await alice.create('Live test', 'Alice');
  vault = handle.id;
  await new VaultClient(bobConn).join((await alice.invite(handle, 'writer')).link, 'Bob');
  await new VaultClient(carolConn).join((await alice.invite(handle, 'reader')).link, 'Carol');
  aliceToken = aliceConn.sessionToken ?? '';
  bobToken = bobConn.sessionToken ?? '';
  carolToken = carolConn.sessionToken ?? '';
});

after(async () => {
  await stack.stop();
});

/** A test client: collects messages and waits for one of a type. */
class Client {
  readonly socket: WebSocket;
  readonly messages: LiveMessage[] = [];
  closed: { code: number; reason: string } | null = null;
  readonly #waiting: (() => void)[] = [];

  constructor(headers: Record<string, string> = {}) {
    const url = `${stack.url.replace('http', 'ws')}/v1/live/socket`;
    // Node's WebSocket takes headers as a second argument object (undici).
    this.socket = new WebSocket(url, { headers } as unknown as string[]);
    this.socket.binaryType = 'arraybuffer';
    this.socket.addEventListener('message', (event) => {
      this.messages.push(decodeLive(new Uint8Array(event.data as ArrayBuffer)));
      for (const wake of this.#waiting.splice(0)) wake();
    });
    this.socket.addEventListener('close', (event) => {
      this.closed = { code: event.code, reason: event.reason };
      for (const wake of this.#waiting.splice(0)) wake();
    });
  }

  opened(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.socket.readyState === WebSocket.OPEN) return resolve();
      this.socket.addEventListener('open', () => resolve());
      this.socket.addEventListener('error', () => reject(new Error('socket failed to open')));
    });
  }

  send<T extends LiveType>(type: T, stream: number, payload: Payloads[T]): void {
    this.socket.send(encodeLive({ type, stream, seq: 0, payload }));
  }

  async next<T extends LiveType>(type: T, match: (m: LiveMessage<T>) => boolean = () => true) {
    const deadline = Date.now() + 3000;
    for (;;) {
      const found = this.messages.find((m) => m.type === type && match(m as LiveMessage<T>));
      if (found !== undefined) {
        this.messages.splice(this.messages.indexOf(found), 1);
        return found as LiveMessage<T>;
      }
      if (this.closed !== null) throw new Error(`closed ${this.closed.code} ${this.closed.reason}`);
      if (Date.now() > deadline) throw new Error(`no message of type ${type}`);
      await new Promise<void>((resolve) => {
        this.#waiting.push(resolve);
        setTimeout(resolve, 100);
      });
    }
  }

  async login(token: string): Promise<void> {
    await this.opened();
    await this.next(TYPE.hello);
    this.send(TYPE.auth, 0, { token, protoMin: LIVE_VERSION, protoMax: LIVE_VERSION });
    await this.next(TYPE.authOk);
  }

  async closedWith(): Promise<number> {
    const deadline = Date.now() + 3000;
    while (this.closed === null && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return this.closed?.code ?? 0;
  }
}

const editId = (n: number) => n.toString(16).padStart(24, '0');

test('a connection that does not log in in time is closed with a policy code', async () => {
  const client = new Client();
  await client.opened();
  await client.next(TYPE.hello);
  assert.equal(await client.closedWith(), 1008);
});

test('anything before the login, or a wrong token, ends the connection', async () => {
  const early = new Client();
  await early.opened();
  early.send(TYPE.sub, 1, { vault, channel, after: 0 });
  assert.equal(await early.closedWith(), 1008);

  const wrong = new Client();
  await wrong.opened();
  wrong.send(TYPE.auth, 0, { token: 'not-a-token', protoMin: 1, protoMax: 1 });
  assert.equal(await wrong.closedWith(), 1008);
});

test('an origin that is not allowed cannot open the socket', async () => {
  const client = new Client({ Origin: 'https://evil.example.org' });
  await assert.rejects(client.opened());
});

test('an edit from one device reaches the other, numbered, and a resend is recorded once', async () => {
  const alice = new Client({ Origin: 'https://app.example.org' });
  await alice.login(aliceToken);
  alice.send(TYPE.sub, 1, { vault, channel, after: 0 });

  const bob = new Client();
  await bob.login(bobToken);
  bob.send(TYPE.change, 7, { vault, channel, id: editId(1), sealed: 'c2VhbGVk' });
  const ack = await bob.next(TYPE.ack);
  assert.equal(ack.payload.id, editId(1));
  assert.ok(ack.payload.seq >= 1);

  const received = await alice.next(TYPE.edits, (m) => m.payload.edits.length > 0);
  assert.deepEqual(
    received.payload.edits.map((e) => e.id),
    [editId(1)],
  );

  // The same edit again, as after a timeout: the same number, nothing new for Alice.
  bob.send(TYPE.change, 8, { vault, channel, id: editId(1), sealed: 'c2VhbGVk' });
  assert.equal((await bob.next(TYPE.ack)).payload.seq, ack.payload.seq);
  alice.socket.close();
  bob.socket.close();
});

test('a reader cannot send edits', async () => {
  const carol = new Client();
  await carol.login(carolToken);
  carol.send(TYPE.change, 1, { vault, channel, id: editId(99), sealed: 'eA' });
  const nack = await carol.next(TYPE.nack);
  assert.equal(nack.payload.status, 403);
  carol.socket.close();
});

test('a device that comes back gets only what it missed', async () => {
  const bob = new Client();
  await bob.login(bobToken);
  bob.send(TYPE.change, 1, { vault, channel, id: editId(2), sealed: 'Mg' });
  const seq2 = (await bob.next(TYPE.ack)).payload.seq;
  bob.send(TYPE.change, 1, { vault, channel, id: editId(3), sealed: 'Mw' });
  await bob.next(TYPE.ack);

  const alice = new Client();
  await alice.login(aliceToken);
  alice.send(TYPE.sub, 2, { vault, channel, after: seq2 });
  const got = await alice.next(TYPE.edits, (m) => m.payload.edits.length > 0);
  assert.deepEqual(
    got.payload.edits.map((e) => e.id),
    [editId(3)],
  );
  alice.socket.close();
  bob.socket.close();
});

test('text frames are refused', async () => {
  const client = new Client();
  await client.login(aliceToken);
  client.socket.send('hello');
  assert.equal(await client.closedWith(), 1003);
});
