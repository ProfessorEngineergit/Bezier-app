import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CLOSE, closePayload, FrameError, FrameReader, frame, OP } from './ws-frames.ts';

/** A frame as a client sends it: masked. */
function clientFrame(
  opcode: number,
  payload: Uint8Array,
  options: { fin?: boolean; rsv?: number; masked?: boolean; longForm?: boolean } = {},
): Uint8Array {
  const { fin = true, rsv = 0, masked = true, longForm = false } = options;
  const length = payload.length;
  const head: number[] = [(fin ? 0x80 : 0) | (rsv << 4) | opcode];
  const maskBit = masked ? 0x80 : 0;
  if (length < 126 && !longForm) head.push(maskBit | length);
  else if (length < 65_536) head.push(maskBit | 126, length >> 8, length & 0xff);
  else
    head.push(
      maskBit | 127,
      0,
      0,
      0,
      0,
      (length >>> 24) & 0xff,
      (length >> 16) & 0xff,
      (length >> 8) & 0xff,
      length & 0xff,
    );
  const mask = [0x12, 0x34, 0x56, 0x78];
  const body = masked ? payload.map((b, i) => b ^ (mask[i & 3] ?? 0)) : payload;
  return new Uint8Array([...head, ...(masked ? mask : []), ...body]);
}

const bytes = (n: number, fill = 7) => new Uint8Array(n).fill(fill);

function codeOf(fn: () => unknown): number {
  try {
    fn();
  } catch (error) {
    if (error instanceof FrameError) return error.code;
    throw error;
  }
  return 0;
}

test('a binary message is read whole, also when it arrives a byte at a time', () => {
  const reader = new FrameReader(1024);
  const wire = clientFrame(OP.binary, bytes(300));
  const got = [];
  for (const b of wire) got.push(...reader.push(new Uint8Array([b])));
  assert.equal(got.length, 1);
  assert.deepEqual(got[0], { kind: 'binary', data: bytes(300) });
});

test('fragments are joined, and pings in between are answered on their own', () => {
  const reader = new FrameReader(1024);
  const out = reader.push(
    new Uint8Array([
      ...clientFrame(OP.binary, bytes(3, 1), { fin: false }),
      ...clientFrame(OP.ping, bytes(2, 9)),
      ...clientFrame(OP.continuation, bytes(4, 2)),
    ]),
  );
  assert.deepEqual(out, [
    { kind: 'ping', data: bytes(2, 9) },
    { kind: 'binary', data: new Uint8Array([1, 1, 1, 2, 2, 2, 2]) },
  ]);
});

test('a close frame gives its code and reason', () => {
  const reader = new FrameReader(1024);
  assert.deepEqual(reader.push(clientFrame(OP.close, closePayload(CLOSE.goingAway, 'bye'))), [
    { kind: 'close', code: CLOSE.goingAway, reason: 'bye' },
  ]);
});

test('protocol violations end the connection with the right code', () => {
  const read =
    (wire: Uint8Array, max = 1024) =>
    () =>
      new FrameReader(max).push(wire);
  assert.equal(
    codeOf(read(clientFrame(OP.binary, bytes(4), { masked: false }))),
    CLOSE.protocolError,
  );
  assert.equal(codeOf(read(clientFrame(OP.binary, bytes(4), { rsv: 4 }))), CLOSE.protocolError);
  assert.equal(codeOf(read(clientFrame(OP.text, bytes(4)))), CLOSE.unsupportedData);
  assert.equal(codeOf(read(clientFrame(OP.binary, bytes(2000)))), CLOSE.tooBig);
  assert.equal(
    codeOf(read(clientFrame(OP.binary, bytes(10), { longForm: true }))),
    CLOSE.protocolError,
  );
  assert.equal(codeOf(read(clientFrame(OP.ping, bytes(126)))), CLOSE.protocolError);
  assert.equal(codeOf(read(clientFrame(OP.ping, bytes(2), { fin: false }))), CLOSE.protocolError);
  assert.equal(codeOf(read(clientFrame(OP.continuation, bytes(2)))), CLOSE.protocolError);
  assert.equal(codeOf(read(clientFrame(0x3, bytes(2)))), CLOSE.protocolError);
  assert.equal(codeOf(read(clientFrame(OP.close, new Uint8Array([3, 0xe7])))), CLOSE.protocolError);
  // Fragments that add up past the limit are refused before they are all kept.
  const reader = new FrameReader(100);
  reader.push(clientFrame(OP.binary, bytes(60), { fin: false }));
  assert.equal(
    codeOf(() => reader.push(clientFrame(OP.continuation, bytes(60)))),
    CLOSE.tooBig,
  );
});

test('a 64-bit length announcing more than the limit is refused before the body arrives', () => {
  const head = new Uint8Array([0x82, 0xff, 0, 0, 0, 1, 0, 0, 0, 0]);
  assert.equal(
    codeOf(() => new FrameReader(1 << 20).push(head)),
    CLOSE.tooBig,
  );
});

test('server frames use the shortest length form and are never masked', () => {
  assert.deepEqual([...frame(OP.binary, bytes(5)).subarray(0, 2)], [0x82, 5]);
  assert.deepEqual([...frame(OP.binary, bytes(300)).subarray(0, 4)], [0x82, 126, 1, 44]);
  const big = frame(OP.binary, bytes(70_000));
  assert.equal(big[1], 127);
  assert.equal(new DataView(big.buffer, 6, 4).getUint32(0), 70_000);
});

test('any bytes at all either parse or end with a FrameError, never anything else', () => {
  let seed = 42;
  const random = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed;
  };
  for (let round = 0; round < 5000; round++) {
    const reader = new FrameReader(4096);
    const length = random() % 64;
    const wire = new Uint8Array(length).map(() => random() & 0xff);
    // Half the rounds start with a valid header, so the parser gets past the first checks.
    if (round % 2 === 0 && length > 2) {
      wire[0] = 0x82;
      wire[1] = 0x80 | (length - 6 > 0 ? Math.min(125, length - 6) : 0);
    }
    try {
      reader.push(wire);
    } catch (error) {
      assert.ok(error instanceof FrameError, String(error));
    }
  }
});
