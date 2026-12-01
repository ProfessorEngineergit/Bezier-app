/**
 * Comments on a shared project: a button in the title bar with the number still open, a panel of
 * threads (answer, resolve, open again), and numbered pins on the model where each was written.
 * "Comment on the model" takes the next click on the view: the face or edge under it, the point,
 * and the view as it was, so a click on the comment later shows what was meant.
 */

import { formatRef } from '@bezier/core';
import type { CameraView } from '@bezier/renderer';
import type { Comment, CommentAnchor } from '@bezier/sync';
import { MAX_COMMENT } from '@bezier/sync';
import { CommentIcon } from '@bezier/ui';
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { InspectionPanel } from '../InspectionPanel.js';
import type { ViewportHandle } from '../Viewport.js';
import { useCollab } from './CollabProvider.js';
import { type AnchorLookup, faceOf, type Placed, placeAnchor } from './comment-anchor.js';
import { type Comments as CommentsState, useComments } from './use-comments.js';

const stage = () => document.querySelector<HTMLElement>('.workspace .stage, .stage');

/** The viewport as `placeAnchor` asks it. */
const lookup = (handle: ViewportHandle): AnchorLookup => ({
  centroid: (ref) => handle.faceCentroid(ref),
  normal: (ref) => handle.faceNormal(ref),
  surfaceNear: (x, y, z) => handle.surfaceNear(x, y, z),
});

const placed = (comment: Comment, handle: ViewportHandle | null): Placed | null =>
  handle === null ? null : placeAnchor(comment.anchor, lookup(handle));

/** What the list says when the spot a comment was on is not there any more. */
const PLACE_NOTE: Readonly<Record<string, string>> = {
  moved: 'The spot this was on has changed; the pin is on the nearest surface.',
  gone: 'The spot this was on has been removed.',
};

/** "3 minutes ago", "yesterday": short enough for a list. */
function ago(iso: string): string {
  const seconds = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes === 1 ? 'a minute ago' : `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? 'an hour ago' : `${hours} hours ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : new Date(iso).toLocaleDateString();
}

export function CommentsButton({ viewportRef }: { viewportRef: RefObject<ViewportHandle | null> }) {
  const collab = useCollab();
  const comments = useComments();
  const [open, setOpen] = useState(false);
  if (collab.openProject === null || !comments.available) return null;
  return (
    <>
      <button
        aria-expanded={open}
        className="titlebar__export"
        data-testid="comments-button"
        onClick={() => setOpen((o) => !o)}
        type="button"
      >
        <CommentIcon />
        Comments
        {comments.open > 0 && <span className="comments-count">{comments.open}</span>}
      </button>
      {open &&
        stage() !== null &&
        createPortal(
          <CommentsPanel
            comments={comments}
            onClose={() => setOpen(false)}
            viewportRef={viewportRef}
          />,
          stage() as HTMLElement,
        )}
    </>
  );
}

/**
 * The threads, the pins and the pick layer. `docked` draws the threads in place of a panel (the
 * viewer's column), without the note about the link, which that page says in its own way.
 */
