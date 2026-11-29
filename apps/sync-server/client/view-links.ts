/**
 * Read-only links: a link anyone can open to look at a vault's projects, without an
 * account and without being able to change anything.
 *
 *   https://server/#view=<vault>.<secret>&branch=<name>&project=<id>
 *
 * Everything after `#` stays in the browser. The secret opens the keyring the server
 * holds for the link; `branch` and `project` say what to show first. The server enforces
 * read-only: the link's token reaches only the read routes. Because the keyring opens the
 * whole vault, a link shows every project in it, and the app says so where one is made.
 */

import { fromB64, toB64 } from '../protocol/bytes.ts';
import {
  type Keyring,
  openValue,
  parseKeyring,
  randomBytes,
  sealValue,
  serializeKeyring,
} from '../protocol/crypto.ts';
import {
  inviteMaterial,
  newIdentity,
  openInvite,
  sealInvite,
  sealNote,
} from '../protocol/identity.ts';
import type { VaultDetail } from '../protocol/wire.ts';
import { Connection, SyncError } from './connection.ts';
import { type LinkNote, parseShareLink, shareLink } from './share-links.ts';
import type { VaultHandle } from './vault-client.ts';

export interface ViewLink {
  readonly id: string;
  readonly label: string;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export interface ParsedViewLink {
  readonly server: string;
  readonly vault: string;
  readonly secret: Uint8Array;
  readonly branch: string | null;
  readonly project: string | null;
}

/** What opening a link gives: a connection that can only read, and the vault's keys. */
export interface OpenedView {
  readonly conn: Connection;
  readonly vault: VaultHandle;
  readonly branch: string | null;
  readonly project: string | null;
  /** Whether the link may add comments, as well as look. */
  readonly comments: boolean;
}

/**
 * A link to look at a vault, and with `comments` to comment on it too (`share-links.ts` for the
 * form). `note` says who shares what, sealed with the link's secret.
 */
export async function createViewLink(
  conn: Connection,
  vault: VaultHandle,
  options: {
    label: string;
    days?: number;
    branch?: string;
    project?: string;
    comments?: boolean;
    note?: LinkNote;
    page?: string;
  },
): Promise<{ link: string; id: string }> {
  const secret = randomBytes(32);
  const { tokenHash } = await inviteMaterial(secret);
  await conn.call('POST', `/v1/vaults/${vault.id}/views`, {
    tokenHash,
    payload: await sealInvite(secret, serializeKeyring(vault.keyring)),
    expiresAt: new Date(Date.now() + (options.days ?? 30) * 86_400_000).toISOString(),
    label: toB64(await sealValue(vault.keyring, { label: options.label }, 'view')),
    epoch: vault.keyring.current.epoch,
    ...(options.comments === true ? { comments: true } : {}),
    ...(options.note === undefined ? {} : { note: await sealNote(secret, options.note) }),
  });
  const server = conn.baseUrl === '' ? globalThis.location.origin : conn.baseUrl;
  const link = shareLink('view', server, vault.id, secret, {
    ...(options.project === undefined ? {} : { project: options.project }),
    ...(options.branch === undefined ? {} : { branch: options.branch }),
    ...(options.page === undefined ? {} : { page: options.page }),
  });
  return { link, id: tokenHash };
}

/** Marks a live channel as a project's comments, so readers and comment links may add to it. */
export async function registerCommentChannel(
  conn: Connection,
  vault: VaultHandle,
  channel: string,
) {
  await conn.call('PUT', `/v1/vaults/${vault.id}/comments/${channel}`);
}

export async function listViewLinks(conn: Connection, vault: VaultHandle): Promise<ViewLink[]> {
  const detail = (await conn.call('GET', `/v1/vaults/${vault.id}`)) as VaultDetail;
  return Promise.all(
    detail.views.map(async (v) => ({
      id: v.id,
      label: await labelOf(vault.keyring, v.label),
      createdBy: v.createdBy,
      createdAt: v.createdAt,
      expiresAt: v.expiresAt,
    })),
  );
}

export async function withdrawViewLink(conn: Connection, vault: VaultHandle, id: string) {
  await conn.call('DELETE', `/v1/vaults/${vault.id}/views/${id}`);
}

/** A read-only link in any form Bezier has written (`share-links.ts`). */
export function parseViewLink(link: string): ParsedViewLink | null {
  const parsed = parseShareLink(link);
  if (parsed === null || parsed.kind !== 'view') return null;
  return {
    server: parsed.server,
    vault: parsed.vault,
    secret: parsed.secret,
    branch: parsed.branch,
    project: parsed.project,
  };
}

/**
 * Opens a link: no account, a throwaway identity for the connection (it never signs
 * anything the server keeps), the keyring from the link.
 */
export async function openViewLink(
  link: string,
  fetchImpl: typeof fetch = fetch,
): Promise<OpenedView> {
  const parsed = parseViewLink(link);
  if (parsed === null) throw new SyncError(400, 'That is not a read-only link.', null);
  const { token } = await inviteMaterial(parsed.secret);
  const conn = new Connection(parsed.server, await newIdentity(), fetchImpl, {
    view: { vault: parsed.vault, token },
  });
  const { payload, comments } = (await conn.call(
    'POST',
    `/v1/vaults/${parsed.vault}/views/open`,
    {},
  )) as { payload: string; comments?: boolean };
  const keyring = await parseKeyring(await openInvite(parsed.secret, fromB64(payload)));
  return {
    conn,
    vault: { id: parsed.vault, name: 'Shared with you', role: 'reader', keyring },
    branch: parsed.branch,
    project: parsed.project,
    comments: comments === true,
  };
}

async function labelOf(keyring: Keyring, sealed: string): Promise<string> {
  try {
    const value = (await openValue(keyring, fromB64(sealed), 'view')) as { label?: unknown };
    return typeof value.label === 'string' ? value.label.slice(0, 120) : '';
  } catch {
    return '';
  }
}
