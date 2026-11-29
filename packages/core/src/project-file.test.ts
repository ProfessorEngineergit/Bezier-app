/**
 * A project file read back is the same document, however often it goes through: a shared project
 * is decoded on the second device and written to its library, then read from there again.
 */

import { describe, expect, it } from 'vitest';
import { type CadDocument, createEmptyDocument } from './document.js';
import { listFeatures, type ParamSpec, readParams } from './features/index.js';
import { apply } from './journal/journal.js';
import type { Operation } from './journal/operations.js';
import { parseProjectFile } from './project-file.js';

function run(document: CadDocument, ...ops: Operation[]): CadDocument {
  return ops.reduce((current, op) => {
    const next = apply(current, op);
    if (!next.ok) throw new Error(next.reason);
    return next.document;
  }, document);
}

const withReferences = () =>
  run(
    createEmptyDocument('Bracket'),
    {
      op: 'addFeature',
      id: 'fillet-1',
      type: 'fillet',
      name: 'Fillet',
      index: 0,
      params: { edges: ['E(F:extrude-1:top|F:extrude-1:side-1)'], radius: 2 },
    },
    {
      op: 'addFeature',
      id: 'hole-1',
      type: 'hole',
      name: 'Hole',
      index: 1,
      params: { faces: ['F:extrude-1:top'], x: 4, y: 5, diameter: 5 },
    },
  );

describe('a project file with references to faces and edges', () => {
  it('keeps the references as they were written', () => {
    const once = parseProjectFile(JSON.stringify(withReferences()));
    expect(once.features[0]?.params.edges).toEqual(['E(F:extrude-1:top|F:extrude-1:side-1)']);
    expect(once.features[1]?.params.faces).toEqual(['F:extrude-1:top']);
  });

  it('opens a project an earlier version wrote with the references parsed', () => {
    const written = withReferences();
    const damaged = {
      ...written,
      features: written.features.map((feature) =>
        feature.id === 'hole-1'
          ? {
              ...feature,
              params: {
                ...feature.params,
                faces: [{ kind: 'face', feature: 'extrude-1', tag: 'top' }],
              },
            }
          : feature,
      ),
    };
    const read = parseProjectFile(JSON.stringify(damaged));
    expect(read.features[1]?.params.faces).toEqual(['F:extrude-1:top']);
  });

  it('reads back after being read and written again', () => {
    const once = parseProjectFile(JSON.stringify(withReferences()));
    const twice = parseProjectFile(JSON.stringify(once));
    expect(twice).toEqual(once);
  });
});

/** A value each kind of parameter can hold, as the app writes it. */
function sample(spec: ParamSpec): unknown {
  switch (spec.kind) {
    case 'length':
    case 'angle':
      return 'default' in spec && spec.default !== undefined ? spec.default : 3;
    case 'factor':
    case 'count':
    case 'boolean':
    case 'choice':
    case 'regions':
      return spec.default;
    case 'text':
      return 'default' in spec && spec.default !== undefined ? spec.default : 'Text';
    case 'featureRef':
      return 'sketch-1';
    case 'sketch':
      return { primitives: [], constraints: [] };
    case 'geometryRefs':
      return spec.of === 'face'
        ? ['F:extrude-1:top']
        : spec.of === 'edge'
          ? ['E(F:extrude-1:top|F:extrude-1:side-1)']
          : ['V(F:extrude-1:top|F:extrude-1:side-1|F:extrude-1:side-2)'];
  }
}

describe('an operation that carries a reference in its parsed form', () => {
  it('is kept as text in the document, so it saves and opens like any other', () => {
    const document = run(createEmptyDocument('Bracket'), {
      op: 'addFeature',
      id: 'hole-1',
      type: 'hole',
      name: 'Hole',
      index: 0,
      params: { faces: [{ kind: 'face', feature: 'extrude-1', tag: 'top' }], x: 0, y: 0 },
    });
    expect(document.features[0]?.params.faces).toEqual(['F:extrude-1:top']);
    const patched = run(document, {
      op: 'patchParams',
      id: 'hole-1',
      params: { faces: [{ kind: 'face', feature: 'extrude-1', tag: 'side-1' }] },
    });
    expect(patched.features[0]?.params.faces).toEqual(['F:extrude-1:side-1']);
  });
});

describe('every kind of feature in a project file', () => {
  const features = listFeatures();
  const document = run(
    createEmptyDocument('Everything'),
    ...features.map(
      (definition, index): Operation => ({
        op: 'addFeature',
        id: `${definition.type}-1`,
        type: definition.type,
        name: definition.type,
        index,
        params: Object.fromEntries(
          Object.entries(definition.params).map(([key, spec]) => [key, sample(spec)]),
        ),
      }),
    ),
  );

  it('is read back as it was written, and again after that', () => {
    const once = parseProjectFile(JSON.stringify(document));
    expect(once.features).toEqual(document.features);
    expect(parseProjectFile(JSON.stringify(once))).toEqual(once);
  });

  it('still has parameters the rebuild can read', () => {
    const once = parseProjectFile(JSON.stringify(parseProjectFile(JSON.stringify(document))));
    for (const feature of once.features) {
      const read = readParams(feature.type, feature.params);
      expect(read.ok, `${feature.type}: ${read.ok ? '' : read.message}`).toBe(true);
    }
  });
});
