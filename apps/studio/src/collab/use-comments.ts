/**
 * The open shared project's comments, live: loaded from its comment channel and kept current
 * while it is open. A writer sets the channel up the first time (projects shared before comments
 * existed have none yet); a reader or a link that allows comments adds to it and leaves the
 * checkpoints to the writers.
 */

import {
  type Comment,
  type CommentAnchor,
  type CommentOp,
  type CommentsDoc,
  commentChannelId,
  commentsModel,
  emptyComments,
  LiveSync,
  registerCommentChannel,
  threads,
} from '@bezier/sync';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useCollab } from './CollabProvider.js';

/** The name comments go out under when there is no account (a link), kept on this device. */
const NAME_KEY = 'bezier.comment-name';

export interface Comments {
  /** Comments can be read here: a shared project whose channel exists or could be made. */
  readonly available: boolean;
  /** Comments can be added here. */
  readonly canAdd: boolean;
  readonly threads: ReturnType<typeof threads>;
  /** Open threads, for the count on the button. */
  readonly open: number;
  /** The name comments go out under; empty until set for a link. */
  readonly name: string;
  setName(name: string): void;
  add(text: string, options?: { anchor?: CommentAnchor; replyTo?: string }): void;
  resolve(id: string, resolved: boolean): void;
}

const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

function savedName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

export function useComments(): Comments {
  const collab = useCollab();
  const open = collab.openProject;
  const [doc, setDoc] = useState<CommentsDoc>(emptyComments);
  const [available, setAvailable] = useState(false);
  const [linkName, setLinkName] = useState(savedName);
  const sync = useRef<LiveSync<CommentsDoc, CommentOp> | null>(null);
  const collabRef = useRef(collab);
  collabRef.current = collab;

  const vaultId = open?.vault ?? null;
  const project = open?.project ?? null;
  useEffect(() => {
    setDoc(emptyComments);
    setAvailable(false);
    if (vaultId === null || project === null) return;
    let live = true;
    let running: LiveSync<CommentsDoc, CommentOp> | null = null;
    void (async () => {
      const c = collabRef.current;
      const vault = c.vault(vaultId);
      if (vault === undefined) return;
      const channel = await c.commentChannel(vault, project);
      const writer = vault.role !== 'reader' && !c.isLink(vault.id);
      let loaded = await LiveSync.load(channel, commentsModel);
      if (loaded === null && writer) {
        await registerCommentChannel(
          c.vaultClient().conn,
          vault,
          await commentChannelId(vault, project),
        );
        await channel.create(emptyComments);
        loaded = { seq: 0, document: emptyComments };
      }
      if (!live || loaded === null) return;
      running = new LiveSync({
        channel,
        model: commentsModel,
        from: { seq: loaded.seq, confirmed: loaded.document, pending: [] },
        canWrite: c.mayComment(vault.id),
        checkpoints: writer,
        onChange: (next) => {
          if (live) setDoc(next);
        },
      });
      sync.current = running;
      running.start();
      setDoc(running.target);
      setAvailable(true);
    })().catch(() => {
      // No comments here (an older server, or offline): the project works the same without.
    });
    return () => {
      live = false;
      sync.current = null;
      void running?.stop();
    };
  }, [vaultId, project]);

  const name = collab.connected && collab.config.name !== '' ? collab.config.name : linkName;
  const canAdd = available && vaultId !== null && collab.mayComment(vaultId);
  const list = useMemo(() => threads(doc), [doc]);

  const edit = (op: CommentOp) => {
    const running = sync.current;
    if (running === null) return;
    running.edit([op]);
    setDoc(running.target);
  };

  return {
    available,
    canAdd,
    threads: list,
    open: list.filter((t) => t.root.resolved !== true).length,
    name,
    setName: (next) => {
      setLinkName(next);
      try {
        localStorage.setItem(NAME_KEY, next);
      } catch {
        // Kept for this visit only.
      }
    },
    add: (text, options = {}) => {
      const comment: Comment = {
        id: newId(),
        at: new Date().toISOString(),
        author: name.trim() || 'Someone',
        text: text.trim(),
        ...(options.anchor === undefined ? {} : { anchor: options.anchor }),
        ...(options.replyTo === undefined ? {} : { replyTo: options.replyTo }),
      };
      edit({ op: 'add', comment });
    },
    resolve: (id, resolved) => edit({ op: 'resolve', id, resolved }),
  };
}
