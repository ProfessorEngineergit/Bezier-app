/**
 * The card a shared link opens with in the viewer: who shares what, what can be done with it, and
 * one button. A link to look opens here, and so does an invite to look and comment by name (a
 * reader's, what the Share dialog makes by default). An invite to edit leads to the app first,
 * because working on a project is the app's; it can still be looked at here.
 */

import type { LinkPreview, ShareLink } from '@bezier/sync';
import { appLink, GET_BEZIER } from '../viewer.js';

export type Incoming =
  | { step: 'checking'; link: ShareLink; text: string }
  | { step: 'ended'; link: ShareLink }
  | { step: 'ready' | 'opening'; link: ShareLink; text: string; preview: LinkPreview };

export function ViewerLink({
  incoming,
  name,
  problem,
  onName,
  onOpen,
  onClose,
}: {
  incoming: Incoming;
  name: string;
  problem: string | null;
  onName: (name: string) => void;
  onOpen: () => void;
  onClose: () => void;
}) {
  const preview = 'preview' in incoming ? incoming.preview : null;
  const who = preview?.from ?? 'Someone';
  const what = preview?.project ?? 'a project';
  const join = incoming.link.kind === 'join';
  // An invite to edit offers the app first; a reader's invite is the viewer's own.
  const toApp = join && preview?.role !== 'reader';
  const ready = incoming.step === 'ready' || incoming.step === 'opening';
  const server = incoming.link.server.replace(/^https:\/\//, '');
  const title =
    incoming.step === 'ended'
      ? 'This link has ended'
      : incoming.step === 'checking'
        ? 'Checking the link…'
        : join
          ? `${who} invites you to “${what}”`
          : `${who} shares “${what}” with you`;
  return (
    <div className="viewer-link__scrim">
      <section
        aria-label="A shared project"
        aria-modal="true"
        className="viewer-link viewer-glass"
        role="dialog"
      >
        <h2>{title}</h2>
        {incoming.step === 'ended' && (
          <p>
            It ran out, was used as often as it may be, or was stopped. Ask whoever sent it for a
            new one.
          </p>
        )}
        {preview !== null && (
          <>
            <p>
              {toApp
                ? 'Working on a project together happens in the Bezier app. Open the link there, or get Bezier first: it is free. Here in the browser you can look at it and comment.'
                : join
                  ? 'You can look at it and comment, with your name. Changing it needs an invite to edit.'
                  : preview.comments
                    ? 'You can look at it and comment. Changing it needs an invite to edit.'
                    : 'You can look at it. Changing it needs an invite to edit.'}
            </p>
            <p className="viewer-link__quiet">
              {server === 'sync.bezier-cad.xyz'
                ? 'It is encrypted on the devices; the server cannot read it.'
                : `It is on a server someone runs themselves, ${server}.`}
            </p>
            {join && (
              <label className="viewer-link__name">
                Your name
                <input
                  autoComplete="name"
                  maxLength={60}
                  onChange={(event) => onName(event.target.value)}
                  placeholder="How the others see you"
                  value={name}
                />
              </label>
            )}
          </>
        )}
        {problem !== null && (
          <p className="viewer-link__problem" role="alert">
            {problem}
          </p>
        )}
        <div className="viewer-link__actions">
          <button className="viewer-pill" onClick={onClose} type="button">
            {incoming.step === 'ended' ? 'Close' : 'Not now'}
          </button>
          {toApp && incoming.step === 'ready' && (
            <>
              <a className="viewer-pill" href={GET_BEZIER} rel="noreferrer" target="_blank">
                Get Bezier
              </a>
              <a className="viewer-pill" href={appLink(incoming.text)}>
                Open in Bezier
              </a>
            </>
          )}
          {ready && (
            <button
              className="viewer-pill viewer-get"
              data-testid="open-shared-link"
              disabled={incoming.step === 'opening' || (join && name.trim() === '')}
              onClick={onOpen}
              type="button"
            >
              {incoming.step === 'opening' ? 'Opening…' : toApp ? 'Look at it here' : 'Open'}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
