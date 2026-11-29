/**
 * The live connection over WebSocket (`/v1/live/socket`): one connection per device carries the
 * edits of every project it has open, both ways, as soon as they are made. The long poll in
 * live.ts stays as the way back when a network blocks WebSockets; both read the same edits.
 *
 * Order of a connection:
 *   1. The upgrade is checked: WebSocket version, key, and the origin against the allowed list.
 *   2. The server sends `hello`; the client must send `auth` (its session token) within 5 s.
 *      Nothing else is accepted before, and no token ever travels in the address.
 *   3. `sub` opens a project (after a read check); the server sends what is new since `after`
 *      and then every new edit. `change` sends an edit (after a write check) and is answered
 *      with `ack` and its number, or `nack`. Sending the same edit again answers with the
 *      number it already has.
 *
 * Guards: frames of at most 1 MiB and binary only (ws-frames.ts), at most 20 connections waiting
 * to log in per address and 20 per person, 50 projects per connection, a token bucket for edits,
 * a ping every 25 s with the connection dropped after two unanswered, and a connection closed
 * when it falls more than 8 MiB behind in reading.
 */

import { createHash } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Socket } from 'node:net';
import { isHexId } from '../protocol/bytes.ts';
import {
  decodeLive,
  encodeLive,
  LIVE_VERSION,
  type LiveMessage,
  type LiveType,
  LiveWireError,
  type Payloads,
  TYPE,
} from '../protocol/live-wire.ts';
import type { LivePoll } from '../protocol/wire.ts';
import { type Auth, HttpError } from './auth.ts';
import { clock } from './clock.ts';
import { EDIT_BURST, EDIT_RATE } from './limits.ts';
import type { Live } from './live.ts';
import { log, network } from './log.ts';
import { metrics } from './metrics.ts';
import type { Vaults } from './vaults.ts';
import { CLOSE, closePayload, FrameError, FrameReader, frame, OP } from './ws-frames.ts';

const PATH = '/v1/live/socket';
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 1024 * 1024;
const AUTH_MS = 5_000;
const PING_MS = 25_000;
const MAX_UNAUTHENTICATED_PER_ADDRESS = 20;
const MAX_PER_PERSON = 20;
const MAX_SUBSCRIPTIONS = 50;
/** Behind this many unread bytes a connection is closed; the client resumes from its last number. */
const MAX_BEHIND = 8 * 1024 * 1024;

export interface SocketOptions {
  auth: Auth;
  vaults: Vaults;
  live: Live;
  allowedOrigins: readonly string[];
  address: (req: IncomingMessage) => string;
  /** How long a connection may take to log in; shorter only in tests. */
  authMs?: number;
}

/** Adds the live socket to `server`; returns a function that closes every open connection. */
export function attachLiveSocket(server: Server, options: SocketOptions): () => void {
  const open = new Set<Connection>();
  const waiting = new Map<string, number>();
  const people = new Map<string, number>();

  server.on('upgrade', (req: IncomingMessage, socket: Socket) => {
    const path = (req.url ?? '').split('?')[0];
    if (path !== PATH) return refuse(socket, 404, 'Not Found');
    const key = req.headers['sec-websocket-key'];
    if (
      req.headers.upgrade?.toLowerCase() !== 'websocket' ||
      req.headers['sec-websocket-version'] !== '13' ||
      typeof key !== 'string' ||
      Buffer.from(key, 'base64').length !== 16
    ) {
      return refuse(socket, 400, 'Bad Request');
    }
    const origin = req.headers.origin;
    const anyOrigin = options.allowedOrigins.includes('*');
    if (origin !== undefined && !anyOrigin && !options.allowedOrigins.includes(origin)) {
      log('live', { result: 'refused', code: 403, reason: 'origin' });
      return refuse(socket, 403, 'Forbidden');
    }
    const from = options.address(req);
    if ((waiting.get(from) ?? 0) >= MAX_UNAUTHENTICATED_PER_ADDRESS) {
      metrics.limited.inc({ key: 'socket-address' });
      return refuse(socket, 429, 'Too Many Requests');
    }
    const accept = createHash('sha1')
      .update(key + GUID)
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.setNoDelay(true);
    waiting.set(from, (waiting.get(from) ?? 0) + 1);
    const connection = new Connection(socket, from, options, {
      authenticated: (user) => {
        waiting.set(from, Math.max(0, (waiting.get(from) ?? 1) - 1));
        const count = (people.get(user) ?? 0) + 1;
        if (count > MAX_PER_PERSON) return false;
        people.set(user, count);
        return true;
      },
      closed: (user, wasWaiting) => {
        open.delete(connection);
        if (wasWaiting) waiting.set(from, Math.max(0, (waiting.get(from) ?? 1) - 1));
        if (user !== null) people.set(user, Math.max(0, (people.get(user) ?? 1) - 1));
      },
    });
    open.add(connection);
  });

  return () => {
    for (const connection of open) connection.close(CLOSE.goingAway, 'server stopping');
  };
}

