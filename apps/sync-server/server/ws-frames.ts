/**
 * WebSocket frames (RFC 6455), read and written by hand: Node has a WebSocket client but no
 * server, and the sync server takes no dependencies. Strict on purpose, since everything here
 * comes from the network before anyone has logged in:
 *
 * - client frames must be masked, reserved bits clear, lengths in their shortest form;
 * - control frames (close, ping, pong) are at most 125 bytes and never fragmented;
 * - only binary messages: Bezier sends sealed bytes, never text;
 * - a message, after joining its fragments, is at most `maxMessage` bytes.
 *
 * A violation throws `FrameError` with the close code the connection ends with.
 */

export const OP = {
  continuation: 0x0,
  text: 0x1,
  binary: 0x2,
  close: 0x8,
  ping: 0x9,
  pong: 0xa,
} as const;

/** Close codes used here (RFC 6455 section 7.4, and 4000-4999 for the application). */
export const CLOSE = {
  normal: 1000,
  goingAway: 1001,
  protocolError: 1002,
  unsupportedData: 1003,
  policy: 1008,
  tooBig: 1009,
  tryAgainLater: 1013,
  unsupportedVersion: 4001,
  removed: 4003,
} as const;

export class FrameError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

export type Message =
  | { kind: 'binary'; data: Uint8Array }
  | { kind: 'ping'; data: Uint8Array }
  | { kind: 'pong'; data: Uint8Array }
  | { kind: 'close'; code: number; reason: string };

/**
 * Collects bytes as they arrive and hands out whole messages. One per connection; `push` returns
 * every message the new bytes completed, and throws `FrameError` on the first violation.
 */
export class FrameReader {
  readonly #maxMessage: number;
  #buffer: Uint8Array = new Uint8Array(0);
  #fragments: Uint8Array[] = [];
  #fragmentBytes = 0;

  constructor(maxMessage: number) {
    this.#maxMessage = maxMessage;
  }

  push(chunk: Uint8Array): Message[] {
    this.#buffer = concat([this.#buffer, chunk]);
    const out: Message[] = [];
    for (;;) {
      const frame = this.#next();
      if (frame === null) return out;
      const message = this.#accept(frame);
      if (message !== null) out.push(message);
    }
  }

