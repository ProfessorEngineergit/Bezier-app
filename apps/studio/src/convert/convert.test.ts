/**
 * The converter against the real kernel: a mesh cube to STEP (sewn into a solid) and to the other
 * mesh formats, a STEP box to meshes, and what it refuses.
 */

import { readFileSync } from 'node:fs';
import type { GeometryKernel } from '@bezier/kernel';
import { createOcctKernel } from '@bezier/kernel/occt';
import { beforeAll, describe, expect, it } from 'vitest';
import { convertedName, formatOf, readSource, writeAs } from './convert.js';

let kernel: GeometryKernel;
beforeAll(async () => {
  // three's PLY exporter hands its result over on the next frame, which Node has no notion of.
  globalThis.requestAnimationFrame ??= (callback: FrameRequestCallback) =>
    setTimeout(() => callback(performance.now()), 0) as unknown as number;
  kernel = await createOcctKernel();
}, 60_000);

/** A 10 mm cube as ASCII STL, twelve triangles. */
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
  const faces = [
    [0, 2, 1],
    [0, 3, 2],
    [4, 5, 6],
    [4, 6, 7],
    [0, 1, 5],
    [0, 5, 4],
    [1, 2, 6],
    [1, 6, 5],
    [2, 3, 7],
    [2, 7, 6],
    [3, 0, 4],
    [3, 4, 7],
  ];
  const lines = ['solid cube'];
  for (const f of faces) {
    lines.push(' facet normal 0 0 0', '  outer loop');
    for (const i of f) lines.push(`   vertex ${(v[i] ?? []).join(' ')}`);
    lines.push('  endloop', ' endfacet');
  }
  lines.push('endsolid cube');
  return new TextEncoder().encode(lines.join('\n'));
}

describe('the converter', () => {
  it('knows the formats by their extensions', () => {
    expect(formatOf('Part.STP')).toBe('step');
    expect(formatOf('scan.glb')).toBe('gltf');
    expect(formatOf('notes.txt')).toBeNull();
    expect(convertedName('Halter v2.stl', 'step')).toBe('Halter v2.step');
  });

  it('sews a mesh cube into a solid and writes it as STEP', async () => {
    const source = await readSource('cube.stl', cubeStl(), kernel);
    expect(source.kind).toBe('mesh');
    const step = new TextDecoder().decode(await writeAs(source, 'step', kernel));
    expect(step).toContain('ISO-10303-21');
    expect(step).toContain('MANIFOLD_SOLID_BREP');
  });

  it('writes a mesh as STL, OBJ, PLY and 3MF', async () => {
    const source = await readSource('cube.stl', cubeStl(), kernel);
    const stl = await writeAs(source, 'stl', kernel);
    expect(stl.length).toBe(84 + 12 * 50);
    expect(new TextDecoder().decode(await writeAs(source, 'obj', kernel))).toMatch(/^v /m);
    expect(new TextDecoder().decode((await writeAs(source, 'ply', kernel)).slice(0, 3))).toBe(
      'ply',
    );
    const threeMf = await writeAs(source, '3mf', kernel);
    expect(threeMf[0]).toBe(0x50); // a zip
  });

  it('reads a STEP box and writes it as a mesh, finer when asked', async () => {
    const bytes = readFileSync(
      new URL('../../../../e2e/fixtures-files/box-30x20x12.step', import.meta.url),
    );
    const source = await readSource('box.step', new Uint8Array(bytes), kernel);
    expect(source.kind).toBe('exact');
    const stl = await writeAs(source, 'stl', kernel, 'normal');
    expect(stl.length).toBeGreaterThan(84);
    const back = await readSource('box.stl', stl, kernel);
    expect(back.kind === 'mesh' && back.mesh.triangles).toBe(12);
  });

  it('refuses what it cannot read, saying why', async () => {
    await expect(readSource('notes.txt', new Uint8Array(4), kernel)).rejects.toThrow(
      /does not read/,
    );
    await expect(
      readSource('empty.stl', new TextEncoder().encode('solid x\nendsolid x'), kernel),
    ).rejects.toThrow(/no surface/);
  });
});