interface Hooks {
  /** Returns false when this person already has too many connections. */
  authenticated(user: string): boolean;
  closed(user: string | null, wasWaiting: boolean): void;
}

class Connection {
  readonly #socket: Socket;
  readonly #options: SocketOptions;
  readonly #hooks: Hooks;
  readonly #reader = new FrameReader(MAX_MESSAGE);
  readonly #network: string;
  #user: string | null = null;
  #closed = false;
  #missedPongs = 0;
  readonly #subscriptions = new Map<number, { stop: () => void; sending: Promise<void> }>();
  #tokens = EDIT_BURST;
  #refilled = clock.now();
  readonly #authTimer: NodeJS.Timeout;
  readonly #pingTimer: NodeJS.Timeout;

  constructor(socket: Socket, from: string, options: SocketOptions, hooks: Hooks) {
    this.#socket = socket;
    this.#options = options;
    this.#hooks = hooks;
    this.#network = network(from);
    this.#authTimer = setTimeout(
      () => this.close(CLOSE.policy, 'log in first'),
      options.authMs ?? AUTH_MS,
    );
    this.#authTimer.unref();
    this.#pingTimer = setInterval(() => this.#ping(), PING_MS);
    this.#pingTimer.unref();
    socket.on('data', (chunk: Buffer) => this.#data(chunk));
    socket.on('error', () => this.#gone());
    socket.on('close', () => this.#gone());
    this.#send(TYPE.hello, 0, 0, { protoMin: LIVE_VERSION, protoMax: LIVE_VERSION });
  }

  close(code: number, reason: string): void {
    if (this.#closed) return;
    this.#write(frame(OP.close, closePayload(code, reason)));
    this.#socket.end();
    // A client that never answers the close is cut off.
    setTimeout(() => this.#socket.destroy(), 2_000).unref();
    this.#gone();
  }

  #gone(): void {
    if (this.#closed) return;
    this.#closed = true;
    clearTimeout(this.#authTimer);
    clearInterval(this.#pingTimer);
    for (const sub of this.#subscriptions.values()) sub.stop();
    this.#subscriptions.clear();
    this.#hooks.closed(this.#user, this.#user === null);
  }

  #ping(): void {
    if (this.#missedPongs >= 2) {
      this.#socket.destroy();
      return;
    }
    this.#missedPongs += 1;
    this.#write(frame(OP.ping, new Uint8Array(0)));
  }

  #data(chunk: Buffer): void {
    let messages: ReturnType<FrameReader['push']>;
    try {
      messages = this.#reader.push(new Uint8Array(chunk));
    } catch (error) {
      const code = error instanceof FrameError ? error.code : CLOSE.protocolError;
      log('live', { result: 'closed', code, ip: this.#network });
      this.close(code, error instanceof Error ? error.message : 'protocol error');
      return;
    }
    for (const message of messages) {
      if (message.kind === 'ping') this.#write(frame(OP.pong, message.data));
      else if (message.kind === 'pong') this.#missedPongs = 0;
      else if (message.kind === 'close') this.close(CLOSE.normal, '');
      else void this.#message(message.data);
    }
  }

  async #message(bytes: Uint8Array): Promise<void> {
    let message: LiveMessage;
    try {
      message = decodeLive(bytes);
    } catch (error) {
      if (error instanceof LiveWireError) this.close(CLOSE.protocolError, error.message);
      return;
    }
    if (this.#user === null) {
      if (message.type !== TYPE.auth) return this.close(CLOSE.policy, 'log in first');
      return this.#auth(message as LiveMessage<typeof TYPE.auth>);
    }
    try {
      if (message.type === TYPE.sub) await this.#subscribe(message as LiveMessage<typeof TYPE.sub>);
      else if (message.type === TYPE.unsub) this.#unsubscribe(message.stream);
      else if (message.type === TYPE.change)
        await this.#change(message as LiveMessage<typeof TYPE.change>);
      else this.close(CLOSE.protocolError, 'unexpected message');
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      const id =
        message.type === TYPE.change
          ? (message.payload as Payloads[typeof TYPE.change]).id
          : undefined;
      this.#send(TYPE.nack, message.stream, 0, {
        ...(id === undefined ? {} : { id }),
        status,
        message: error instanceof Error ? error.message : 'The server ran into a problem.',
      });
    }
  }

  async #auth(message: LiveMessage<typeof TYPE.auth>): Promise<void> {
    const { token, protoMin, protoMax } = message.payload;
    if (typeof token !== 'string') return this.close(CLOSE.policy, 'log in first');
    if (!(protoMin <= LIVE_VERSION && LIVE_VERSION <= protoMax)) {
      return this.close(CLOSE.unsupportedVersion, 'unsupported protocol version');
    }
    let user: string;
    try {
      user = await this.#options.auth.require(`Bearer ${token}`);
    } catch {
      metrics.logins.inc({ result: 'fail' });
      log('live', { result: 'fail', code: 401 });
      return this.close(CLOSE.policy, 'the login was not accepted');
    }
    clearTimeout(this.#authTimer);
    if (!this.#hooks.authenticated(user)) {
      this.#user = user;
      metrics.limited.inc({ key: 'socket-person' });
      return this.close(CLOSE.tryAgainLater, 'too many connections');
    }
    this.#user = user;
    this.#send(TYPE.authOk, 0, 0, { proto: LIVE_VERSION, serverTime: clock.iso() });
  }

  async #subscribe(message: LiveMessage<typeof TYPE.sub>): Promise<void> {
    const { vault, channel, after, fresh } = message.payload;
    if (!isHexId(vault, 32) || !isHexId(channel, 32)) throw new HttpError(400, 'Not a project.');
    if (this.#subscriptions.has(message.stream)) throw new HttpError(400, 'That stream is open.');
    if (this.#subscriptions.size >= MAX_SUBSCRIPTIONS)
      throw new HttpError(429, 'Too many projects open.');
    await this.#options.vaults.require(vault, this.#user ?? '', 'reader');
    const live = this.#options.live;
    const stream = message.stream;
    let sent = Math.max(0, Math.floor(Number(after) || 0));
    let first = fresh === true;
    // One read at a time per stream, so edits go out in order.
    const state = { stop: () => {}, sending: Promise.resolve() };
    const pump = () => {
      state.sending = state.sending.then(async () => {
        if (this.#closed) return;
        for (;;) {
          const poll: LivePoll = await live.read(vault, channel, sent, false, first);
          first = false;
          if (poll.edits.length === 0 && poll.checkpoint === null) return;
          const seq = poll.edits.at(-1)?.seq ?? poll.checkpoint?.seq ?? sent;
          this.#send(TYPE.edits, stream, seq, {
            edits: poll.edits,
            checkpoint: poll.checkpoint ?? null,
            seq: poll.seq,
            more: seq < poll.seq,
          });
          sent = seq;
          if (seq >= poll.seq || this.#closed) return;
        }
      });
    };
    state.stop = await live.watch(vault, channel, pump);
    this.#subscriptions.set(stream, state);
    pump();
  }

  #unsubscribe(stream: number): void {
    this.#subscriptions.get(stream)?.stop();
    this.#subscriptions.delete(stream);
  }

  async #change(message: LiveMessage<typeof TYPE.change>): Promise<void> {
    const { vault, channel, id, sealed, object } = message.payload;
    if (!isHexId(vault, 32)) throw new HttpError(400, 'Not a vault.');
    const now = clock.now();
    this.#tokens = Math.min(EDIT_BURST, this.#tokens + ((now - this.#refilled) / 1000) * EDIT_RATE);
    this.#refilled = now;
    if (this.#tokens < 1) {
      metrics.limited.inc({ key: 'edits' });
      this.#send(TYPE.limit, message.stream, 0, {
        retryAfterMs: Math.ceil(((1 - this.#tokens) / EDIT_RATE) * 1000),
        message: 'Slow down: edits are coming faster than this server takes them.',
      });
      throw new HttpError(429, 'Too many edits at once.');
    }
    this.#tokens -= 1;
    // Writers anywhere; readers only into a comment channel.
    await this.#options.vaults.mayAppend(vault, this.#user ?? '', channel);
    const seq = await this.#options.live.append(vault, channel, this.#user ?? '', {
      id,
      ...(sealed === undefined ? {} : { sealed }),
      ...(object === undefined ? {} : { object }),
    });
    this.#send(TYPE.ack, message.stream, seq, { id, seq });
  }

  #send<T extends LiveType>(type: T, stream: number, seq: number, payload: Payloads[T]): void {
    this.#write(frame(OP.binary, encodeLive({ type, stream, seq, payload })));
  }

  #write(bytes: Uint8Array): void {
    if (this.#closed || this.#socket.destroyed) return;
    if (this.#socket.writableLength > MAX_BEHIND) {
      // Far behind in reading: closing is cheaper than queueing, and the client resumes by number.
      metrics.limited.inc({ key: 'backpressure' });
      this.#socket.destroy();
      return;
    }
    this.#socket.write(bytes);
  }
}

function refuse(socket: Socket, status: number, text: string): void {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export { PATH as LIVE_SOCKET_PATH };
