/**
 * A link someone sent, arriving in the address (the browser app, from the page on bezier-cad.xyz)
 * or from the system (the desktop app, `bezier://open#…`). The secret is taken out of the address
 * at once. The dialog says who shares what, as the link's note has it, and opens the project:
 * to look and comment without an account, or to work on it after one name.
 */

import { type LinkPreview, parseShareLink, previewLink, type ShareLink } from '@bezier/sync';
import { useEffect, useState } from 'react';
import { LibraryDialog } from '../LibraryDialogs.js';
import { Group, Row } from '../PrefsControls.js';
import { appLink, GET_BEZIER, isViewer } from '../viewer.js';
import { useCollab } from './CollabProvider.js';
import { links } from './collab-store.js';
import type { SharedLibrary } from './SharedVault.js';
import { download } from './shared-projects.js';

/** Links waiting to be opened; the desktop app's deep link handler adds to it too. */
const waiting: string[] = [];
const listeners = new Set<() => void>();

/** Hands a link to the open window (`bezier://` from the system, or the address on load). */
export function receiveLink(text: string): void {
  if (parseShareLink(text) === null) return;
  waiting.push(text);
  for (const listener of listeners) listener();
}

/**
 * Takes a link out of the address before anything else runs (`main.tsx`), so the secret does not
 * stay in the address bar, the history or a screenshot. It waits until the start page asks.
 */
export function takeLinkFromAddress(): void {
  // Links the desktop app hands over (`link.rs`), and any that came before this ran.
  const shell = window as {
    __bezierReceiveLink?: (link: string) => void;
    __bezierLinks?: string[];
  };
  shell.__bezierReceiveLink = receiveLink;
  for (const link of shell.__bezierLinks?.splice(0) ?? []) receiveLink(link);
  const { hash, href } = window.location;
  if (!/[#&](join|view)=/.test(hash)) return;
  window.history.replaceState(null, '', href.slice(0, href.indexOf('#')));
  receiveLink(href);
}

type State =
  | { step: 'checking'; link: ShareLink; text: string }
  | { step: 'ended'; link: ShareLink }
  | { step: 'ready'; link: ShareLink; text: string; preview: LinkPreview }
  | { step: 'opening'; link: ShareLink; text: string; preview: LinkPreview };

export function IncomingLink({ library }: { library: Omit<SharedLibrary, 'documents'> }) {
  const collab = useCollab();
  const [state, setState] = useState<State | null>(null);
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const next = () => {
      const text = waiting.shift();
      const link = text === undefined ? null : parseShareLink(text);
      if (text === undefined || link === null) return;
      setProblem(null);
      setState({ step: 'checking', link, text });
      previewLink(link)
        .then((preview) =>
          setState(
            preview === null ? { step: 'ended', link } : { step: 'ready', link, text, preview },
          ),
        )
        .catch(() => setState({ step: 'ended', link }));
    };
    listeners.add(next);
    next();
    return () => {
      listeners.delete(next);
    };
  }, []);

  useEffect(() => {
    if (name === '' && collab.config.name !== '') setName(collab.config.name);
  }, [collab.config.name, name]);

  if (state === null) return null;
  const close = () => setState(null);
  const preview = 'preview' in state ? state.preview : null;
  const who = preview?.from ?? null;
  const what = preview?.project ?? null;
  const title =
    state.step === 'ended'
      ? 'This link has ended'
      : state.link.kind === 'join'
        ? `${who ?? 'Someone'} invites you to “${what ?? 'a project'}”`
        : `${who ?? 'Someone'} shares “${what ?? 'a project'}” with you`;

  const open = async () => {
    if (state.step !== 'ready') return;
    setState({ ...state, step: 'opening' });
    setProblem(null);
    try {
      // A link opened as the app starts can come before the projects are read; wait for them.
      let store = library.store();
      for (let tries = 0; store === null && tries < 100; tries++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        store = library.store();
      }
      if (store === null) throw new Error('Projects are not available yet.');
      const vault =
        state.link.kind === 'view'
          ? await collab.openLink(state.text)
          : await collab.joinWithInvite(state.text, name);
      await collab.keepRights(vault.id, { export: state.preview.export });
      if (state.link.project !== null) {
        const { localId, added } = await download(
          await collab.liveChannel(vault, state.link.project),
          await collab.workspace(vault),
          store,
          links,
          { vault: vault.id, project: state.link.project, readOnly: state.link.kind === 'view' },
        );
        if (added) library.refresh();
        library.open(localId);
      } else {
        library.refresh();
      }
      close();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      setState({ ...state, step: 'ready' });
    }
  };

  const server = state.link.server.replace(/^https:\/\//, '');
  const shared = server === 'sync.bezier-cad.xyz';
  // In the browser a link to work on a project leads to the app; the viewer only looks.
  const toApp = isViewer() && state.link.kind === 'join';
  return (
    <LibraryDialog label="A shared project" onClose={close} restoreFocusTo={null} title={title}>
      <div className="collab-share">
        {state.step === 'checking' && <p className="library-dialog__note">Checking the link…</p>}
        {state.step === 'ended' && (
          <p className="library-dialog__note">
            It ran out, was used as often as it may be, or was stopped. Ask whoever sent it for a
            new one.
          </p>
        )}
        {(state.step === 'ready' || state.step === 'opening') && (
          <>
            <p className="library-dialog__note">
              {state.link.kind === 'join' && state.preview.role === 'reader'
                ? 'You can look at it and comment, with your name. Changing it needs an invite to edit.'
                : state.link.kind === 'join'
                  ? 'You can change it, and see the changes of everyone else in it as they are made.'
                  : state.preview.comments
                    ? 'You can look at it and comment. Changing it needs an invite to edit.'
                    : 'You can look at it. Changing it needs an invite to edit.'}{' '}
              {shared
                ? 'It is encrypted on the devices; the server cannot read it.'
                : `It is on a server someone runs themselves, ${server}.`}
            </p>
            {toApp && (
              <p className="library-dialog__note">
                Working on a project together happens in the Bezier app. Open the link there, or get
                Bezier first: it is free.
              </p>
            )}
            {state.link.kind === 'join' && !toApp && (
              <Group label="You">
                <Row label="Your name" note="How the others see you.">
                  <input
                    aria-label="Your name"
                    className="prefs-select collab-field"
                    maxLength={60}
                    onChange={(event) => setName(event.target.value)}
                    value={name}
                  />
                </Row>
              </Group>
            )}
          </>
        )}
        {problem !== null && (
          <p className="collab-problem" role="alert">
            {problem}
          </p>
        )}
        <div className="library-dialog__actions">
          <button onClick={close} type="button">
            {state.step === 'ended' ? 'Close' : 'Not now'}
          </button>
          {toApp && state.step === 'ready' && (
            <>
              <a className="library__action" href={GET_BEZIER} rel="noreferrer" target="_blank">
                Get Bezier
              </a>
              <a className="library__action library__action--primary" href={appLink(state.text)}>
                Open in Bezier
              </a>
            </>
          )}
          {(state.step === 'ready' || state.step === 'opening') && !toApp && (
            <button
              data-testid="open-shared-link"
              disabled={
                state.step === 'opening' || (state.link.kind === 'join' && name.trim() === '')
              }
              onClick={() => void open()}
              type="button"
            >
              {state.step === 'opening' ? 'Opening…' : state.link.kind === 'join' ? 'Join' : 'Open'}
            </button>
          )}
        </div>
      </div>
    </LibraryDialog>
  );
}
