import { faceRef, formatRef } from '@bezier/core';
import { describe, expect, it } from 'vitest';
import { wholeBodiesIn } from './use-bodies.js';

const faces = ['end', 'start', 'side-1', 'sliver'].map((tag) => faceRef('extrude-1', tag));
const body = { key: 'extrude-1', label: 'Body 1', faces, hidden: false };
const other = {
  key: 'extrude-2',
  label: 'Body 2',
  faces: [faceRef('extrude-2', 'end')],
  hidden: false,
};
const keys = (taken: readonly { key: string }[]) => taken.map((b) => b.key);

describe('a marquee over a body takes it whole', () => {
  it('when it took every face of the body', () => {
    expect(keys(wholeBodiesIn([body, other], 'any', faces))).toEqual(['extrude-1']);
    expect(wholeBodiesIn([body], 'any', faces.slice(0, 2))).toEqual([]);
  });

  it('when the faces it did not take wholly have their middle inside it', () => {
    expect(keys(wholeBodiesIn([body], 'any', faces.slice(0, 1), faces.slice(1)))).toEqual([
      'extrude-1',
    ]);
  });

  it('even when a face is too small to be drawn, and so never lies inside the marquee', () => {
    const drawn = faces.slice(0, 3);
    const shown = new Set(drawn.map(formatRef));
    expect(keys(wholeBodiesIn([body], 'any', drawn, [], shown))).toEqual(['extrude-1']);
    expect(wholeBodiesIn([body], 'any', drawn.slice(0, 2), [], shown)).toEqual([]);
  });

  it('never a hidden body', () => {
    expect(wholeBodiesIn([{ ...body, hidden: true }], 'any', faces)).toEqual([]);
  });
});
