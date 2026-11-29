/**
 * The converter, from the right rail. Pick a body and open it, and that body is the first row:
 * save it as another format, or add it to the project as a new body. Files dropped on the panel
 * become rows too; a mesh can come into the project as a solid (through STEP). Each conversion
 * shows in the task strip and with Nib, like an export.
 */

import type { StableRef } from '@bezier/core';
import type { GeometryKernel } from '@bezier/kernel';
import { writeMeshFile } from '@bezier/renderer';
import { SegmentedChoice } from '@bezier/ui';
import { type DragEvent, type MutableRefObject, useEffect, useRef, useState } from 'react';
import { save } from '../download.js';
import { InspectionPanel } from '../InspectionPanel.js';
import type { TasksHandle } from '../use-tasks.js';
import { IMPORT_FILE_EVENT } from '../use-transfer.js';
import {
  ACCEPTED,
  convertedName,
  type Fineness,
  FORMAT_NAMES,
  readSource,
  type Source,
  TARGETS,
  type TargetFormat,
  writeAs,
} from './convert.js';

type Row = {
  id: string;
  name: string;
  /** A body of this project, or a file dropped on the panel. */
  from: 'project' | 'file';
  state: 'reading' | 'ready' | 'working' | 'saved' | 'added' | 'failed';
  source?: Source;
  message?: string | undefined;
};

/** A body picked in the project, with what makes its STEP. */
export interface PickedBody {
  key: string;
  label: string;
  faces: readonly StableRef[];
}

const MIME: Readonly<Record<TargetFormat, string>> = {
  step: 'model/step',
  '3mf': 'model/3mf',
  stl: 'model/stl',
  obj: 'model/obj',
  glb: 'model/gltf-binary',
  ply: 'application/ply',
};

