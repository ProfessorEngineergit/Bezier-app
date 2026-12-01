import { faceRef, formatRef } from '@bezier/core';
import { describe, expect, it } from 'vitest';
import { facesCentredIn } from './area-centred.js';

const top = faceRef('extrude-1', 'end');
const side = faceRef('extrude-1', 'side-1');
const middles: Record<string, { x: number; y: number; z: number }> = {
  [formatRef(top)]: { x: 50, y: 50, z: 0 },
  [formatRef(side)]: { x: 150, y: 50, z: 0 },
};
const centroid = (ref: Parameters<typeof formatRef>[0]) => middles[formatRef(ref)] ?? null;
const project = (x: number, y: number) => ({ x, y });

describe('faces centred in a marquee', () => {
  it('takes the faces whose middle is inside, dragged either way', () => {
    const faces = [top, side, null];
    expect(facesCentredIn(faces, { x0: 0, y0: 0, x1: 100, y1: 100 }, centroid, project)).toEqual([
      top,
    ]);
    expect(facesCentredIn(faces, { x0: 200, y0: 100, x1: 0, y1: 0 }, centroid, project)).toEqual([
      top,
      side,
    ]);
  });

  it('leaves out a face behind the camera', () => {
    expect(facesCentredIn([top], { x0: 0, y0: 0, x1: 100, y1: 100 }, centroid, () => null)).toEqual(
      [],
    );
  });
});
