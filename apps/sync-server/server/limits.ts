/**
 * What one person, one link or one address may do on this server, in one place: the server
 * enforces these and tells the app about them (`GET /v1/server`).
 */

import { clock } from './clock.ts';

/**
 * Live edits a second from one connection, and how many may come at once. Generous on purpose: a
 * device back from a long offline stretch sends everything it did in one go.
 */
export const EDIT_RATE = 50;
export const EDIT_BURST = 1000;
/** Comments a minute from one person or one link. */
export const COMMENTS_PER_MINUTE = 30;
/** New accounts one address may make in a day on an open server. */
export const REGISTRATIONS_PER_DAY = 10;
/** Requests a minute from one address with a read-only link, which needs no account. */
export const LINK_REQUESTS_PER_MINUTE = 600;

/** A fixed one-minute window per key. Crude, and enough to make guessing slow. */
export class RateLimiter {
  readonly #limit: number;
  #window = 0;
  readonly #counts = new Map<string, number>();

  constructor(limit: number) {
    this.#limit = limit;
  }

  allow(key: string): boolean {
    const window = Math.floor(clock.now() / 60_000);
    if (window !== this.#window) {
      this.#window = window;
      this.#counts.clear();
    }
    const count = (this.#counts.get(key) ?? 0) + 1;
    this.#counts.set(key, count);
    return count <= this.#limit;
  }
}
