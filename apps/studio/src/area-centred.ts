/**
 * The drawn faces whose middle lies inside a marquee, in canvas pixels. A body counts as taken by a
 * drag over it when every face of it is centred inside (`use-bodies.ts`), so a drag over a part
 * takes the part even where a corner reaches past the rectangle or out of the window.
 */

import type { StableRef } from '@bezier/core';

type Point = { x: number; y: number; z: number };

export function facesCentredIn(
  faces: readonly (StableRef | null)[],
  rect: { x0: number; y0: number; x1: number; y1: number },
  centroid: (ref: StableRef) => Point | null,
  project: (x: number, y: number, z: number) => { x: number; y: number } | null,
): StableRef[] {
  const [left, right] = [Math.min(rect.x0, rect.x1), Math.max(rect.x0, rect.x1)];
  const [top, bottom] = [Math.min(rect.y0, rect.y1), Math.max(rect.y0, rect.y1)];
  return faces.filter((ref): ref is StableRef => {
    if (ref === null || ref.kind !== 'face') return false;
    const middle = centroid(ref);
    const at = middle === null ? null : project(middle.x, middle.y, middle.z);
    return at !== null && at.x >= left && at.x <= right && at.y >= top && at.y <= bottom;
  });
}