export function CommentsPanel({
  comments,
  onClose,
  viewportRef,
  docked = false,
}: {
  comments: CommentsState;
  onClose?: () => void;
  viewportRef: RefObject<ViewportHandle | null>;
  docked?: boolean;
}) {
  const collab = useCollab();
  const [picking, setPicking] = useState(false);
  const [draft, setDraft] = useState<CommentAnchor | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const viaLink = collab.openProject !== null && collab.isLink(collab.openProject.vault);
  const desktop = '__TAURI_INTERNALS__' in window;

  const show = (comment: Comment) => {
    setFocused(comment.id);
    const handle = viewportRef.current;
    const camera = comment.anchor?.camera as CameraView | undefined;
    if (handle === null || camera === undefined) return;
    // The view it was written from, moved as far as the spot has moved since.
    const now = placed(comment, handle);
    const was = comment.anchor?.point;
    const by =
      now !== null && now.state !== 'gone' && was !== undefined
        ? now.point.map((n, i) => n - (was[i] ?? 0))
        : [0, 0, 0];
    const shift = (p: readonly number[]) => p.map((n, i) => n + (by[i] ?? 0)) as never;
    handle.showCameraView(
      { ...camera, position: shift(camera.position), target: shift(camera.target) },
      true,
    );
  };

  return (
    <>
      <Docked docked={docked} onClose={onClose}>
        <div className="comments">
          {viaLink && !docked && (
            <p className="comments__note">
              {comments.canAdd
                ? 'You are looking at this project and can comment. To change it, ask for an invite to edit.'
                : 'You are looking at this project. To change it, ask for an invite to edit.'}{' '}
              {!desktop && (
                <a href="https://bezier-cad.xyz/download/" rel="noreferrer" target="_blank">
                  Download Bezier
                </a>
              )}
            </p>
          )}
          {comments.canAdd && comments.name === '' && <NameField onSet={comments.setName} />}
          {comments.canAdd && comments.name !== '' && (
            <div className="comments__actions">
              <button
                className="prefs-button prefs-button--primary"
                data-testid="comment-on-model"
                onClick={() => setPicking(true)}
                type="button"
              >
                Comment on the model
              </button>
              <button className="prefs-button" onClick={() => setDraft({})} type="button">
                Comment
              </button>
            </div>
          )}
          {draft !== null && (
            <Composer
              label={draft.point === undefined ? 'Comment' : 'Comment on this spot'}
              onCancel={() => setDraft(null)}
              onSend={(text) => {
                comments.add(
                  text,
                  draft.point === undefined && draft.ref === undefined ? {} : { anchor: draft },
                );
                setDraft(null);
              }}
            />
          )}
          {comments.threads.length === 0 && draft === null && (
            <p className="comments__empty">No comments yet.</p>
          )}
          <ol className="comments__list">
            {comments.threads.map(({ root, replies }, index) => (
              <li
                className="comment-thread"
                data-focused={focused === root.id ? '' : undefined}
                data-resolved={root.resolved === true ? '' : undefined}
                key={root.id}
              >
                <button className="comment" onClick={() => show(root)} type="button">
                  <span className="comment__head">
                    {root.anchor?.point !== undefined && (
                      <span className="comment-pin comment-pin--inline">{index + 1}</span>
                    )}
                    <b>{root.author}</b>
                    <small>{ago(root.at)}</small>
                  </span>
                  <span className="comment__text">{root.text}</span>
                  <PlaceNote comment={root} viewportRef={viewportRef} />
                </button>
                {replies.map((reply) => (
                  <div className="comment comment--reply" key={reply.id}>
                    <span className="comment__head">
                      <b>{reply.author}</b>
                      <small>{ago(reply.at)}</small>
                    </span>
                    <span className="comment__text">{reply.text}</span>
                  </div>
                ))}
                {comments.canAdd && comments.name !== '' && (
                  <Reply
                    onReply={(text) => comments.add(text, { replyTo: root.id })}
                    onResolve={() => comments.resolve(root.id, root.resolved !== true)}
                    resolved={root.resolved === true}
                  />
                )}
              </li>
            ))}
          </ol>
        </div>
      </Docked>
      <Pins comments={comments} focused={focused} onPick={show} viewportRef={viewportRef} />
      {picking && (
        <PickLayer
          onCancel={() => setPicking(false)}
          onPick={(anchor) => {
            setPicking(false);
            setDraft(anchor);
          }}
          viewportRef={viewportRef}
        />
      )}
    </>
  );
}

function NameField({ onSet }: { onSet: (name: string) => void }) {
  const [name, setName] = useState('');
  return (
    <form
      className="comments__name"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim() !== '') onSet(name.trim());
      }}
    >
      <label>
        Your name, shown with your comments
        <input
          className="prefs-select collab-field"
          maxLength={60}
          onChange={(event) => setName(event.target.value)}
          value={name}
        />
      </label>
      <button className="prefs-button" disabled={name.trim() === ''} type="submit">
        Go on
      </button>
    </form>
  );
}

function Composer({
  label,
  onSend,
  onCancel,
}: {
  label: string;
  onSend: (text: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState('');
  const field = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => field.current?.focus(), []);
  return (
    <form
      className="comments__composer"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim() !== '') onSend(text);
      }}
    >
      <textarea
        aria-label={label}
        maxLength={MAX_COMMENT}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onCancel();
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && text.trim() !== '') {
            onSend(text);
          }
        }}
        placeholder={label}
        ref={field}
        rows={3}
        value={text}
      />
      <span className="comments__actions">
        <button className="prefs-button" onClick={onCancel} type="button">
          Cancel
        </button>
        <button
          className="prefs-button prefs-button--primary"
          data-testid="send-comment"
          disabled={text.trim() === ''}
          type="submit"
        >
          Send
        </button>
      </span>
    </form>
  );
}

function Reply({
  onReply,
  onResolve,
  resolved,
}: {
  onReply: (text: string) => void;
  onResolve: () => void;
  resolved: boolean;
}) {
  const [writing, setWriting] = useState(false);
  if (writing) {
    return (
      <Composer
        label="Answer"
        onCancel={() => setWriting(false)}
        onSend={(text) => {
          onReply(text);
          setWriting(false);
        }}
      />
    );
  }
  return (
    <span className="comments__actions comments__actions--thread">
      <button className="prefs-button" onClick={() => setWriting(true)} type="button">
        Answer
      </button>
      <button
        className="prefs-button"
        data-testid="resolve-comment"
        onClick={onResolve}
        type="button"
      >
        {resolved ? 'Open again' : 'Resolve'}
      </button>
    </span>
  );
}

