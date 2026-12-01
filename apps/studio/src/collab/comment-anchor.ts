/**
 * Where a comment's pin goes on the model as it is now. A comment written on a face goes with that
 * face: moved, turned or made longer, the pin keeps its place on it (the face's middle then, plus
 * the offset from that middle, turned as the face turned). When the face is gone, deleted or
 * replaced by a later step, the pin moves to the nearest surface that is left and says so; with no
 * model left at all, the comment stays in the list without a pin. A comment from before faces were
 * remembered this way, or one on no face, stays where it was written.
 */

import { parseRef, type StableRef } from '@bezier/core';
import type { SurfacePoint } from '@bezier/renderer';
import type { CommentAnchor } from '@bezier/sync';

type Vec = { x: number; y: number; z: number };
type Triple = readonly [number, number, number];

export interface AnchorLookup {
  centroid(ref: StableRef): Vec | null;
  normal(ref: StableRef): Vec | null;
  surfaceNear(x: number, y: number, z: number): SurfacePoint | null;
}

export type Placed =
  /** On its face, or where it was written. */
  | { state: 'on'; point: Triple }
  /** Its face is gone; this is the nearest surface left. */
  | { state: 'moved'; point: Triple }
  /** Nothing of the model is left to pin it to. */
  | { state: 'gone' };

/** The face a comment was written on: the face itself, or the first face of an edge or corner. */
export function faceOf(ref: string | undefined): StableRef | null {
  if (ref === undefined) return null;
  try {
    const parsed = parseRef(ref);
    return parsed.kind === 'face' ? parsed : (parsed.faces[0] ?? null);
  } catch {
    return null;
  }
}

/** Null for a comment on the whole project, which has no pin. */
export function placeAnchor(anchor: CommentAnchor | undefined, look: AnchorLookup): Placed | null {
  const point = anchor?.point;
  if (anchor === undefined || point === undefined) return null;
  const face = faceOf(anchor.ref);
  if (face === null) return { state: 'on', point };
  const middle = look.centroid(face);
  if (middle !== null) {
    const origin = anchor.origin;
    if (origin === undefined) return { state: 'on', point };
    const offset = turned(
      [point[0] - origin[0], point[1] - origin[1], point[2] - origin[2]],
      anchor.normal,
      look.normal(face),
    );
    return {
      state: 'on',
      point: [middle.x + offset[0], middle.y + offset[1], middle.z + offset[2]],
    };
  }
  const near = look.surfaceNear(point[0], point[1], point[2]);
  if (near === null) return { state: 'gone' };
  return { state: 'moved', point: [near.point.x, near.point.y, near.point.z] };
}

/** `v` turned the way normal `from` turns into `to` (Rodrigues, about their cross product). */
function turned(v: Triple, from: Triple | undefined, to: Vec | null): Triple {
  if (from === undefined || to === null) return v;
  const a = unit(from[0], from[1], from[2]);
  const b = unit(to.x, to.y, to.z);
  if (a === null || b === null) return v;
  const c = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  // Turned right round: no single axis says which way, so the offset stays as it is.
  if (c < -0.999) return v;
  const k = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const kx = k[0] ?? 0;
  const ky = k[1] ?? 0;
  const kz = k[2] ?? 0;
  const cross = [ky * v[2] - kz * v[1], kz * v[0] - kx * v[2], kx * v[1] - ky * v[0]];
  const along = (kx * v[0] + ky * v[1] + kz * v[2]) / (1 + c);
  return [
    v[0] * c + (cross[0] ?? 0) + kx * along,
    v[1] * c + (cross[1] ?? 0) + ky * along,
    v[2] * c + (cross[2] ?? 0) + kz * along,
  ];
}

function unit(x: number, y: number, z: number): Triple | null {
  const length = Math.hypot(x, y, z);
  return length < 1e-9 ? null : [x / length, y / length, z / length];
}
