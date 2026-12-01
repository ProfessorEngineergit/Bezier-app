import { faceRef } from '@bezier/core';
import { describe, expect, it } from 'vitest';
import { nearestSurface } from './nearest-surface.js';

/** Two triangles: a 10 mm square on z = 0 (face 0), and one standing at x = 20 (face 1). */
function mesh() {
  return {
    positions: new Float32Array([0, 0, 0, 10, 0, 0, 10, 10, 0, 20, 0, 0, 20, 10, 0, 20, 0, 10]),
    indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
    triangleFaces: new Uint32Array([0, 1]),
  };
}
const refs = [faceRef('extrude-1', 'end'), faceRef('extrude-2', 'side-1')];

describe('the surface nearest a point', () => {
  it('drops a point straight onto the triangle under it', () => {
    const hit = nearestSurface(mesh(), refs, 8, 2, 5);
    expect(hit?.point).toEqual({ x: 8, y: 2, z: 0 });
    expect(hit?.distance).toBeCloseTo(5);
    expect(hit?.ref).toEqual(refs[0]);
  });

  it('takes a corner or an edge when the point lies beside the triangle', () => {
    expect(nearestSurface(mesh(), refs, -3, -4, 0)?.point).toEqual({ x: 0, y: 0, z: 0 });
    expect(nearestSurface(mesh(), refs, 5, -2, 0)?.point).toEqual({ x: 5, y: 0, z: 0 });
  });

  it('finds the other face when that one is nearer', () => {
    expect(nearestSurface(mesh(), refs, 21, 2, 2)?.ref).toEqual(refs[1]);
  });

  it('answers nothing for an empty model', () => {
    const empty = {
      positions: new Float32Array(),
      indices: new Uint32Array(),
      triangleFaces: new Uint32Array(),
    };
    expect(nearestSurface(empty, [], 0, 0, 0)).toBeNull();
    expect(nearestSurface(null, [], 0, 0, 0)).toBeNull();
  });
});
