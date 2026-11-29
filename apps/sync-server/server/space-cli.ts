/**
 * `node server/main.ts space …`: the room people get on this server (space.ts).
 *
 *   space                                   show what is set
 *   space default --vault-mb 500 --vaults 5 what everyone gets (--vault-mb none: no limit)
 *   space group team --vault-mb 20000 --vaults 50
 *   space give <user id> team               this person gets the group's room
 *   space take <user id>                    back to what everyone gets
 */

import { HttpError } from './auth.ts';
import { type Room, Space } from './space.ts';
import type { Store } from './store.ts';

export async function spaceCommand(
  store: Store,
  args: readonly string[],
  fallbackBytes: number | null,
): Promise<string> {
  const space = new Space(store, fallbackBytes);
  const file = await space.read();
  const [verb, first, second] = args;
  const flag = (name: string) => {
    const at = args.indexOf(`--${name}`);
    return at === -1 ? undefined : args[at + 1];
  };
  const room = (base: Room): Room => {
    const mb = flag('vault-mb');
    const vaults = flag('vaults');
    return {
      vaultMb: mb === undefined ? base.vaultMb : mb === 'none' ? null : Number(mb),
      vaults: vaults === undefined ? base.vaults : Number(vaults),
    };
  };
  if (verb === undefined) return describe(file);
  if (verb === 'default') file.default = room(file.default);
  else if (verb === 'group' && first !== undefined) {
    file.groups[first] = room(file.groups[first] ?? file.default);
  } else if (verb === 'give' && first !== undefined && second !== undefined) {
    file.users[first] = second;
  } else if (verb === 'take' && first !== undefined) {
    delete file.users[first];
  } else {
    throw new HttpError(
      400,
      'Use: space, space default, space group <name>, space give <user> <group>, space take <user>.',
    );
  }
  await space.write(file);
  return describe(file);
}

function describe(file: Awaited<ReturnType<Space['read']>>): string {
  const room = (r: Room) =>
    `${r.vaultMb === null ? 'no limit' : `${r.vaultMb} MB`} per vault, ${r.vaults} vaults`;
  const lines = [`everyone: ${room(file.default)}`];
  for (const [name, r] of Object.entries(file.groups)) {
    const members = Object.values(file.users).filter((g) => g === name).length;
    lines.push(`${name}: ${room(r)}, ${members} ${members === 1 ? 'person' : 'people'}`);
  }
  return lines.join('\n');
}