/** The next click on the view becomes where the comment goes. */
function PickLayer({
  viewportRef,
  onPick,
  onCancel,
}: {
  viewportRef: RefObject<ViewportHandle | null>;
  onPick: (anchor: CommentAnchor) => void;
  onCancel: () => void;
}) {
  const [missed, setMissed] = useState(false);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onCancel]);
  const host = stage();
  if (host === null) return null;
  return createPortal(
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape cancels from the window, above
    // biome-ignore lint/a11y/noStaticElementInteractions: a click on the model is the whole point
    <div
      className="comment-pick"
      data-testid="comment-pick"
      onClick={(event) => {
        const canvas = document.querySelector<HTMLCanvasElement>('canvas.viewport');
        const handle = viewportRef.current;
        if (canvas === null || handle === null) return onCancel();
        const box = canvas.getBoundingClientRect();
        const hit = handle.pick(event.clientX - box.left, event.clientY - box.top);
        if (hit === null) return setMissed(true);
        // The face's middle and normal now, so the pin can go with the face later.
        const face = faceOf(formatRef(hit.ref));
        const middle = face === null ? null : handle.faceCentroid(face);
        const normal = face === null ? null : handle.faceNormal(face);
        onPick({
          ref: formatRef(hit.ref),
          point: [hit.point.x, hit.point.y, hit.point.z],
          camera: handle.cameraView(),
          ...(middle === null ? {} : { origin: [middle.x, middle.y, middle.z] }),
          ...(normal === null ? {} : { normal: [normal.x, normal.y, normal.z] }),
        });
      }}
    >
      <p className="comment-pick__hint">
        {missed
          ? 'That was beside the model. Click on the model itself, or Escape to stop.'
          : 'Click the spot on the model. Escape to stop.'}
      </p>
    </div>,
    host,
  );
}

/** Numbered pins where open comments were written, following the view as it turns. */
function Pins({
  comments,
  viewportRef,
  focused,
  onPick,
}: {
  comments: CommentsState;
  viewportRef: RefObject<ViewportHandle | null>;
  focused: string | null;
  onPick: (comment: Comment) => void;
}) {
  const [, setFrame] = useState(0);
  useEffect(() => {
    let id = 0;
    const tick = () => {
      setFrame((n) => (n + 1) % 1_000_000);
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, []);
  const handle = viewportRef.current;
  const host = stage();
  const canvas = document.querySelector<HTMLCanvasElement>('canvas.viewport');
  if (handle === null || host === null || canvas === null) return null;
  // `project` answers in canvas pixels; the pins sit in the stage, which may start elsewhere.
  const offset = canvas.getBoundingClientRect();
  const frame = host.getBoundingClientRect();
  const dx = offset.left - frame.left;
  const dy = offset.top - frame.top;
  return createPortal(
    <div className="comment-pins" aria-hidden="true">
      {comments.threads.map(({ root }, index) => {
        const where = root.resolved === true ? null : placed(root, handle);
        if (where === null || where.state === 'gone') return null;
        const [x, y, z] = where.point;
        const at = handle.project(x, y, z);
        if (at === null) return null;
        return (
          <button
            className="comment-pin"
            data-moved={where.state === 'moved' ? '' : undefined}
            data-focused={focused === root.id ? '' : undefined}
            key={root.id}
            onClick={() => onPick(root)}
            style={{ left: at.x + dx, top: at.y + dy }}
            tabIndex={-1}
            type="button"
          >
            {index + 1}
          </button>
        );
      })}
    </div>,
    host,
  );
}

/** A line under a comment whose spot changed or went, checked as the model changes. */
function PlaceNote({
  comment,
  viewportRef,
}: {
  comment: Comment;
  viewportRef: RefObject<ViewportHandle | null>;
}) {
  const [state, setState] = useState<string | null>(null);
  useEffect(() => {
    const check = () => setState(placed(comment, viewportRef.current)?.state ?? null);
    check();
    const id = window.setInterval(check, 1000);
    return () => window.clearInterval(id);
  }, [comment, viewportRef]);
  const note = state === null ? undefined : PLACE_NOTE[state];
  return note === undefined ? null : (
    <small className="comment__place" data-place={state}>
      {note}
    </small>
  );
}

/** A panel of its own, or, docked, just what is in it. */
function Docked({
  docked,
  onClose,
  children,
}: {
  docked: boolean;
  onClose: (() => void) | undefined;
  children: ReactNode;
}) {
  if (docked) return <>{children}</>;
  return (
    <InspectionPanel label="Comments" onClose={onClose ?? (() => {})} title="Comments">
      {children}
    </InspectionPanel>
  );
}
