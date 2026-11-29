/**
 * The converter: a 3D file in one format out as another, without opening a project. Exact shapes
 * (STEP, IGES) are read and written by the kernel (Open CASCADE); meshes (STL, OBJ, PLY, 3MF,
 * glTF) through three.js (`@bezier/renderer` mesh-files.ts). A mesh goes out as STEP by sewing its
 * triangles into a solid where they close; an exact shape goes out as a mesh by tessellating it.
 */

import type { GeometryKernel, ShapeId } from '@bezier/kernel';
import {
  flattenMesh,
  type MeshScene,
  meshScene,
  readMeshFile,
  writeMeshFile,
} from '@bezier/renderer';
import { threeMf } from '../formats/three-mf.js';

export type SourceFormat = 'step' | 'iges' | 'stl' | 'obj' | 'ply' | '3mf' | 'gltf';
export type TargetFormat = 'step' | '3mf' | 'stl' | 'obj' | 'glb' | 'ply';

/** What each target is for, in the words the panel shows. */
export const TARGETS: readonly { id: TargetFormat; label: string; note: string; ext: string }[] = [
  { id: 'step', label: 'STEP', note: 'Other CAD programs', ext: 'step' },
  { id: '3mf', label: '3MF', note: 'Slicers, with part names', ext: '3mf' },
  { id: 'stl', label: 'STL', note: 'Slicers and anything else', ext: 'stl' },
  { id: 'obj', label: 'OBJ', note: '3D programs like Blender', ext: 'obj' },
  { id: 'glb', label: 'GLB', note: 'The web and AR, with colours', ext: 'glb' },
  { id: 'ply', label: 'PLY', note: 'Scans and point tools', ext: 'ply' },
];

/** How fine an exact shape is cut into triangles: deviation from the surface in millimetres. */
export const FINENESS = { coarse: 0.2, normal: 0.05, fine: 0.01 } as const;
export type Fineness = keyof typeof FINENESS;

/** A mesh above this is refused with a reason rather than freezing the window. */
export const MAX_TRIANGLES = 3_000_000;

export const ACCEPTED = '.step,.stp,.iges,.igs,.stl,.obj,.ply,.3mf,.glb,.gltf';

export function formatOf(name: string): SourceFormat | null {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'step' || ext === 'stp') return 'step';
  if (ext === 'iges' || ext === 'igs') return 'iges';
  if (ext === 'stl' || ext === 'obj' || ext === 'ply' || ext === '3mf') return ext;
  if (ext === 'gltf' || ext === 'glb') return 'gltf';
  return null;
}

/** The word for what a source is, for the list. */
export const FORMAT_NAMES: Readonly<Record<SourceFormat, string>> = {
  step: 'STEP',
  iges: 'IGES',
  stl: 'STL',
  obj: 'OBJ',
  ply: 'PLY',
  '3mf': '3MF',
  gltf: 'glTF',
};

/** A file read in: an exact shape in the kernel, or a mesh. */
export type Source =
  | { kind: 'exact'; name: string; format: SourceFormat; shape: ShapeId }
  | { kind: 'mesh'; name: string; format: SourceFormat; mesh: MeshScene };

export async function readSource(
  name: string,
  bytes: Uint8Array,
  kernel: GeometryKernel,
): Promise<Source> {
  const format = formatOf(name);
  if (format === null) throw new Error(`Bezier does not read ${name.split('.').pop()} files.`);
  if (format === 'step' || format === 'iges') {
    const text = new TextDecoder().decode(bytes);
    const read = format === 'step' ? await kernel.importStep(text) : await kernel.importIges(text);
    if (!read.ok) throw new Error(read.error.message);
    return { kind: 'exact', name, format, shape: read.value };
  }
  // The loaders throw their own words on a broken or empty file; one plain sentence instead.
  const mesh = await readMeshFile(format, bytes).catch(() => null);
  if (mesh === null || mesh.triangles === 0) {
    throw new Error(
      `There is no surface in this file that Bezier can read as ${FORMAT_NAMES[format]}.`,
    );
  }
  if (mesh.triangles > MAX_TRIANGLES) {
    throw new Error(
      `${mesh.triangles.toLocaleString()} triangles is more than the converter takes (${MAX_TRIANGLES.toLocaleString()}).`,
    );
  }
  return { kind: 'mesh', name, format, mesh };
}

async function asMesh(source: Source, kernel: GeometryKernel, fineness: Fineness) {
  if (source.kind === 'mesh') return source.mesh;
  const mesh = await kernel.tessellate(source.shape, {
    linearDeflection: FINENESS[fineness],
    angularDeflection: 0.3,
  });
  if (!mesh.ok) throw new Error(mesh.error.message);
  const { positions, indices, normals } = mesh.value;
  return meshScene(source.name.replace(/\.[^.]+$/, ''), positions, indices, normals);
}

/** The converted file's bytes. */
export async function writeAs(
  source: Source,
  target: TargetFormat,
  kernel: GeometryKernel,
  fineness: Fineness = 'normal',
): Promise<Uint8Array> {
  if (target === 'step') {
    let shape: ShapeId;
    if (source.kind === 'exact') shape = source.shape;
    else {
      const sewn = await kernel.importMesh(await writeMeshFile(source.mesh, 'stl'));
      if (!sewn.ok) throw new Error(sewn.error.message);
      shape = sewn.value;
    }
    const step = await kernel.exportStep(shape);
    if (!step.ok) throw new Error(step.error.message);
    return new TextEncoder().encode(step.value);
  }
  const mesh = await asMesh(source, kernel, fineness);
  if (target === '3mf') return threeMf(flattenMesh(mesh));
  return writeMeshFile(mesh, target);
}

/** The converted file's name: the same name, the new extension. */
export function convertedName(name: string, target: TargetFormat): string {
  const ext = TARGETS.find((t) => t.id === target)?.ext ?? target;
  return `${name.replace(/\.[^.]+$/, '')}.${ext}`;
}

/** Whether going from this source to this target keeps the shape exact, for a note. */
export function staysExact(source: Source, target: TargetFormat): boolean {
  return source.kind === 'exact' && target === 'step';
}
