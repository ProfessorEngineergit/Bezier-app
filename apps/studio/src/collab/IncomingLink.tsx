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
import { useCollab } from './CollabProvider.js';
import { links } from './collab-store.js';
import type { SharedLibrary } from './SharedVault.js';
import { download, type LocalProjects } from './shared-projects.js';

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

/**
 * Calls `listener` with each link as it arrives (and with any already waiting); returns the
 * unsubscribe. The start page's dialog and the viewer both take links this way.
 */
export function onLink(listener: (text: string, link: ShareLink) => void): () => void {
  const next = () => {
    const text = waiting.shift();
    const link = text === undefined ? null : parseShareLink(text);
    if (text !== undefined && link !== null) listener(text, link);
  };
  listeners.add(next);
  next();
  return () => {
    listeners.delete(next);
  };
}

/**
 * Opens what a link points at into the local projects: joins or opens the vault, keeps what the
 * link allows, and copies its project in. Returns the local id, or null for a link to a whole vault.
 */
export async function takeShared(
  collab: ReturnType<typeof useCollab>,
  text: string,
  link: ShareLink,
  preview: LinkPreview,
  store: () => LocalProjects | null,
  name: string,
  readOnly = link.kind === 'view',
): Promise<{ localId: string; added: boolean } | null> {
  // A link opened as the app starts can come before the projects are read; wait for them.
  let local = store();
  for (let tries = 0; local === null && tries < 100; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    local = store();
  }
  if (local === null) throw new Error('Projects are not available yet.');
  const vault =
    link.kind === 'view' ? await collab.openLink(text) : await collab.joinWithInvite(text, name);
  await collab.keepRights(vault.id, { export: preview.export });
  if (link.project === null) return null;
  return download(
    await collab.liveChannel(vault, link.project),
    await collab.workspace(vault),
    local,
    links,
    { vault: vault.id, project: link.project, readOnly },
  );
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

  useEffect(
    () =>
      onLink((text, link) => {
        setProblem(null);
        setState({ step: 'checking', link, text });
        previewLink(link)
          .then((preview) =>
            setState(
              preview === null ? { step: 'ended', link } : { step: 'ready', link, text, preview },
            ),
          )
          .catch(() => setState({ step: 'ended', link }));
      }),
    [],
  );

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
      const taken = await takeShared(
        collab,
        state.text,
        state.link,
        state.preview,
        library.store,
        name,
      );
      if (taken === null) library.refresh();
      else {
        if (taken.added) library.refresh();
        library.open(taken.localId);
      }
      close();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      setState({ ...state, step: 'ready' });
    }
  };

  const server = state.link.server.replace(/^https:\/\//, '');
  const shared = server === 'sync.bezier-cad.xyz';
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
            {state.link.kind === 'join' && (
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
          {(state.step === 'ready' || state.step === 'opening') && (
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
