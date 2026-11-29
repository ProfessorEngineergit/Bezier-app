/**
 * Mesh files in and out for the converter, through three.js's own loaders and exporters (MIT,
 * `docs/legal/third-party-licenses.md`): STL, OBJ, PLY, 3MF and glTF in; STL, OBJ, PLY and GLB
 * out. Loaded lazily, so the app pays for them only when a file is converted.
 */

import {
  BufferAttribute,
  BufferGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  type Object3D,
} from 'three';

export type MeshInFormat = 'stl' | 'obj' | 'ply' | '3mf' | 'gltf';
export type MeshOutFormat = 'stl' | 'obj' | 'ply' | 'glb';

/** A mesh read from a file, held as three.js objects until it is written out. */
export interface MeshScene {
  readonly root: Object3D;
  readonly triangles: number;
}

/** One part's triangles in world space, for 3MF and for sewing into a solid. */
export interface FlatMesh {
  name: string;
  positions: Float32Array;
  indices: Uint32Array;
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const buffer = (bytes: Uint8Array) =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

function countTriangles(root: Object3D): number {
  let count = 0;
  root.traverse((node: Object3D) => {
    if (!(node as Mesh).isMesh) return;
    const geometry = (node as Mesh).geometry;
    count += (geometry.index?.count ?? geometry.getAttribute('position')?.count ?? 0) / 3;
  });
  return Math.round(count);
}

function single(geometry: BufferGeometry): Group {
  const group = new Group();
  const colours = geometry.getAttribute('color') !== undefined;
  group.add(new Mesh(geometry, new MeshStandardMaterial({ vertexColors: colours })));
  return group;
}

export async function readMeshFile(format: MeshInFormat, bytes: Uint8Array): Promise<MeshScene> {
  let root: Object3D;
  switch (format) {
    case 'stl': {
      const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js');
      root = single(new STLLoader().parse(buffer(bytes)));
      break;
    }
    case 'obj': {
      const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js');
      root = new OBJLoader().parse(text(bytes));
      break;
    }
    case 'ply': {
      const { PLYLoader } = await import('three/examples/jsm/loaders/PLYLoader.js');
      root = single(new PLYLoader().parse(buffer(bytes)));
      break;
    }
    case '3mf': {
      const { ThreeMFLoader } = await import('three/examples/jsm/loaders/3MFLoader.js');
      root = new ThreeMFLoader().parse(buffer(bytes));
      break;
    }
    case 'gltf': {
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      root = (await new GLTFLoader().parseAsync(buffer(bytes), '')).scene;
      break;
    }
  }
  return { root, triangles: countTriangles(root) };
}

/** A mesh from triangles (an exact shape after tessellation), as one named part. */
export function meshScene(
  name: string,
  positions: Float32Array,
  indices: Uint32Array,
  normals?: Float32Array,
): MeshScene {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  if (normals !== undefined) geometry.setAttribute('normal', new BufferAttribute(normals, 3));
  else geometry.computeVertexNormals();
  geometry.setIndex(new BufferAttribute(indices, 1));
  const part = new Mesh(geometry, new MeshStandardMaterial({ color: 0xb8bcc4 }));
  part.name = name;
  const root = new Group();
  root.add(part);
  return { root, triangles: indices.length / 3 };
}

/** Every part's triangles in world space. */
export function flattenMesh(scene: MeshScene): FlatMesh[] {
  scene.root.updateMatrixWorld(true);
  const out: FlatMesh[] = [];
  scene.root.traverse((node: Object3D) => {
    if (!(node as Mesh).isMesh) return;
    const mesh = node as Mesh;
    const geometry = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
    const position = geometry.getAttribute('position');
    if (position === undefined) return;
    const positions = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i++) {
      positions[i * 3] = position.getX(i);
      positions[i * 3 + 1] = position.getY(i);
      positions[i * 3 + 2] = position.getZ(i);
    }
    const indices =
      geometry.index === null
        ? Uint32Array.from({ length: position.count }, (_, i) => i)
        : Uint32Array.from(geometry.index.array);
    out.push({ name: mesh.name || `Part ${out.length + 1}`, positions, indices });
  });
  return out;
}

export async function writeMeshFile(scene: MeshScene, format: MeshOutFormat): Promise<Uint8Array> {
  switch (format) {
    case 'stl': {
      const { STLExporter } = await import('three/examples/jsm/exporters/STLExporter.js');
      const view = new STLExporter().parse(scene.root, { binary: true }) as DataView;
      return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    }
    case 'obj': {
      const { OBJExporter } = await import('three/examples/jsm/exporters/OBJExporter.js');
      return new TextEncoder().encode(new OBJExporter().parse(scene.root));
    }
    case 'ply': {
      const { PLYExporter } = await import('three/examples/jsm/exporters/PLYExporter.js');
      const out = await new Promise<ArrayBuffer>((resolve) =>
        new PLYExporter().parse(scene.root, (result) => resolve(result as ArrayBuffer), {
          binary: true,
        }),
      );
      return new Uint8Array(out);
    }
    case 'glb': {
      const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
      const out = (await new GLTFExporter().parseAsync(scene.root, {
        binary: true,
      })) as ArrayBuffer;
      return new Uint8Array(out);
    }
  }
}