const failure = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function ConvertPanel({
  kernel,
  tasks,
  picked,
  stepOf,
  onClose,
}: {
  kernel: () => GeometryKernel | null;
  tasks: MutableRefObject<TasksHandle | null>;
  /** The bodies picked in the project; each becomes a row. */
  picked: readonly PickedBody[];
  /** The STEP of those faces' bodies, from the project. */
  stepOf: (faces: readonly StableRef[]) => Promise<Uint8Array | null>;
  onClose: () => void;
}) {
  const [rows, setRows] = useState<readonly Row[]>([]);
  const [target, setTarget] = useState<TargetFormat>('step');
  const [fineness, setFineness] = useState<Fineness>('normal');
  const [over, setOver] = useState(false);
  const counter = useRef(0);
  const input = useRef<HTMLInputElement | null>(null);

  const update = (id: string, patch: Partial<Row>) =>
    setRows((all) => all.map((row) => (row.id === id ? { ...row, ...patch } : row)));

  const read = (id: string, name: string, bytes: () => Promise<Uint8Array | null>) => {
    const k = kernel();
    if (k === null) {
      update(id, { state: 'failed', message: 'The modelling engine is still starting.' });
      return;
    }
    void bytes()
      .then((data) => {
        if (data === null) throw new Error('This body has nothing to convert.');
        return readSource(name, data, k);
      })
      .then((source) => update(id, { state: 'ready', source }))
      .catch((error: unknown) => update(id, { state: 'failed', message: failure(error) }));
  };

  // A body picked in the project is a row of its own, once.
  const known = useRef(new Set<string>());
  // `read` and `stepOf` are new each render; the rows depend only on what is picked.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    for (const body of picked) {
      const id = `body:${body.key}`;
      if (known.current.has(id)) continue;
      known.current.add(id);
      const name = `${body.label}.step`;
      setRows((all) => [{ id, name, from: 'project', state: 'reading' }, ...all]);
      read(id, name, () => stepOf(body.faces));
    }
  }, [picked]);

  const add = (files: readonly File[]) => {
    for (const file of files) {
      const id = `file:${++counter.current}`;
      setRows((all) => [...all, { id, name: file.name, from: 'file', state: 'reading' }]);
      read(id, file.name, async () => new Uint8Array(await file.arrayBuffer()));
    }
  };

  /** Runs `work` with a bar in the strip and Nib, and the row marked as working. */
  const shown = async (row: Row, label: string, work: () => Promise<Partial<Row>>) => {
    const task = tasks.current?.begin(label);
    update(row.id, { state: 'working', message: undefined });
    try {
      const after = await work();
      update(row.id, after);
      // A save says so here; an addition is reported by the import it starts.
      task?.done(
        after.state === 'saved' ? { title: label.replace(/^Converting/, 'Converted') } : undefined,
      );
    } catch (error) {
      update(row.id, { state: 'failed', message: failure(error) });
      task?.done({ title: `${label} did not work`, detail: failure(error), tone: 'fail' });
    }
  };

  const convert = (row: Row) => {
    const k = kernel();
    const source = row.source;
    if (source === undefined || k === null) return;
    const name = convertedName(row.name, target);
    return shown(row, `Converting ${row.name} to ${FORMAT_NAMES_OUT[target]}`, async () => {
      const bytes = await writeAs(source, target, k, fineness);
      const where = await save(bytes.slice(), name, MIME[target]);
      return where === null ? { state: 'ready' } : { state: 'saved', message: `Saved as ${name}` };
    });
  };

  /**
   * Into the project, through the same import as a dropped file: an exact shape as STEP, a mesh as
   * STL, which becomes a body when it closes and is not too detailed, else a reference to model
   * against (`use-project.ts`). The notice says which.
   */
  const addAsBody = (row: Row) => {
    const k = kernel();
    const source = row.source;
    if (source === undefined || k === null) return;
    const mesh = source.kind === 'mesh';
    return shown(row, `Adding ${row.name} to the project`, async () => {
      const bytes = mesh
        ? await writeMeshFile(source.mesh, 'stl')
        : await writeAs(source, 'step', k);
      const name = convertedName(row.name, mesh ? 'stl' : 'step');
      const file = new File([bytes.slice()], name, { type: mesh ? 'model/stl' : 'model/step' });
      window.dispatchEvent(new CustomEvent(IMPORT_FILE_EVENT, { detail: file }));
      return { state: 'added', message: 'Importing into the project: the bar above shows it' };
    });
  };

  const drop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setOver(false);
    add(Array.from(event.dataTransfer.files));
  };

  const ready = rows.filter((row) => row.state === 'ready' || row.state === 'saved');
  const someExact = rows.some((row) => row.source?.kind === 'exact');
  const chosen = TARGETS.find((t) => t.id === target);

  return (
    <InspectionPanel label="Convert" onClose={onClose} title="Convert">
      <div className="convert">
        {rows.length > 0 && (
          <ul className="convert__list">
            {rows.map((row) => (
              <li data-from={row.from} data-state={row.state} key={row.id}>
                <span className="convert__name">
                  <b>{row.from === 'project' ? row.name.replace(/\.step$/, '') : row.name}</b>
                  <small>{status(row)}</small>
                </span>
                {row.state === 'working' && <span className="convert__bar" />}
                {(row.state === 'ready' || row.state === 'saved' || row.state === 'added') && (
                  <span className="convert__actions">
                    <button onClick={() => void addAsBody(row)} type="button">
                      {row.from === 'project' ? 'Add as a new body' : 'Add as a body'}
                    </button>
                    <button
                      data-testid="convert-one"
                      onClick={() => void convert(row)}
                      type="button"
                    >
                      Save as {chosen?.label}
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}

        <button
          className="convert__drop"
          data-over={over ? '' : undefined}
          data-own-drop=""
          data-testid="convert-drop"
          onClick={() => input.current?.click()}
          onDragLeave={() => setOver(false)}
          onDragOver={(event) => {
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
            setOver(true);
          }}
          onDrop={drop}
          type="button"
        >
          <svg aria-hidden="true" className="convert__dashes" preserveAspectRatio="none">
            <rect height="100%" rx="7" width="100%" />
          </svg>
          <b>{rows.length === 0 ? 'Drop 3D files here' : 'Drop more files'}</b>
          <span>
            or click to choose · STEP, IGES, STL, OBJ, PLY, 3MF, glTF
            {picked.length === 0 && rows.length === 0 ? ' · or pick a body first' : ''}
          </span>
        </button>
        <input
          accept={ACCEPTED}
          aria-label="Files to convert"
          hidden
          multiple
          onChange={(event) => {
            add(Array.from(event.target.files ?? []));
            event.target.value = '';
          }}
          ref={input}
          type="file"
        />

        <fieldset className="convert__targets">
          <legend>Save as</legend>
          {TARGETS.map((t) => (
            <label data-chosen={t.id === target ? '' : undefined} key={t.id}>
              <input
                checked={t.id === target}
                name="convert-target"
                onChange={() => setTarget(t.id)}
                type="radio"
              />
              <b>{t.label}</b>
              <small>{t.note}</small>
            </label>
          ))}
        </fieldset>

        {someExact && target !== 'step' && (
          <SegmentedChoice
            label="Detail"
            onChange={setFineness}
            options={[
              { value: 'coarse', label: 'Coarse' },
              { value: 'normal', label: 'Normal' },
              { value: 'fine', label: 'Fine' },
            ]}
            value={fineness}
          />
        )}
        {target === 'step' && rows.some((row) => row.source?.kind === 'mesh') && (
          <p className="measure-hint">
            A mesh becomes a solid of its triangles where they close, with its flat sides merged:
            fine for another CAD program, not as smooth as a part drawn there.
          </p>
        )}

        {ready.length > 1 && (
          <div className="inspection-actions">
            <button
              className="prefs-button prefs-button--primary convert__all"
              onClick={() => {
                for (const row of ready) void convert(row);
              }}
              type="button"
            >
              Save all {ready.length} as {chosen?.label}
            </button>
          </div>
        )}
      </div>
    </InspectionPanel>
  );
}

const FORMAT_NAMES_OUT: Readonly<Record<TargetFormat, string>> = {
  step: 'STEP',
  '3mf': '3MF',
  stl: 'STL',
  obj: 'OBJ',
  glb: 'GLB',
  ply: 'PLY',
};

/** The line under a row's name. */
function status(row: Row): string {
  if (row.state === 'reading') return 'Reading…';
  if (row.state === 'working') return 'Converting…';
  if (row.state === 'failed' || row.state === 'saved' || row.state === 'added')
    return row.message ?? '';
  const source = row.source;
  if (source === undefined) return '';
  if (row.from === 'project') return 'From this project, exact shape';
  if (source.kind === 'mesh') {
    const n = source.mesh.triangles;
    return `${FORMAT_NAMES[source.format]} mesh, ${n.toLocaleString()} ${n === 1 ? 'triangle' : 'triangles'}`;
  }
  return `${FORMAT_NAMES[source.format]}, exact shape`;
}
