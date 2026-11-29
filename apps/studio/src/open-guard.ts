/**
 * A project that took the app down while it opened must still open. Before a project's first
 * rebuild this notes that it is opening; once the model is shown the note is cleared. A note found
 * at the next open means the last one never finished: the project then opens rolled back before its
 * last step (`Session.rollBackTo`, nothing deleted), one step further each time it happens again,
 * and Nib says which step was left out.
 */

const KEY = 'bezier.opening';

interface Opening {
  id: string;
  /** How many steps from the end were left out on that open. */
  back: number;
}

function read(): Opening | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as Partial<Opening>;
    return typeof parsed.id === 'string' && typeof parsed.back === 'number'
      ? { id: parsed.id, back: parsed.back }
      : null;
  } catch {
    return null;
  }
}

/**
 * How many steps from the end to leave out when opening `id`: 0 normally, more when an earlier
 * open of it did not finish. Notes this open, with that number.
 */
export function beginOpening(id: string): number {
  const last = read();
  const back = last !== null && last.id === id ? last.back + 1 : 0;
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ id, back }));
  } catch {
    // Without storage there is no guard; the open goes ahead as before.
  }
  return back;
}

/** The model is shown: this open finished. */
export function finishOpening(id: string): void {
  if (read()?.id !== id) return;
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // Nothing to clear.
  }
}
