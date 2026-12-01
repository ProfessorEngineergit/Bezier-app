/**
 * The point on the model nearest a world point, and the face it lies on. For something pinned to a
 * face that is no longer there (a comment on a fillet that was taken away): it moves to the surface
 * that took the face's place. One pass over the triangles; answers are kept per mesh, so asking
 * again every frame costs a lookup until the model changes.
 */

import type { StableRef } from '@bezier/core';

interface MeshLike {
  positions: Float32Array;
  indices: Uint32Array;
  triangleFaces: Uint32Array;
}

export interface SurfacePoint {
  point: { x: number; y: number; z: number };
  /** The face it lies on, when that face has a name. */
  ref: StableRef | null;
  /** How far it is from the point asked about, in millimetres. */
  distance: number;
}

const answers = new WeakMap<MeshLike, Map<string, SurfacePoint | null>>();

export function nearestSurface(
  mesh: MeshLike | null,
  faceRefs: readonly (StableRef | null)[],
  x: number,
  y: number,
  z: number,
): SurfacePoint | null {
  if (mesh === null || mesh.indices.length === 0) return null;
  let known = answers.get(mesh);
  if (known === undefined) {
    known = new Map();
    answers.set(mesh, known);
  }
  const key = `${x},${y},${z}`;
  const cached = known.get(key);
  if (cached !== undefined) return cached;

  const p = mesh.positions;
  const out: [number, number, number] = [0, 0, 0];
  let best = Number.POSITIVE_INFINITY;
  let bestTriangle = -1;
  const bestPoint: [number, number, number] = [0, 0, 0];
  for (let t = 0; t < mesh.indices.length / 3; t++) {
    const a = (mesh.indices[t * 3] ?? 0) * 3;
    const b = (mesh.indices[t * 3 + 1] ?? 0) * 3;
    const c = (mesh.indices[t * 3 + 2] ?? 0) * 3;
    closestOnTriangle(x, y, z, p, a, b, c, out);
    const d = (out[0] - x) ** 2 + (out[1] - y) ** 2 + (out[2] - z) ** 2;
    if (d < best) {
      best = d;
      bestTriangle = t;
      bestPoint[0] = out[0];
      bestPoint[1] = out[1];
      bestPoint[2] = out[2];
    }
  }
  const face = mesh.triangleFaces[bestTriangle];
  const answer: SurfacePoint | null =
    bestTriangle < 0
      ? null
      : {
          point: { x: bestPoint[0], y: bestPoint[1], z: bestPoint[2] },
          ref: face === undefined ? null : (faceRefs[face] ?? null),
          distance: Math.sqrt(best),
        };
  known.set(key, answer);
  return answer;
}

/** Ericson, Real-Time Collision Detection, 5.1.5: by the region of the triangle the point faces. */
function closestOnTriangle(
  px: number,
  py: number,
  pz: number,
  p: Float32Array,
  a: number,
  b: number,
  c: number,
  out: [number, number, number],
): void {
  const ax = p[a] ?? 0;
  const ay = p[a + 1] ?? 0;
  const az = p[a + 2] ?? 0;
  const abx = (p[b] ?? 0) - ax;
  const aby = (p[b + 1] ?? 0) - ay;
  const abz = (p[b + 2] ?? 0) - az;
  const acx = (p[c] ?? 0) - ax;
  const acy = (p[c + 1] ?? 0) - ay;
  const acz = (p[c + 2] ?? 0) - az;
  const set = (v: number, w: number) => {
    out[0] = ax + abx * v + acx * w;
    out[1] = ay + aby * v + acy * w;
    out[2] = az + abz * v + acz * w;
  };
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    set(0, 0);
    return;
  }
  const bpx = apx - abx;
  const bpy = apy - aby;
  const bpz = apz - abz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    set(1, 0);
    return;
  }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    set(d1 / (d1 - d3), 0);
    return;
  }
  const cpx = apx - acx;
  const cpy = apy - acy;
  const cpz = apz - acz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    set(0, 1);
    return;
  }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    set(0, d2 / (d2 - d6));
    return;
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    set(1 - w, w);
    return;
  }
  const denominator = 1 / (va + vb + vc);
  set(vb * denominator, vc * denominator);
}
