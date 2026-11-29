/**
 * The right rail's own panels: the converter, wall thickness and the exploded view. Each opens
 * and closes from its button.
 */

import { type MutableRefObject, useCallback, useState } from 'react';
import type { TasksHandle } from './use-tasks.js';

/** `tasks`: the strip and Nib, where the converter shows its work. */
export function useAnalysisPanels(tasks: MutableRefObject<TasksHandle | null>) {
  const [converting, setConverting] = useState(false);
  const [walls, setWalls] = useState(false);
  const [exploded, setExploded] = useState(false);
  /** Runs the rail's command `id`; returns whether it was one of these. */
  const activate = useCallback((id: string): boolean => {
    if (id === 'convert') setConverting((on) => !on);
    else if (id === 'wall-thickness') setWalls((on) => !on);
    else if (id === 'exploded') setExploded((on) => !on);
    else return false;
    return true;
  }, []);
  return {
    activate,
    active: [
      converting ? 'convert' : '',
      walls ? 'wall-thickness' : '',
      exploded ? 'exploded' : '',
    ],
    panels: {
      converting,
      tasks,
      walls,
      exploded,
      onCloseConvert: () => setConverting(false),
      onCloseWalls: () => setWalls(false),
      onCloseExploded: () => setExploded(false),
    },
  };
}
