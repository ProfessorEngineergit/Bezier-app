/**
 * Vaults, members, invites and key rotation. A vault is the unit of sharing: one keyring,
 * one member list, any number of projects and branches inside it.
 *
 * The server enforces roles (a reader cannot move a branch) but cannot see content. Access
 * control is on the server, confidentiality and authorship on the clients (../DESIGN.md).
 */

import { fromB64, isHexId, toHex } from '../protocol/bytes.ts';
import { randomBytes, sha256 } from '../protocol/crypto.ts';
import type {
  InviteRequest,
  MemberRequest,
  Role,
  RotateRequest,
  VaultDetail,
  VaultSummary,
} from '../protocol/wire.ts';
import { atLeast, ROLES } from '../protocol/wire.ts';
import { HttpError } from './auth.ts';
import { clock } from './clock.ts';
import { MAX_VAULTS, type Space } from './space.ts';
import type { Store } from './store.ts';

interface Member {
  role: Role;
  wrappedKey: string;
  addedAt: string;
  profile?: string;
}

interface Invite {
  role: Role;
  payload: string;
  expiresAt: string;
  uses: number;
  /** Who invites to what, sealed with the link's secret: shown before an account exists. */
  note?: string;
}

export interface View {
  payload: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  label: string;
  /** Who shared what, sealed with the link's secret (see `Invite.note`). */
  note?: string;
  /** Whoever holds the link may add to the vault's comment channels, and to nothing else. */
  comments?: boolean;
}

export interface VaultRecord {
  id: string;
  createdAt: string;
  meta: string;
  epoch: number;
  members: Record<string, Member>;
  invites: Record<string, Invite>;
  /**
   * Live channels that hold comments, not edits: readers and links that allow comments may add
   * to these. Registered by a writer when a project is shared.
   */
  commentChannels?: string[];
  protected: string[];
  usage: number;
  /** Read-only links. Absent in vaults made before there were any. */
  views?: Record<string, View>;
  /** Who made the vault; its room is theirs (space.ts). Absent in older vaults: the first admin. */
  owner?: string;
}

/** Invites stop working after this even if asked to last longer. Links leak. */
export const MAX_INVITE_DAYS = 30;
export const MAX_INVITE_USES = 100;
/** Comment channels a vault may name; a vault is usually one project with one. */
const MAX_COMMENT_CHANNELS = 64;

/**
 * A sealed value the server keeps for a client. Bounded so a vault record stays small;
 * a wrapped keyring grows by about 60 bytes per rotation, so this allows a few hundred.
 */
const MAX_SEALED = 32_768;

export class Vaults {
  readonly #store: Store;
  readonly #space: Space;

  constructor(store: Store, space: Space) {
    this.#store = store;
    this.#space = space;
  }

