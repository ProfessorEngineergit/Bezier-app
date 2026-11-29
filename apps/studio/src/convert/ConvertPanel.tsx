/**
 * The converter, from the right rail: drop 3D files in, choose what they should become, save
 * them. Nothing goes into the project unless asked: "Add as a body" turns a mesh into a solid
 * through STEP and imports that, so a scan or a downloaded STL becomes a part to cut and join.
 */

import type { GeometryKernel } from '@bezier/kernel';
import { SegmentedChoice } from '@bezier/ui';
import { type DragEvent, useRef, useState } from 'react';
import { save } from '../download.js';
import { InspectionPanel } from '../InspectionPanel.js';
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
  id: number;
  name: string;
  state: 'reading' | 'ready' | 'working' | 'saved' | 'added' | 'failed';
  source?: Source;
  message?: string | undefined;
};

const MIME: Readonly<Record<TargetFormat, string>> = {
  step: 'model/step',
  '3mf': 'model/3mf',
  stl: 'model/stl',
  obj: 'model/obj',
  glb: 'model/gltf-binary',
  ply: 'application/ply',
};

export function ConvertPanel({
  kernel,
  onClose,
}: {
  kernel: () => GeometryKernel | null;
  onClose: () => void;
}) {
  const [rows, setRows] = useState<readonly Row[]>([]);
  const [target, setTarget] = useState<TargetFormat>('step');
  const [fineness, setFineness] = useState<Fineness>('normal');
  const [over, setOver] = useState(false);
  const counter = useRef(0);
  const input = useRef<HTMLInputElement | null>(null);

  const update = (id: number, patch: Partial<Row>) =>
    setRows((all) => all.map((row) => (row.id === id ? { ...row, ...patch } : row)));

  const add = (files: readonly File[]) => {
    const k = kernel();
    for (const file of files) {
      const id = ++counter.current;
      setRows((all) => [...all, { id, name: file.name, state: 'reading' }]);
      if (k === null) {
        update(id, { state: 'failed', message: 'The modelling engine is still starting.' });
        continue;
      }
      void file
        .arrayBuffer()
        .then((buffer) => readSource(file.name, new Uint8Array(buffer), k))
        .then((source) => update(id, { state: 'ready', source }))
        .catch((error: unknown) =>
          update(id, {
            state: 'failed',
            message: error instanceof Error ? error.message : String(error),
          }),
        );
    }
  };

  const convert = async (row: Row) => {
    const k = kernel();
    if (row.source === undefined || k === null) return;
    update(row.id, { state: 'working', message: undefined });
    try {
      const bytes = await writeAs(row.source, target, k, fineness);
      const where = await save(bytes.slice(), convertedName(row.name, target), MIME[target]);
      update(row.id, where === null ? { state: 'ready' } : { state: 'saved' });
    } catch (error) {
      update(row.id, {
        state: 'failed',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  /** A mesh into the project as a solid: through STEP, then imported like any STEP file. */
  const addAsBody = async (row: Row) => {
    const k = kernel();
    if (row.source === undefined || k === null) return;
    update(row.id, { state: 'working', message: undefined });
    try {
      const step = await writeAs(row.source, 'step', k);
      const file = new File([step.slice()], convertedName(row.name, 'step'), {
        type: 'model/step',
      });
      window.dispatchEvent(new CustomEvent(IMPORT_FILE_EVENT, { detail: file }));
      update(row.id, { state: 'added' });
    } catch (error) {
      update(row.id, {
        state: 'failed',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const drop = (event: DragEvent<HTMLElement>) => {
    // Kept here: the window's own drop would import the file into the project.
    event.preventDefault();
    event.stopPropagation();
    setOver(false);
    add(Array.from(event.dataTransfer.files));
  };

  const ready = rows.filter((row) => row.state === 'ready' || row.state === 'saved');
  const someExact = rows.some((row) => row.source?.kind === 'exact');
  const chosen = TARGETS.find((t) => t.id === target);

  return (
    <InspectionPanel label="Convert" onClose={onClose} title="Convert">
      <div className="convert">
        <button
          className="convert__drop"
          data-over={over ? '' : undefined}
          data-testid="convert-drop"
          onClick={() => input.current?.click()}
          onDragLeave={() => setOver(false)}
          onDragOver={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setOver(true);
          }}
          onDrop={drop}
          type="button"
        >
          <b>Drop 3D files here</b>
          <span>or click to choose · STEP, IGES, STL, OBJ, PLY, 3MF, glTF</span>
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
          <legend>Turn them into</legend>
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
            A mesh becomes a solid of its triangles where they close: fine for another CAD program
            to open, not as smooth as a part drawn there.
          </p>
        )}

        {rows.length > 0 && (
          <ul className="convert__list">
            {rows.map((row) => (
              <li data-state={row.state} key={row.id}>
                <span className="convert__name">
                  <b>{row.name}</b>
                  <small>
                    {row.state === 'reading'
                      ? 'Reading…'
                      : row.state === 'working'
                        ? 'Converting…'
                        : row.state === 'failed'
                          ? row.message
                          : row.state === 'saved'
                            ? `Saved as ${convertedName(row.name, target)}`
                            : row.state === 'added'
                              ? 'Added to the project as a body'
                              : row.source?.kind === 'mesh'
                                ? `${FORMAT_NAMES[row.source.format]} mesh, ${row.source.mesh.triangles.toLocaleString()} ${row.source.mesh.triangles === 1 ? 'triangle' : 'triangles'}`
                                : `${FORMAT_NAMES[row.source?.format ?? 'step']}, exact shape`}
                  </small>
                </span>
                {(row.state === 'ready' || row.state === 'saved') && (
                  <span className="convert__actions">
                    {row.source?.kind === 'mesh' && (
                      <button onClick={() => void addAsBody(row)} type="button">
                        Add as a body
                      </button>
                    )}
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

        {ready.length > 1 && (
          <div className="inspection-actions">
            <button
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
