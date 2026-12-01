/**
 * Comments on a project: each pinned to a face, an edge or a point, with the view it was written
 * from, and answered in a thread under it. They live in the project's comment channel
 * (`commentChannelId`), sealed with the vault key like the edits, so the server keeps them and
 * cannot read them. Members and links that allow comments add to it.
 *
 * Comments are only ever added, and marked resolved or open again. Nothing is deleted: a channel
 * a link may write to holds nothing someone could take back from the others.
 */

import type { DocumentCodec } from './live.ts';
import type { LiveModel } from './live-state.ts';

export interface CommentAnchor {
  /** A face or edge as a stable reference (`F:extrude-1:end`), when one was under the pointer. */
  readonly ref?: string;
  /** Where on the model, in millimetres. */
  readonly point?: readonly [number, number, number];
  /** The view it was written from, to go back to (the renderer's `CameraView`). */
  readonly camera?: unknown;
  /**
   * The middle and the normal of `ref`'s face when the comment was written, so the comment can go
   * with the face when the model moves (`apps/studio/src/collab/comment-anchor.ts`).
   */
  readonly origin?: readonly [number, number, number];
  readonly normal?: readonly [number, number, number];
}

export interface Comment {
  /** 24 hex characters, made by the device that wrote it. */
  readonly id: string;
  readonly at: string;
  /** The name the writer goes by, as they set it. */
  readonly author: string;
  readonly text: string;
  readonly anchor?: CommentAnchor;
  /** The comment this answers; a thread has one root. */
  readonly replyTo?: string;
  readonly resolved?: boolean;
}

export interface CommentsDoc {
  readonly comments: readonly Comment[];
}

export type CommentOp =
  | { readonly op: 'add'; readonly comment: Comment }
  | { readonly op: 'resolve'; readonly id: string; readonly resolved: boolean };

export const MAX_COMMENT = 2000;
const MAX_COMMENTS = 5000;
const ID = /^[0-9a-f]{24}$/;

export const emptyComments: CommentsDoc = { comments: [] };

/** A comment as written, or null when any part of it is not what Bezier writes. */
export function readComment(value: unknown): Comment | null {
  if (typeof value !== 'object' || value === null) return null;
  const c = value as Record<string, unknown>;
  if (typeof c.id !== 'string' || !ID.test(c.id)) return null;
  if (typeof c.at !== 'string' || Number.isNaN(Date.parse(c.at))) return null;
  if (typeof c.author !== 'string' || c.author.length > 80) return null;
  if (typeof c.text !== 'string' || c.text.trim() === '' || c.text.length > MAX_COMMENT)
    return null;
  if (c.replyTo !== undefined && (typeof c.replyTo !== 'string' || !ID.test(c.replyTo)))
    return null;
  const anchor = readAnchor(c.anchor);
  if (c.anchor !== undefined && anchor === null) return null;
  return {
    id: c.id,
    at: c.at,
    author: c.author,
    text: c.text,
    ...(anchor === null ? {} : { anchor }),
    ...(c.replyTo === undefined ? {} : { replyTo: c.replyTo as string }),
    ...(c.resolved === true ? { resolved: true } : {}),
  };
}

function readAnchor(value: unknown): CommentAnchor | null {
  if (typeof value !== 'object' || value === null) return null;
  const a = value as Record<string, unknown>;
  const ref = typeof a.ref === 'string' && a.ref.length <= 400 ? a.ref : undefined;
  const point = readVector(a.point);
  const camera = typeof a.camera === 'object' && a.camera !== null ? a.camera : undefined;
  const origin = readVector(a.origin);
  const normal = readVector(a.normal);
  if (ref === undefined && point === undefined) return null;
  return {
    ...(ref === undefined ? {} : { ref }),
    ...(point === undefined ? {} : { point }),
    ...(camera === undefined ? {} : { camera }),
    ...(origin === undefined ? {} : { origin }),
    ...(normal === undefined ? {} : { normal }),
  };
}

function readVector(value: unknown): [number, number, number] | undefined {
  return Array.isArray(value) &&
    value.length === 3 &&
    value.every((n) => typeof n === 'number' && Number.isFinite(n))
    ? (value as [number, number, number])
    : undefined;
}

/** How comments change. Never throws; an op that does not fit is left out. */
export const commentsModel: LiveModel<CommentsDoc, CommentOp> = {
  apply(doc, op) {
    if (op.op === 'add') {
      const comment = readComment(op.comment);
      if (comment === null || doc.comments.length >= MAX_COMMENTS) return null;
      if (doc.comments.some((c) => c.id === comment.id)) return null;
      if (comment.replyTo !== undefined && !doc.comments.some((c) => c.id === comment.replyTo)) {
        return null;
      }
      return { comments: [...doc.comments, comment] };
    }
    if (op.op === 'resolve' && typeof op.id === 'string') {
      if (!doc.comments.some((c) => c.id === op.id)) return null;
      return {
        comments: doc.comments.map((c) =>
          c.id === op.id
            ? op.resolved === true
              ? { ...c, resolved: true }
              : (({ resolved: _gone, ...rest }) => rest)(c)
            : c,
        ),
      };
    }
    return null;
  },
};

/** Checkpoints of the comment channel: the list as JSON, read back field by field. */
export const commentsCodec: DocumentCodec<CommentsDoc> = {
  encode: (doc) => new TextEncoder().encode(JSON.stringify(doc)),
  decode: (bytes) => {
    const raw = JSON.parse(new TextDecoder().decode(bytes)) as { comments?: unknown };
    const comments = Array.isArray(raw.comments) ? raw.comments : [];
    return {
      comments: comments.map(readComment).filter((c): c is Comment => c !== null),
    };
  },
};

/** Threads: each root with its answers in order, newest root first, open before resolved. */
export function threads(doc: CommentsDoc): { root: Comment; replies: Comment[] }[] {
  const roots = doc.comments.filter((c) => c.replyTo === undefined);
  return roots
    .map((root) => ({
      root,
      replies: doc.comments.filter((c) => c.replyTo === root.id),
    }))
    .sort(
      (a, b) =>
        Number(a.root.resolved === true) - Number(b.root.resolved === true) ||
        Date.parse(b.root.at) - Date.parse(a.root.at),
    );
}