  async create(userId: string, wrappedKey: string, meta: string): Promise<string> {
    checkSealed(wrappedKey, meta);
    // Room is per vault, so without this one more vault would always get around it.
    const room = await this.#space.roomFor(userId);
    const owned = (await this.listFor(userId)).filter((v) => v.role === 'admin').length;
    if (owned >= Math.min(room.vaults, MAX_VAULTS)) {
      throw new HttpError(429, 'You have as many vaults as this server gives each person.');
    }
    const id = toHex(randomBytes(16));
    const now = clock.iso();
    await this.#save({
      id,
      createdAt: now,
      meta,
      epoch: 0,
      members: { [userId]: { role: 'admin', wrappedKey, addedAt: now } },
      invites: {},
      protected: [],
      usage: 0,
      owner: userId,
    });
    return id;
  }

  /** Scans every vault. A home server holds a handful, so there is no index to drift. */
  async listFor(userId: string): Promise<VaultSummary[]> {
    const out: VaultSummary[] = [];
    for (const id of await this.#store.names('vaults')) {
      const vault = await this.load(id);
      const member = vault?.members[userId];
      if (vault !== null && member !== undefined) out.push(summary(vault, member));
    }
    return out;
  }

  async detail(vault: string, userId: string): Promise<VaultDetail> {
    const role = await this.require(vault, userId, 'reader');
    const record = await this.#mustLoad(vault);
    const member = record.members[userId];
    if (member === undefined) throw new HttpError(404, 'No such vault.');
    const now = clock.now();
    return {
      ...summary(record, member),
      createdAt: record.createdAt,
      members: Object.entries(record.members).map(([id, m]) => ({
        userId: id,
        role: m.role,
        addedAt: m.addedAt,
        ...(m.profile === undefined ? {} : { profile: m.profile }),
      })),
      protected: [...record.protected],
      // Pending invites are visible to admins only.
      invites:
        role === 'admin'
          ? Object.entries(record.invites)
              .filter(([, inv]) => Date.parse(inv.expiresAt) > now && inv.uses > 0)
              .map(([id, inv]) => ({
                id,
                role: inv.role,
                expiresAt: inv.expiresAt,
                uses: inv.uses,
              }))
          : [],
      views: atLeast(role, 'writer')
        ? Object.entries(record.views ?? {})
            .filter(([, v]) => Date.parse(v.expiresAt) > now)
            .map(([id, v]) => ({
              id,
              createdBy: v.createdBy,
              createdAt: v.createdAt,
              expiresAt: v.expiresAt,
              label: v.label,
            }))
        : [],
      usage: { bytes: record.usage, limit: await this.#space.vaultBytes(ownerOf(record)) },
    };
  }

  /**
   * The caller's role, or a 404 if they are not a member. Not a 403: whether a vault
   * exists is itself something a stranger should not learn.
   */
  async require(vault: string, userId: string, at: Role): Promise<Role> {
    const record = isHexId(vault, 32) ? await this.load(vault) : null;
    const member = record?.members[userId];
    if (record === null || member === undefined) throw new HttpError(404, 'No such vault.');
    if (!atLeast(member.role, at)) {
      throw new HttpError(403, `This needs ${at} access; you have ${member.role}.`);
    }
    return member.role;
  }

  /**
   * Whether `userId` may add to `channel`: writers anywhere, readers only to comment channels.
   * Says which it is, so comments can be limited on their own.
   */
  async mayAppend(vault: string, userId: string, channel: string): Promise<{ comment: boolean }> {
    const record = isHexId(vault, 32) ? await this.load(vault) : null;
    const member = record?.members[userId];
    if (record === null || member === undefined) throw new HttpError(404, 'No such vault.');
    const comment = record.commentChannels?.includes(channel) === true;
    if (!comment && !atLeast(member.role, 'writer')) {
      throw new HttpError(403, `This needs writer access; you have ${member.role}.`);
    }
    return { comment };
  }

  /** Marks a live channel as the place for comments (see `commentChannels`). */
  async registerComments(vault: string, writer: string, channel: string) {
    if (!isHexId(channel, 32)) throw new HttpError(400, 'That is not a channel id.');
    await this.update(vault, writer, 'writer', (record) => {
      const channels = new Set(record.commentChannels ?? []);
      channels.add(channel);
      if (channels.size > MAX_COMMENT_CHANNELS) {
        throw new HttpError(429, 'This vault has as many comment channels as it may.');
      }
      record.commentChannels = [...channels];
    });
  }

  async setMeta(vault: string, admin: string, meta: string) {
    checkSealed(meta);
    await this.update(vault, admin, 'admin', (record) => {
      record.meta = meta;
    });
  }

  async setProfile(vault: string, userId: string, profile: string) {
    checkSealed(profile);
    await this.update(vault, userId, 'reader', (record) => {
      const member = record.members[userId];
      if (member !== undefined) member.profile = profile;
    });
  }

  async remove(vault: string, admin: string) {
    await this.update(vault, admin, 'admin', () => {});
    await this.#store.exclusive(`vault:${vault}`, () => this.#store.removeTree(`vaults/${vault}`));
  }

  async setMember(vault: string, admin: string, target: string, req: MemberRequest) {
    if (!ROLES.includes(req.role)) throw new HttpError(400, 'Unknown role.');
    checkSealed(req.wrappedKey);
    await this.update(vault, admin, 'admin', (record) => {
      // A keyring wrapped before a rotation would let the new member read old work only.
      if (req.epoch !== record.epoch) {
        throw new HttpError(409, 'The vault key changed meanwhile. Share again.');
      }
      const before = record.members[target];
      if (before?.role === 'admin' && req.role !== 'admin') assertAnotherAdmin(record, target);
      record.members[target] = {
        ...before,
        role: req.role,
        wrappedKey: req.wrappedKey,
        addedAt: before?.addedAt ?? clock.iso(),
      };
    });
  }

  async removeMember(vault: string, caller: string, target: string) {
    // Leaving needs no rights; removing someone else needs admin.
    const needed: Role = caller === target ? 'reader' : 'admin';
    await this.update(vault, caller, needed, (record) => {
      if (record.members[target] === undefined) throw new HttpError(404, 'Not a member.');
      if (record.members[target]?.role === 'admin') assertAnotherAdmin(record, target);
      delete record.members[target];
    });
  }

  /**
   * Starts a new key epoch. The caller must hand a wrapped keyring to exactly the current
   * members: one too few would lock someone out, one too many would let a removed member
   * back in. Pending invites and read-only links hold the old keyring, so they are withdrawn.
   */
  async rotate(vault: string, admin: string, req: RotateRequest) {
    checkSealed(req.meta, ...Object.values(req.wrappedKeys));
    await this.update(vault, admin, 'admin', (record) => {
      if (req.fromEpoch !== record.epoch) {
        throw new HttpError(409, 'Someone else changed the vault key meanwhile. Try again.');
      }
      const members = Object.keys(record.members).sort();
      const wrapped = Object.keys(req.wrappedKeys).sort();
      if (members.join() !== wrapped.join()) {
        throw new HttpError(409, 'The member list changed meanwhile. Try again.');
      }
      for (const [id, member] of Object.entries(record.members)) {
        member.wrappedKey = req.wrappedKeys[id] ?? member.wrappedKey;
      }
      record.epoch += 1;
      record.meta = req.meta;
      // Invites and read-only links hold the old keyring; they would open nothing new.
      record.invites = {};
      record.views = {};
    });
  }

  async setProtected(vault: string, admin: string, refs: readonly string[]) {
    if (refs.length > 1000 || !refs.every((r) => isHexId(r, 32))) {
      throw new HttpError(400, 'Those are not branch ids.');
    }
    await this.update(vault, admin, 'admin', (record) => {
      record.protected = [...new Set(refs)];
    });
  }

  async createInvite(vault: string, admin: string, req: InviteRequest) {
    if (!isHexId(req.tokenHash, 64) || !ROLES.includes(req.role)) {
      throw new HttpError(400, 'That invite is malformed.');
    }
    checkSealed(req.payload);
    if (req.note !== undefined) checkSealed(req.note);
    const latest = clock.now() + MAX_INVITE_DAYS * 86_400_000;
    const expires = Math.min(Date.parse(req.expiresAt) || latest, latest);
    await this.update(vault, admin, 'admin', (record) => {
      if (req.epoch !== record.epoch) {
        throw new HttpError(409, 'The vault key changed meanwhile. Create the invite again.');
      }
      record.invites[req.tokenHash] = {
        role: req.role,
        payload: req.payload,
        expiresAt: new Date(expires).toISOString(),
        uses: Math.max(1, Math.min(req.uses, MAX_INVITE_USES)),
        ...(req.note === undefined ? {} : { note: req.note }),
      };
    });
  }

  async withdrawInvite(vault: string, admin: string, hash: string) {
    await this.update(vault, admin, 'admin', (record) => {
      delete record.invites[hash];
    });
  }

  /** The invite behind a token, if it is still good. Changes nothing. */
  async invite(vault: string, token: string): Promise<Invite | null> {
    const record = isHexId(vault, 32) ? await this.load(vault) : null;
    if (record === null) return null;
    const invite = record.invites[await tokenHash(token)];
    if (invite === undefined || invite.uses < 1 || Date.parse(invite.expiresAt) < clock.now()) {
      return null;
    }
    return invite;
  }

  async claim(vault: string, userId: string, token: string, wrappedKey: string): Promise<Role> {
    checkSealed(wrappedKey);
    const hash = await tokenHash(token);
    return this.#store.exclusive(`vault:${vault}`, async () => {
      const record = isHexId(vault, 32) ? await this.load(vault) : null;
      const invite = record?.invites[hash];
      if (record === null || invite === undefined || invite.uses < 1) {
        throw new HttpError(404, 'This invite is not valid any more.');
      }
      if (Date.parse(invite.expiresAt) < clock.now()) {
        throw new HttpError(410, 'This invite has expired. Ask for a new one.');
      }
      invite.uses -= 1;
      if (invite.uses === 0) delete record.invites[hash];
      const before = record.members[userId];
      // An invite never lowers what someone already has.
      const role =
        before !== undefined && atLeast(before.role, invite.role) ? before.role : invite.role;
      record.members[userId] = {
        ...before,
        role,
        wrappedKey,
        addedAt: before?.addedAt ?? clock.iso(),
      };
      await this.#save(record);
      return role;
    });
  }

  /**
   * Counts newly stored bytes against the vault, refusing them past the quota. Checked
   * before the write and counted after, under the vault's lock.
   */
  async charge(vault: string, bytes: number, write: () => Promise<boolean>): Promise<void> {
    await this.#store.exclusive(`vault:${vault}`, async () => {
      const record = await this.#mustLoad(vault);
      const limit = await this.#space.vaultBytes(ownerOf(record));
      if (limit !== null && record.usage + bytes > limit) {
        throw new HttpError(507, 'This vault is full. Ask whoever runs this server for more room.');
      }
      if (await write()) {
        record.usage += bytes;
        await this.#save(record);
      }
    });
  }

  // Records.

  async update(vault: string, caller: string, at: Role, change: (r: VaultRecord) => void) {
    await this.#store.exclusive(`vault:${vault}`, async () => {
      // Inside the queue, so a role taken away a moment ago is not still honoured.
      await this.require(vault, caller, at);
      const record = await this.#mustLoad(vault);
      change(record);
      await this.#save(record);
    });
  }

  load(id: string): Promise<VaultRecord | null> {
    return this.#store.readJson<VaultRecord>(`vaults/${id}/vault.json`);
  }

  async #mustLoad(id: string): Promise<VaultRecord> {
    const record = await this.load(id);
    if (record === null) throw new HttpError(404, 'No such vault.');
    return record;
  }

  #save(record: VaultRecord): Promise<void> {
    return this.#store.writeJson(`vaults/${record.id}/vault.json`, record);
  }
}

function summary(record: VaultRecord, member: Member): VaultSummary {
  return {
    vault: record.id,
    role: member.role,
    wrappedKey: member.wrappedKey,
    meta: record.meta,
    epoch: record.epoch,
  };
}

function assertAnotherAdmin(record: VaultRecord, leaving: string): void {
  const others = Object.entries(record.members).filter(
    ([id, m]) => id !== leaving && m.role === 'admin',
  );
  if (others.length === 0) {
    throw new HttpError(409, 'A vault needs at least one admin. Make someone else admin first.');
  }
}

export function checkSealed(...values: string[]): void {
  for (const value of values) {
    if (typeof value !== 'string' || value.length > MAX_SEALED || !/^[\w-]*$/.test(value)) {
      throw new HttpError(400, 'A sealed value is malformed or too large.');
    }
  }
}

async function tokenHash(token: string): Promise<string> {
  return toHex(await sha256(fromB64(token)));
}

/** Whose room a vault uses: its maker, or for vaults made before that was kept, the first admin. */
function ownerOf(record: VaultRecord): string {
  if (record.owner !== undefined) return record.owner;
  const admin = Object.entries(record.members).find(([, member]) => member.role === 'admin');
  return admin?.[0] ?? '';
}
