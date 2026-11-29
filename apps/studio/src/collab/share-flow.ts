/**
 * Sharing in one go, as the Share button does it: an account if there is none yet, the project in
 * a vault of its own with its comment channel, and a link. Kept out of the dialog so the steps can
 * run in Node against a real server (share-flow.test.ts).
 */

import type { CadDocument, Operation } from '@bezier/core';
import {
  type Connection,
  commentChannelId,
  createViewLink,
  type LiveChannel,
  registerCommentChannel,
  type VaultClient,
  type VaultHandle,
  type Workspace,
} from '@bezier/sync';
import type { LinkStore, LocalProjects } from './shared-projects.js';
import { shareLocal } from './shared-projects.js';

/**
 * The server anyone may use, run by Bezier's maintainer. It holds only what it cannot read
 * (everything is end-to-end encrypted); the server code is the one in this repository.
 */
export const SHARED_SERVER = 'sync.bezier-cad.xyz';

/** What a link lets its holder do. */
export type LinkAccess = 'edit' | 'view';

/** How long a new link lasts, in days, per kind. The server caps both. */
export const LINK_DAYS: Readonly<Record<LinkAccess, readonly number[]>> = {
  edit: [1, 7, 30],
  view: [1, 7, 30, 90],
};
export const DEFAULT_DAYS: Readonly<Record<LinkAccess, number>> = { edit: 7, view: 30 };
/** People one invite link may bring in. */
export const INVITE_USES = 10;
/** People a link to look may let in, when each of them comes in by name. */
export const VIEWER_USES = 25;

/** Who may open a link to look, and what they may do. */
export interface LinkRights {
  /** Each person comes in by name and can be removed alone; otherwise anyone with the link. */
  people: boolean;
  /** Whether Export is offered to them (a courtesy, see `LinkNote.export`). */
  export: boolean;
}

/**
 * The name this device goes by for others in a shared project, from the system: what someone
 * would call the machine in a sentence ("Johann on MacBook"). It can be changed in Settings.
 */
export function deviceName(platform = navigator.platform || navigator.userAgent): string {
  const tauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  if (/mac/i.test(platform)) return tauri ? 'Mac' : 'Browser on a Mac';
  if (/win/i.test(platform)) return tauri ? 'Windows PC' : 'Browser on Windows';
  if (/linux|x11/i.test(platform)) return tauri ? 'Linux PC' : 'Browser on Linux';
  if (/iphone|ipad/i.test(platform)) return 'iPad or iPhone';
  return 'Browser';
}

export interface ShareDeps {
  client: VaultClient;
  conn: Connection;
  workspace: (vault: VaultHandle) => Promise<Workspace>;
  liveChannel: (
    vault: VaultHandle,
    project: string,
  ) => Promise<LiveChannel<CadDocument, Operation>>;
  library: LocalProjects;
  links: LinkStore;
}

export interface SharedProject {
  vault: VaultHandle;
  project: string;
  /** The project's id in the library from now on; the unshared copy is replaced. */
  localId: string;
}

/**
 * Shares a project on its own: a new vault named after it, so a link to it shows this project and
 * nothing else, and the channel its comments go to.
 */
export async function shareOnItsOwn(
  deps: ShareDeps,
  doc: { id: string; name: string },
  yourName: string,
): Promise<SharedProject> {
  const vault = await deps.client.create(doc.name, yourName || undefined);
  const ws = await deps.workspace(vault);
  const { project, localId } = await shareLocal(
    ws,
    (p) => deps.liveChannel(vault, p),
    deps.library,
    deps.links,
    vault.id,
    doc.id,
  );
  await registerCommentChannel(deps.conn, vault, await commentChannelId(vault, project));
  return { vault, project, localId };
}

/** A link for a shared project: an invite to edit, or a link to look and comment. */
export async function makeLink(
  deps: Pick<ShareDeps, 'client' | 'conn'>,
  shared: { vault: VaultHandle; project: string; name: string },
  access: LinkAccess,
  days: number,
  from: string,
  rights: LinkRights = { people: false, export: true },
): Promise<{ link: string; id: string; expiresAt: string }> {
  const note = {
    project: shared.name,
    ...(from === '' ? {} : { from }),
    ...(access === 'view' && !rights.export ? { export: false } : {}),
  };
  const expiresAt = new Date(Date.now() + days * 86_400_000).toISOString();
  if (access === 'edit') {
    const made = await deps.client.invite(shared.vault, 'writer', {
      days,
      uses: INVITE_USES,
      note,
      project: shared.project,
    });
    return { ...made, expiresAt };
  }
  // By name: an invite as a reader, so each person is in People and can be removed alone.
  if (rights.people) {
    const made = await deps.client.invite(shared.vault, 'reader', {
      days,
      uses: VIEWER_USES,
      note,
      project: shared.project,
    });
    return { ...made, expiresAt };
  }
  const made = await createViewLink(deps.conn, shared.vault, {
    label: `${shared.name}, to look and comment`,
    days,
    comments: true,
    note,
    project: shared.project,
  });
  return { ...made, expiresAt };
}
