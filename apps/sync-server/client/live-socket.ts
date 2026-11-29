/**
 * The device's one live connection to a server (server/ws.ts), shared by every open project.
 * `LiveChannel` reads and sends through it when it is up and falls back to the long poll when it
 * is not, so a network that blocks WebSockets only makes Bezier a little slower.
 *
 * - Connects on first use and logs in with the session's token as the first message.
 * - Reconnects with exponential backoff and full jitter (500 ms, at most 30 s), and opens every
 *   project again from the last number it handed out.
 * - After two failed attempts in a row it stands down for five minutes; `available` is false
 *   meanwhile and everything goes through HTTP.
 */

import {
  decodeLive,
  encodeLive,
  LIVE_VERSION,
  type LiveMessage,
  type LiveType,
  type Payloads,
  TYPE,
} from '../protocol/live-wire.ts';
import type { LiveCheckpoint, LiveEditEntry } from '../protocol/wire.ts';
// Used only when an edit is refused, long after both modules have loaded.
import { SyncError } from './connection.ts';

export interface LivePollRaw {
  seq: number;
  checkpoint?: LiveCheckpoint;
  edits: LiveEditEntry[];
}

const BACKOFF_BASE_MS = 500;
const BACKOFF_CAP_MS = 30_000;
const STAND_DOWN_MS = 5 * 60_000;
const ACK_MS = 15_000;
/** As long as the long poll holds, so a quiet project answers the same way on both. */
const WAIT_MS = 25_000;

type Socketish = Pick<WebSocket, 'send' | 'close' | 'readyState' | 'addEventListener'> & {
  binaryType: BinaryType;
};

export interface LiveSocketOptions {
  /** `ws://` or `wss://` address of `/v1/live/socket`. */
  url: string;
  /** The session token, logging in first if there is none or it was refused. */
  token(refresh: boolean): Promise<string>;
  /** Made a constructor so tests can hand in their own. */
  WebSocketImpl?: new (
    url: string,
  ) => Socketish;
}

interface Subscription {
  vault: string;
  channel: string;
  /** The highest number handed to the reader. */
  delivered: number;
  fresh: boolean;
  queue: LivePollRaw[];
  wake: (() => void) | null;
  /** Set when the server refused the project; the reader gets it and the long poll is asked. */
  error: SyncError | null;
}

export class LiveSocket {
  readonly #options: LiveSocketOptions;
  #socket: Socketish | null = null;
  #ready: Promise<boolean> | null = null;
  #failures = 0;
  #standDownUntil = 0;
  #nextStream = 1;
  /** How long the server last asked to wait before more edits. */
  #retryAfterMs = 0;
  readonly #subs = new Map<number, Subscription>();
  readonly #acks = new Map<
    string,
    { resolve: (seq: number) => void; reject: (e: Error) => void }
  >();

  constructor(options: LiveSocketOptions) {
    this.#options = options;
  }

  /** Whether to try the socket now; false while standing down or where there is none. */
  get available(): boolean {
    const Impl = this.#options.WebSocketImpl ?? globalThis.WebSocket;
    return Impl !== undefined && Date.now() >= this.#standDownUntil;
  }

