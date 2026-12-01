import { formatRef, type StableRef } from '@bezier/core';
import type { SurfacePoint } from '@bezier/renderer';
import { describe, expect, it } from 'vitest';
import { faceOf, placeAnchor } from './comment-anchor.js';

type Vec = { x: number; y: number; z: number };

/** A model of named faces, each with a middle and a normal, and what lies nearest a point. */
function model(
  faces: Record<string, { middle: Vec; normal: Vec }>,
  near: SurfacePoint | null = null,
) {
  return {
    centroid: (ref: StableRef) => faces[formatRef(ref)]?.middle ?? null,
    normal: (ref: StableRef) => faces[formatRef(ref)]?.normal ?? null,
    surfaceNear: () => near,
  };
}

const up = { x: 0, y: 0, z: 1 };
const lid = {
  ref: 'F:extrude-1:end',
  point: [5, 2, 10] as const,
  origin: [0, 0, 10] as const,
  normal: [0, 0, 1] as const,
};

describe('where a comment pin goes', () => {
  it('stays put while its face has not changed', () => {
    const placed = placeAnchor(
      lid,
      model({ 'F:extrude-1:end': { middle: { x: 0, y: 0, z: 10 }, normal: up } }),
    );
    expect(placed).toEqual({ state: 'on', point: [5, 2, 10] });
  });

  it('goes with its face when the body is moved or the extrusion made longer', () => {
    const placed = placeAnchor(
      lid,
      model({ 'F:extrude-1:end': { middle: { x: 30, y: 0, z: 25 }, normal: up } }),
    );
    expect(placed).toEqual({ state: 'on', point: [35, 2, 25] });
  });

  it('turns with its face', () => {
    // The lid now faces +x: the offset (5, 2, 0) turns about y into (0, 2, -5).
    const placed = placeAnchor(
      lid,
      model({ 'F:extrude-1:end': { middle: { x: 10, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } } }),
    );
    expect(placed?.state).toBe('on');
    const point = placed?.state === 'on' ? placed.point : [];
    expect(point[0]).toBeCloseTo(10);
    expect(point[1]).toBeCloseTo(2);
    expect(point[2]).toBeCloseTo(-5);
  });

  it('moves to the nearest surface left when its face was deleted, and says so', () => {
    const near = { point: { x: 5, y: 2, z: 8 }, ref: null, distance: 2 };
    expect(placeAnchor(lid, model({}, near))).toEqual({ state: 'moved', point: [5, 2, 8] });
  });

  it('keeps the comment without a pin when nothing of the model is left', () => {
    expect(placeAnchor(lid, model({}))).toEqual({ state: 'gone' });
  });

  it('leaves a comment from before, or one on no face, where it was written', () => {
    const faces = model({ 'F:extrude-1:end': { middle: { x: 30, y: 0, z: 25 }, normal: up } });
    expect(placeAnchor({ ref: lid.ref, point: lid.point }, faces)).toEqual({
      state: 'on',
      point: [5, 2, 10],
    });
    expect(placeAnchor({ point: [1, 2, 3] }, faces)).toEqual({ state: 'on', point: [1, 2, 3] });
    expect(placeAnchor({ ref: lid.ref }, faces)).toBeNull();
    expect(placeAnchor(undefined, faces)).toBeNull();
  });

  it('reads an edge or a corner as its first face, and a broken reference as none', () => {
    expect(formatRef(faceOf('E(F:extrude-1:end|F:extrude-1:side-2)') as StableRef)).toBe(
      'F:extrude-1:end',
    );
    expect(faceOf('nonsense')).toBeNull();
  });
});