  /** One frame from the buffer, or null when it is not all here yet. */
  #next(): { fin: boolean; opcode: number; payload: Uint8Array } | null {
    const b = this.#buffer;
    if (b.length < 2) return null;
    const first = b[0] ?? 0;
    const second = b[1] ?? 0;
    const fin = (first & 0x80) !== 0;
    if ((first & 0x70) !== 0) throw new FrameError(CLOSE.protocolError, 'reserved bits set');
    const opcode = first & 0x0f;
    if ((second & 0x80) === 0) throw new FrameError(CLOSE.protocolError, 'client frame not masked');
    let length = second & 0x7f;
    let at = 2;
    if (length === 126) {
      if (b.length < 4) return null;
      length = ((b[2] ?? 0) << 8) | (b[3] ?? 0);
      if (length < 126) throw new FrameError(CLOSE.protocolError, 'length not in shortest form');
      at = 4;
    } else if (length === 127) {
      if (b.length < 10) return null;
      // Messages are far below 2^32, so a high word other than zero is already too big.
      const high = new DataView(b.buffer, b.byteOffset + 2, 4).getUint32(0);
      const low = new DataView(b.buffer, b.byteOffset + 6, 4).getUint32(0);
      if (high !== 0 || low > this.#maxMessage) throw new FrameError(CLOSE.tooBig, 'frame too big');
      if (low < 65_536) throw new FrameError(CLOSE.protocolError, 'length not in shortest form');
      length = low;
      at = 10;
    }
    if (opcode >= 0x8) {
      if (!fin) throw new FrameError(CLOSE.protocolError, 'fragmented control frame');
      if (length > 125) throw new FrameError(CLOSE.protocolError, 'control frame too long');
    }
    if (length > this.#maxMessage) throw new FrameError(CLOSE.tooBig, 'frame too big');
    if (b.length < at + 4 + length) return null;
    const mask = b.subarray(at, at + 4);
    const payload = new Uint8Array(length);
    for (let i = 0; i < length; i++) payload[i] = (b[at + 4 + i] ?? 0) ^ (mask[i & 3] ?? 0);
    this.#buffer = b.subarray(at + 4 + length);
    return { fin, opcode, payload };
  }

  #accept(frame: { fin: boolean; opcode: number; payload: Uint8Array }): Message | null {
    const { fin, opcode, payload } = frame;
    switch (opcode) {
      case OP.ping:
        return { kind: 'ping', data: payload };
      case OP.pong:
        return { kind: 'pong', data: payload };
      case OP.close:
        return closeOf(payload);
      case OP.text:
        throw new FrameError(CLOSE.unsupportedData, 'text frames are not accepted');
      case OP.binary:
        if (this.#fragments.length > 0) {
          throw new FrameError(CLOSE.protocolError, 'new message inside a fragmented one');
        }
        if (fin) return { kind: 'binary', data: payload };
        this.#fragments = [payload];
        this.#fragmentBytes = payload.length;
        return null;
      case OP.continuation: {
        if (this.#fragments.length === 0) {
          throw new FrameError(CLOSE.protocolError, 'continuation without a start');
        }
        this.#fragmentBytes += payload.length;
        if (this.#fragmentBytes > this.#maxMessage) {
          throw new FrameError(CLOSE.tooBig, 'message too big');
        }
        this.#fragments.push(payload);
        if (!fin) return null;
        const data = concat(this.#fragments);
        this.#fragments = [];
        this.#fragmentBytes = 0;
        return { kind: 'binary', data };
      }
      default:
        throw new FrameError(CLOSE.protocolError, `unknown opcode ${opcode}`);
    }
  }
}

function closeOf(payload: Uint8Array): Message {
  if (payload.length === 0) return { kind: 'close', code: CLOSE.normal, reason: '' };
  if (payload.length === 1) throw new FrameError(CLOSE.protocolError, 'close frame of one byte');
  const code = ((payload[0] ?? 0) << 8) | (payload[1] ?? 0);
  const valid =
    (code >= 1000 && code <= 1003) ||
    (code >= 1007 && code <= 1014) ||
    (code >= 3000 && code <= 4999);
  if (!valid) throw new FrameError(CLOSE.protocolError, `invalid close code ${code}`);
  let reason: string;
  try {
    reason = new TextDecoder('utf-8', { fatal: true }).decode(payload.subarray(2));
  } catch {
    throw new FrameError(CLOSE.protocolError, 'close reason is not UTF-8');
  }
  return { kind: 'close', code, reason };
}

/** A server frame: never masked, always final. */
export function frame(opcode: number, payload: Uint8Array): Uint8Array {
  const length = payload.length;
  const head =
    length < 126 ? new Uint8Array(2) : length < 65_536 ? new Uint8Array(4) : new Uint8Array(10);
  head[0] = 0x80 | opcode;
  if (length < 126) {
    head[1] = length;
  } else if (length < 65_536) {
    head[1] = 126;
    head[2] = length >> 8;
    head[3] = length & 0xff;
  } else {
    head[1] = 127;
    new DataView(head.buffer).setUint32(6, length);
  }
  return concat([head, payload]);
}

/** The payload of a close frame. */
export function closePayload(code: number, reason = ''): Uint8Array {
  const text = new TextEncoder().encode(reason).subarray(0, 123);
  const out = new Uint8Array(2 + text.length);
  out[0] = code >> 8;
  out[1] = code & 0xff;
  out.set(text, 2);
  return out;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0] ?? new Uint8Array(0);
  let size = 0;
  for (const part of parts) size += part.length;
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