  /**
   * What is new in a project after `after`, as the long poll answers: waits until there is
   * something or about half a minute has passed. Throws when the socket cannot be used, so the
   * caller asks the long poll instead.
   */
  async next(vault: string, channel: string, after: number, fresh: boolean, signal?: AbortSignal) {
    if (!(await this.#connect())) throw new Error('live socket unavailable');
    const sub = this.#subscription(vault, channel, after, fresh);
    const deadline = Date.now() + WAIT_MS;
    for (;;) {
      if (sub.error !== null) {
        this.#forget(sub);
        throw sub.error;
      }
      // Drop what the reader already has (it moved on through another path, or a resend).
      sub.queue = sub.queue.filter(
        (poll) =>
          (poll.edits.at(-1)?.seq ?? poll.checkpoint?.seq ?? 0) > after ||
          poll.checkpoint !== undefined,
      );
      const ready = sub.queue.shift();
      if (ready !== undefined) {
        const edits = ready.edits.filter(
          (edit) => edit.seq > after || ready.checkpoint !== undefined,
        );
        const last = edits.at(-1)?.seq ?? ready.checkpoint?.seq ?? after;
        sub.delivered = Math.max(sub.delivered, last);
        return { ...ready, edits };
      }
      const left = deadline - Date.now();
      if (left <= 0 || signal?.aborted === true) return { seq: after, edits: [] };
      if (this.#socket === null) throw new Error('live socket closed');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, left);
        signal?.addEventListener('abort', done, { once: true });
        sub.wake = done;
        function done() {
          clearTimeout(timer);
          signal?.removeEventListener('abort', done);
          resolve();
        }
      });
    }
  }

  /**
   * Sends an edit and resolves with its number. Throws when the socket cannot carry it. When the
   * server says to slow down, waits as long as it asks and sends again.
   */
  async change(payload: Payloads[typeof TYPE.change]): Promise<number> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.#changeOnce(payload);
      } catch (error) {
        const limited = error instanceof SyncError && error.status === 429;
        if (!limited || attempt >= 20) throw error;
        await new Promise((resolve) => setTimeout(resolve, Math.max(50, this.#retryAfterMs)));
      }
    }
  }

  async #changeOnce(payload: Payloads[typeof TYPE.change]): Promise<number> {
    if (!(await this.#connect())) throw new Error('live socket unavailable');
    return new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#acks.delete(payload.id);
        reject(new Error('no answer to the edit'));
      }, ACK_MS);
      this.#acks.set(payload.id, {
        resolve: (seq) => {
          clearTimeout(timer);
          resolve(seq);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.#send(TYPE.change, 0, payload);
    });
  }

  close(): void {
    this.#socket?.close(1000, '');
    this.#socket = null;
    this.#ready = null;
  }

  #subscription(vault: string, channel: string, after: number, fresh: boolean): Subscription {
    for (const sub of this.#subs.values()) {
      if (sub.vault === vault && sub.channel === channel) return sub;
    }
    const stream = this.#nextStream++;
    const sub: Subscription = {
      vault,
      channel,
      delivered: after,
      fresh,
      queue: [],
      wake: null,
      error: null,
    };
    this.#subs.set(stream, sub);
    this.#send(TYPE.sub, stream, { vault, channel, after, ...(fresh ? { fresh: true } : {}) });
    return sub;
  }

  #forget(sub: Subscription): void {
    for (const [stream, known] of this.#subs) if (known === sub) this.#subs.delete(stream);
  }

  #connect(): Promise<boolean> {
    if (!this.available) return Promise.resolve(false);
    if (this.#ready !== null) return this.#ready;
    this.#ready = this.#open(false).then(
      (ok) => {
        if (!ok) this.#ready = null;
        return ok;
      },
      () => {
        this.#ready = null;
        return false;
      },
    );
    return this.#ready;
  }

  async #open(refreshed: boolean): Promise<boolean> {
    const Impl = this.#options.WebSocketImpl ?? globalThis.WebSocket;
    const token = await this.#options.token(refreshed);
    const socket = new Impl(this.#options.url);
    socket.binaryType = 'arraybuffer';
    const ok = await new Promise<boolean | 'refused'>((resolve) => {
      let settled = false;
      const settle = (value: boolean | 'refused') => {
        if (!settled) {
          settled = true;
          resolve(value);
        }
      };
      socket.addEventListener('message', (event) => {
        const message = decodeLive(new Uint8Array(event.data as ArrayBuffer));
        if (message.type === TYPE.hello) {
          socket.send(
            encodeLive({
              type: TYPE.auth,
              stream: 0,
              seq: 0,
              payload: { token, protoMin: LIVE_VERSION, protoMax: LIVE_VERSION },
            }),
          );
        } else if (message.type === TYPE.authOk) {
          settle(true);
        } else {
          this.#receive(message);
        }
      });
      socket.addEventListener('close', (event) => {
        // A refused login (1008) is worth one retry with a fresh session.
        settle(event.code === 1008 ? 'refused' : false);
        if (this.#socket === socket) this.#lost();
      });
      socket.addEventListener('error', () => settle(false));
      setTimeout(() => settle(false), 10_000);
    });
    if (ok === 'refused' && !refreshed) return this.#open(true);
    if (ok !== true) {
      this.#failures += 1;
      if (this.#failures >= 2) this.#standDownUntil = Date.now() + STAND_DOWN_MS;
      try {
        socket.close();
      } catch {
        // Already closed.
      }
      return false;
    }
    this.#failures = 0;
    this.#socket = socket;
    // Projects open before a reconnect continue from what their reader has.
    for (const [stream, sub] of this.#subs) {
      sub.queue = [];
      this.#send(TYPE.sub, stream, {
        vault: sub.vault,
        channel: sub.channel,
        after: sub.delivered,
      });
    }
    return true;
  }

  #lost(): void {
    this.#socket = null;
    this.#ready = null;
    for (const pending of this.#acks.values()) pending.reject(new Error('live socket closed'));
    this.#acks.clear();
    for (const sub of this.#subs.values()) sub.wake?.();
    // Back after a pause with jitter, if anyone is still reading.
    if (this.#subs.size > 0 && this.available) {
      const delay = Math.random() * Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** this.#failures);
      setTimeout(() => void this.#connect(), delay);
    }
  }

  #receive(message: LiveMessage): void {
    if (message.type === TYPE.edits) {
      const sub = this.#subs.get(message.stream);
      if (sub === undefined) return;
      const payload = message.payload as Payloads[typeof TYPE.edits];
      sub.queue.push({
        seq: payload.seq,
        edits: payload.edits,
        ...(payload.checkpoint === null ? {} : { checkpoint: payload.checkpoint }),
      });
      sub.wake?.();
    } else if (message.type === TYPE.limit) {
      this.#retryAfterMs = (message.payload as Payloads[typeof TYPE.limit]).retryAfterMs;
    } else if (message.type === TYPE.ack) {
      const { id, seq } = message.payload as Payloads[typeof TYPE.ack];
      this.#acks.get(id)?.resolve(seq);
      this.#acks.delete(id);
    } else if (message.type === TYPE.nack) {
      const { id, status, message: text } = message.payload as Payloads[typeof TYPE.nack];
      const error = new SyncError(status, text, { message: text });
      if (id !== undefined) {
        this.#acks.get(id)?.reject(error);
        this.#acks.delete(id);
      } else {
        const sub = this.#subs.get(message.stream);
        if (sub !== undefined) {
          sub.error = error;
          sub.wake?.();
        }
      }
    }
  }

  #send<T extends LiveType>(type: T, stream: number, payload: Payloads[T]): void {
    this.#socket?.send(encodeLive({ type, stream, seq: 0, payload }));
  }
}
