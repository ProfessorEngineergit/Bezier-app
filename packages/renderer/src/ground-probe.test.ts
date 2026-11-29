import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { groundHit } from './ground-probe.js';

const up = new Vector3(0, 0, 1);
const origin = new Vector3(0, 0, 0);

describe('where the zoom meets the grid', () => {
  it('finds the point on the grid under the cursor', () => {
    const out = new Vector3();
    const eye = new Vector3(0, -10, 10);
    const toward = new Vector3(0, 1, -1).normalize();
    expect(groundHit(eye, toward, origin, up, 1000, out)).toBe(true);
    expect(out.x).toBeCloseTo(0);
    expect(out.y).toBeCloseTo(0);
    expect(out.z).toBeCloseTo(0);
  });

  it('is nothing when looking away from the grid or along it', () => {
    const out = new Vector3();
    const eye = new Vector3(0, 0, 10);
    expect(groundHit(eye, new Vector3(0, 0, 1), origin, up, 1000, out)).toBe(false);
    expect(groundHit(eye, new Vector3(1, 0, 0), origin, up, 1000, out)).toBe(false);
  });

  it('is nothing beyond the reach, where a grazing ray would pivot at the horizon', () => {
    const out = new Vector3();
    const eye = new Vector3(0, 0, 1);
    const grazing = new Vector3(1, 0, -0.0001).normalize();
    expect(groundHit(eye, grazing, origin, up, 500, out)).toBe(false);
  });

  it('works from under the grid too, as from below in a section', () => {
    const out = new Vector3();
    const eye = new Vector3(0, 0, -5);
    expect(groundHit(eye, new Vector3(0, 0, 1), origin, up, 100, out)).toBe(true);
    expect(out.z).toBeCloseTo(0);
  });
});
