/**
 * A mesh into a solid, against the real kernel: the triangles are sewn where they close, and the
 * ones in one plane become one face, so a part from a mesh has its flat sides back.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import type { KernelResult } from './index.js';
import type { GeometryKernel } from './kernel.js';
import { createOcctKernel } from './occt-kernel.js';

const LOAD_TIMEOUT_MS = 120_000;

function expectOk<T>(result: KernelResult<T>): T {
  if (!result.ok) throw new Error(`kernel refused: [${result.error.code}] ${result.error.message}`);
  return result.value;
}

/** A 10 mm cube as ASCII STL: two triangles per side, twelve in all. */
function cubeStl(): Uint8Array {
  const v = [
    [0, 0, 0],
    [10, 0, 0],
    [10, 10, 0],
    [0, 10, 0],
    [0, 0, 10],
    [10, 0, 10],
    [10, 10, 10],
    [0, 10, 10],
  ];
  const quads = [
    [0, 3, 2, 1],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [1, 2, 6, 5],
    [2, 3, 7, 6],
    [3, 0, 4, 7],
  ];
  const facet = (a: number, b: number, c: number) =>
    `facet normal 0 0 0\nouter loop\n${[a, b, c].map((i) => `vertex ${v[i]?.join(' ')}`).join('\n')}\nendloop\nendfacet\n`;
  const body = quads
    .map(([a = 0, b = 0, c = 0, d = 0]) => facet(a, b, c) + facet(a, c, d))
    .join('');
  return new TextEncoder().encode(`solid cube\n${body}endsolid cube\n`);
}

describe('a mesh as a solid', () => {
  let kernel: GeometryKernel;
  beforeAll(async () => {
    kernel = await createOcctKernel();
  }, LOAD_TIMEOUT_MS);

  it('has one face per flat side, not one per triangle', async () => {
    const shape = expectOk(await kernel.importMesh(cubeStl()));
    const faces = expectOk(await kernel.describeFaces(shape));
    expect(faces).toHaveLength(6);
    const mass = expectOk(await kernel.massProperties(shape));
    expect(mass.volume).toBeCloseTo(1000, 3);
  });
});
