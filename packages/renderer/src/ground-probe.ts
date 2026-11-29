/**
 * Where a ray from the eye meets the ground grid's plane: the point the zoom pivots on when the
 * cursor is over the grid and not over the model. Without it the zoom kept aiming at the last
 * pivot, slid under the grid and slowed to a crawl there.
 */

import type { Vector3 } from 'three';

/**
 * The point where the ray from `eye` along `direction` meets the plane through `origin` with
 * `normal`, written into `out`; false when the ray runs along the plane or away from it, or meets
 * it farther than `reach` (a ray nearly along the plane would pivot at the horizon).
 */
export function groundHit(
  eye: Vector3,
  direction: Vector3,
  origin: Vector3,
  normal: Vector3,
  reach: number,
  out: Vector3,
): boolean {
  const facing = direction.dot(normal);
  if (Math.abs(facing) < 1e-6) return false;
  const along =
    ((origin.x - eye.x) * normal.x +
      (origin.y - eye.y) * normal.y +
      (origin.z - eye.z) * normal.z) /
    facing;
  if (!(along > 0) || along > reach) return false;
  out.copy(direction).multiplyScalar(along).add(eye);
  return true;
}
