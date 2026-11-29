/**
 * How much room people get on this server: the same for everyone by default, and more for the
 * groups whoever runs the server names (a team, a class, friends). Kept in `space.json` in the
 * data directory and changed with `node server/main.ts space …` (main.ts), never through the API.
 *
 * A vault's room is its owner's: the person who made it.
 */

import { HttpError } from './auth.ts';
import type { Store } from './store.ts';

export interface Room {
  /** Space one vault may use, in megabytes; null for no limit. */
  vaultMb: number | null;
  /** Vaults one person may own. */
  vaults: number;
}

export interface SpaceFile {
  /** What everyone gets. */
  default: Room;
  /** Named groups with more (or less) room. */
  groups: Record<string, Room>;
  /** User id to group name. */
  users: Record<string, string>;
}

const FILE = 'space.json';
/** However much room a group has, a person owns at most this many vaults: every vault is scanned. */
export const MAX_VAULTS = 256;

export class Space {
  readonly #store: Store;
  readonly #fallback: Room;

  /** `fallbackVaultBytes` is the old single quota (BEZIER_SYNC_QUOTA_MB), used until a file exists. */
  constructor(store: Store, fallbackVaultBytes: number | null = null) {
    this.#store = store;
    this.#fallback = {
      vaultMb: fallbackVaultBytes === null ? null : fallbackVaultBytes / (1024 * 1024),
      vaults: MAX_VAULTS,
    };
  }

  async read(): Promise<SpaceFile> {
    const file = await this.#store.readJson<SpaceFile>(FILE);
    return file ?? { default: this.#fallback, groups: {}, users: {} };
  }

  async write(file: SpaceFile): Promise<void> {
    for (const room of [file.default, ...Object.values(file.groups)]) check(room);
    for (const [user, name] of Object.entries(file.users)) {
      if (!/^[0-9a-f]{32}$/.test(user)) throw new HttpError(400, `"${user}" is not a user id.`);
      if (file.groups[name] === undefined) throw new HttpError(400, `There is no group "${name}".`);
    }
    await this.#store.writeJson(FILE, file);
  }

  async roomFor(userId: string): Promise<Room> {
    const file = await this.read();
    const name = file.users[userId];
    return (name === undefined ? undefined : file.groups[name]) ?? file.default;
  }

  /** The room of a vault owned by `userId`, in bytes; null for no limit. */
  async vaultBytes(userId: string): Promise<number | null> {
    const { vaultMb } = await this.roomFor(userId);
    return vaultMb === null ? null : vaultMb * 1024 * 1024;
  }
}

function check(room: Room): void {
  const sizeOk = room.vaultMb === null || (Number.isFinite(room.vaultMb) && room.vaultMb > 0);
  const countOk = Number.isInteger(room.vaults) && room.vaults >= 1 && room.vaults <= MAX_VAULTS;
  if (!sizeOk || !countOk) {
    throw new HttpError(400, `Room needs a vault size above 0 MB and 1 to ${MAX_VAULTS} vaults.`);
  }
}
