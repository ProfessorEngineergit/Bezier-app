/**
 * The release channel this device follows: stable or beta. Beta includes stable. The Settings switch applies immediately, without a reload.
 *
 * Working together reaches a server on every channel, and only when the user shares. The other
 * features that talk to a server (community store, plugins, wiki editing, self-hosted servers) are
 * on the beta channel; stable makes no request for them. The app starts on stable.
 */

export type Channel = 'stable' | 'beta';
/** The channel a feature requires. */
export type Gate = 'beta';

const ORDER: Record<Channel, number> = { stable: 0, beta: 1 };

/** Whether a feature behind `gate` is available on `channel`. */
export function reaches(channel: Channel, gate: Gate): boolean {
  return ORDER[channel] >= ORDER[gate];
}

const KEY = 'bezier.channel';

type Reads = Pick<Storage, 'getItem'>;
type Writes = Pick<Storage, 'setItem'>;

/** The stored choice. A device left on the old alpha channel reads as beta, where those parts are now. */
export function readChannel(storage: Reads | null = browserStorage()): Channel {
  try {
    const stored = storage?.getItem(KEY);
    return stored === 'beta' || stored === 'alpha' ? 'beta' : 'stable';
  } catch {
    return 'stable';
  }
}

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();

/** Subscribes to channel changes, including from other windows; for `useSyncExternalStore`. */
export function onChannelChange(listener: () => void): () => void {
  listeners.add(listener);
  // Follow changes made in other windows.
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEY) listener();
  };
  if (typeof addEventListener === 'function') addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof removeEventListener === 'function') removeEventListener('storage', onStorage);
  };
}

let memory: Channel = 'stable';
/** Set when storage refuses a write; `memory` is then authoritative for this session. */
let unstorable = false;

export function setChannel(next: Channel, storage: Writes | null = browserStorage()): void {
  memory = next;
  try {
    if (storage === null) unstorable = true;
    else storage.setItem(KEY, next);
  } catch (error) {
    // Without storage the choice lasts for this session only.
    console.warn('Could not remember the release channel.', error);
    unstorable = true;
  }
  for (const listener of listeners) listener();
}

/** The chosen channel, as shown by the Settings switch. */
export function chosenChannel(): Channel {
  return unstorable ? memory : readChannel();
}

/** The effective channel: the choice. */
export function currentChannel(): Channel {
  return chosenChannel();
}
