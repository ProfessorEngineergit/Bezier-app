/**
 * The links people send each other. They lead to a page on the website, which hands them on to
 * the app (or the browser app) without the secret ever leaving the browser:
 *
 *   https://bezier-cad.xyz/open/#join=<vault>.<secret>&s=sync.bezier-cad.xyz&p=<project>
 *   https://bezier-cad.xyz/open/#view=<vault>.<secret>&s=sync.bezier-cad.xyz&p=<project>
 *
 * `join` is an invite to edit (it makes an account), `view` a link to look and, if it allows,
 * comment. `s` names the server: a host name means https, a full origin is kept as written (a
 * server on a home network, or a test). Links made before this form (`https://server/#join=…`)
 * are still read.
 */

import { fromB64, toB64 } from '../protocol/bytes.ts';
import { inviteMaterial, openNote } from '../protocol/identity.ts';
import type { InviteOpenResponse, Role, ViewOpenResponse } from '../protocol/wire.ts';

/** Where links lead. A server someone runs may point its links at the same page. */
export const LINK_PAGE = 'https://bezier-cad.xyz/open/';

export type LinkKind = 'join' | 'view';

export interface ShareLink {
  readonly kind: LinkKind;
  /** The server's origin, e.g. `https://sync.bezier-cad.xyz`. */
  readonly server: string;
  readonly vault: string;
  readonly secret: Uint8Array;
  readonly project: string | null;
  readonly branch: string | null;
}

/** What a link says about itself before it is used: who sends what, whether it still works. */
export interface LinkPreview {
  readonly kind: LinkKind;
  readonly from: string | null;
  readonly project: string | null;
  readonly role: Role | null;
  readonly comments: boolean;
  /** Whether the sharer allows exporting (`LinkNote.export`); true when the link does not say. */
  readonly export: boolean;
  readonly expiresAt: string;
}

/** The note a link carries, sealed with its secret. */
export interface LinkNote {
  from?: string;
  project?: string;
  /**
   * Whether whoever opens it may export the model. A courtesy the app keeps: someone who can see
   * a model has it decrypted on their computer and could copy it anyway.
   */
  export?: boolean;
}

const SECRET = /^([0-9a-f]{32})\.([\w-]{43})$/;
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/i;
const PROJECT = /^[\w-]{1,64}$/;

/** `s=` as written in a link: the host alone for https on the default port. */
export function serverParam(origin: string): string {
  const url = new URL(origin);
  return url.protocol === 'https:' && url.port === '' ? url.host : url.origin;
}

/** The server's origin from `s=`, or null for anything that is not a plain host or origin. */
export function serverFrom(param: string | null): string | null {
  if (param === null || param === '') return null;
  if (HOST.test(param)) return `https://${param.toLowerCase()}`;
  let url: URL;
  try {
    url = new URL(param);
  } catch {
    return null;
  }
  const plain =
    (url.protocol === 'https:' || url.protocol === 'http:') &&
    url.username === '' &&
    url.password === '' &&
    (url.pathname === '/' || url.pathname === '') &&
    url.search === '' &&
    url.hash === '';
  return plain ? url.origin : null;
}

export function shareLink(
  kind: LinkKind,
  server: string,
  vault: string,
  secret: Uint8Array,
  options: { project?: string; branch?: string; page?: string } = {},
): string {
  const params = [`${kind}=${vault}.${toB64(secret)}`, `s=${serverParam(server)}`];
  if (options.project !== undefined) params.push(`p=${encodeURIComponent(options.project)}`);
  if (options.branch !== undefined) params.push(`b=${encodeURIComponent(options.branch)}`);
  return `${options.page ?? LINK_PAGE}#${params.join('&')}`;
}

/**
 * Reads a link in any form Bezier has made. Strict: anything else, or a link whose parts are not
 * exactly what Bezier writes, is null, so a crafted link cannot steer the app.
 */
export function parseShareLink(text: string): ShareLink | null {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:' && url.protocol !== 'bezier:') {
    return null;
  }
  const params = new URLSearchParams(url.hash.slice(1));
  const kind: LinkKind | null = params.has('join') ? 'join' : params.has('view') ? 'view' : null;
  if (kind === null || (params.has('join') && params.has('view'))) return null;
  const match = SECRET.exec(params.get(kind) ?? '');
  if (match?.[1] === undefined || match[2] === undefined) return null;
  // The newer form names the server; the older one is the server's own address.
  const named = params.get('s');
  const server =
    named !== null ? serverFrom(named) : url.protocol === 'bezier:' ? null : url.origin;
  if (server === null) return null;
  const project = params.get('p') ?? params.get('project');
  const branch = params.get('b') ?? params.get('branch');
  if (project !== null && !PROJECT.test(project)) return null;
  if (branch !== null && (branch.length === 0 || branch.length > 100)) return null;
  return { kind, server, vault: match[1], secret: fromB64(match[2]), project, branch };
}

/**
 * Asks the server whether a link still works and reads its note, all in the browser: the server
 * gets the token it already knows the hash of, and learns nothing else. Null when the link has
 * ended, was stopped, or was never good.
 */
export async function previewLink(
  link: ShareLink,
  fetcher: typeof fetch = fetch,
): Promise<LinkPreview | null> {
  const { token } = await inviteMaterial(link.secret);
  const res =
    link.kind === 'join'
      ? await fetcher(`${link.server}/v1/vaults/${link.vault}/invites/open`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token }),
        })
      : await fetcher(`${link.server}/v1/vaults/${link.vault}/views/open`, {
          method: 'POST',
          headers: { 'x-bezier-view': `${link.vault}.${token}` },
        });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`The server answered ${res.status}.`);
  const body = (await res.json()) as Partial<InviteOpenResponse & ViewOpenResponse>;
  let note: LinkNote = {};
  if (typeof body.note === 'string') {
    try {
      const opened = (await openNote(link.secret, body.note)) as LinkNote;
      note = {
        ...(typeof opened.from === 'string' ? { from: opened.from.slice(0, 80) } : {}),
        ...(typeof opened.project === 'string' ? { project: opened.project.slice(0, 120) } : {}),
        ...(opened.export === false ? { export: false } : {}),
      };
    } catch {
      // A note that does not open says nothing; the link itself may still be good.
    }
  }
  return {
    kind: link.kind,
    from: note.from ?? null,
    project: note.project ?? null,
    role: body.role ?? null,
    comments: body.comments === true,
    export: note.export !== false,
    expiresAt: body.expiresAt ?? '',
  };
}

/** The link's secret as the header a read-only link sends (used by `openViewLink`). */
export async function viewHeader(link: ShareLink): Promise<string> {
  return `${link.vault}.${(await inviteMaterial(link.secret)).token}`;
}
