/**
 * The server's time, read in one place so tests can move it forward (test mode only, see
 * ops.ts). Timers that wait, like the long poll, keep using real time.
 */

let offset = 0;

export const clock = {
  now: (): number => Date.now() + offset,
  iso: (): string => new Date(Date.now() + offset).toISOString(),
  advance(ms: number): void {
    offset += ms;
  },
  reset(): void {
    offset = 0;
  },
};
