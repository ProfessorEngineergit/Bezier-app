/**
 * Messages on the live connection (WebSocket, with the long poll as the way back when a network
 * blocks it). Each message is a fixed 20-byte head and a payload:
 *
 *   u8 version | u8 type | u16 flags | u32 stream | u64 seq | u32 length | payload
 *
 * `stream` numbers a subscription within one connection; `seq` is an edit's number where the
 * message carries one. Payloads are JSON for now; edits inside them are already sealed, so the
 * server reads only what it needs to route them.
 */

import type { LiveCheckpoint, LiveEditEntry } from './wire.ts';

export const LIVE_VERSION = 1;

export const TYPE = {
  hello: 1,
  auth: 2,
  authOk: 3,
  sub: 4,
  unsub: 5,
  change: 6,
  ack: 7,
  nack: 8,
  edits: 9,
  limit: 10,
} as const;

export type LiveType = (typeof TYPE)[keyof typeof TYPE];

/** What each message type carries. */
export interface Payloads {
  [TYPE.hello]: { protoMin: number; protoMax: number };
  [TYPE.auth]: { token: string; protoMin: number; protoMax: number };
  [TYPE.authOk]: { proto: number; serverTime: string };
  [TYPE.sub]: { vault: string; channel: string; after: number; fresh?: boolean };
  [TYPE.unsub]: Record<string, never>;
  [TYPE.change]: { vault: string; channel: string; id: string; sealed?: string; object?: string };
  [TYPE.ack]: { id: string; seq: number };
  [TYPE.nack]: { id?: string; status: number; message: string };
  [TYPE.edits]: {
    edits: LiveEditEntry[];
    checkpoint: LiveCheckpoint | null;
    seq: number;
    more: boolean;
  };
  [TYPE.limit]: { retryAfterMs: number; message: string };
}

export interface LiveMessage<T extends LiveType = LiveType> {
  type: T;
  stream: number;
  seq: number;
  payload: Payloads[T];
}

const HEAD = 20;

export function encodeLive<T extends LiveType>(message: LiveMessage<T>): Uint8Array<ArrayBuffer> {
  const body = new TextEncoder().encode(JSON.stringify(message.payload));
  const out = new Uint8Array(HEAD + body.length);
  const view = new DataView(out.buffer);
  view.setUint8(0, LIVE_VERSION);
  view.setUint8(1, message.type);
  view.setUint16(2, 0);
  view.setUint32(4, message.stream);
  view.setBigUint64(8, BigInt(message.seq));
  view.setUint32(16, body.length);
  out.set(body, HEAD);
  return out;
}

export class LiveWireError extends Error {}

/** Reads a message; throws `LiveWireError` on anything malformed. */
export function decodeLive(bytes: Uint8Array): LiveMessage {
  if (bytes.length < HEAD) throw new LiveWireError('message shorter than its head');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint8(0) !== LIVE_VERSION) throw new LiveWireError('unknown message version');
  const type = view.getUint8(1);
  if (!Object.values(TYPE).includes(type as LiveType)) throw new LiveWireError('unknown type');
  const length = view.getUint32(16);
  if (length !== bytes.length - HEAD) throw new LiveWireError('length does not match');
  const seq = view.getBigUint64(8);
  if (seq > BigInt(Number.MAX_SAFE_INTEGER)) throw new LiveWireError('seq out of range');
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(HEAD)));
  } catch {
    throw new LiveWireError('payload is not JSON');
  }
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new LiveWireError('payload is not an object');
  }
  return {
    type: type as LiveType,
    stream: view.getUint32(4),
    seq: Number(seq),
    payload: payload as Payloads[LiveType],
  };
}
