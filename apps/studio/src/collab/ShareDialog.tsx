/**
 * Sharing a project: one dialog from the Share button in the title bar or the project's menu on
 * the start page. The first time it asks only for a name and makes the account in the background
 * (share-flow.ts); then it is a link, to edit or to look and comment, ready to copy, with who is
 * in and which links are out below it. A project is shared into a vault of its own, so a link
 * shows this project and nothing else.
 */

import type { Member, VaultHandle } from '@bezier/sync';
import { useEffect, useRef, useState } from 'react';
import type { DocumentInfo } from '../boot.js';
import { LibraryDialog } from '../LibraryDialogs.js';
import { Group, Row, Segmented, Switch } from '../PrefsControls.js';
import { useCollab } from './CollabProvider.js';
import { links } from './collab-store.js';
import {
  DEFAULT_DAYS,
  INVITE_USES,
  LINK_DAYS,
  type LinkAccess,
  type LinkRights,
  makeLink,
  SHARED_SERVER,
  shareOnItsOwn,
  VIEWER_USES,
} from './share-flow.js';
import type { LocalProjects } from './shared-projects.js';
import { VaultPeople } from './VaultPeople.js';

const ACCESS: readonly (readonly [LinkAccess, string])[] = [
  ['edit', 'Can edit'],
  ['view', 'Can view and comment'],
];

export function ShareDialog({
  doc,
  store,
  onShared,
  onClose,
}: {
  doc: Pick<DocumentInfo, 'id' | 'name'>;
  store: () => LocalProjects | null;
  /** The library changed: the project now has the id `localId`. */
  onShared: (localId: string) => void;
  onClose: () => void;
}) {
  const collab = useCollab();
  const [shared, setShared] = useState<{ vault: VaultHandle; project: string } | null>(null);
  const [members, setMembers] = useState<readonly Member[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** Counts links made here, so the list of links out below reads them again. */
  const [made, setMade] = useState(0);

  // A project shared before: find its vault, so the dialog opens on its links and people.
  useEffect(() => {
    let live = true;
    void links.get(doc.id).then((link) => {
      const vault = link === undefined ? undefined : collab.vault(link.vault);
      if (live && link !== undefined && vault !== undefined) {
        setShared({ vault, project: link.project });
      }
    });
    return () => {
      live = false;
    };
  }, [doc.id, collab.vault]);

  const readMembers = async (vault: VaultHandle) =>
    setMembers((await collab.vaultClient().get(vault.id)).members);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once per vault
  useEffect(() => {
    if (shared !== null && collab.connected) void readMembers(shared.vault).catch(() => {});
  }, [shared?.vault.id, collab.connected]);

  const act = async <T,>(work: () => Promise<T>): Promise<T | null> => {
    setBusy(true);
    setProblem(null);
    try {
      return await work();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      return null;
    } finally {
      setBusy(false);
    }
  };

  /** Shares the project if it is not yet; every link needs a vault to point into. */
  const ensureShared = async () => {
    if (shared !== null) return shared;
    const library = store();
    if (library === null) throw new Error('Projects are not available yet.');
    const client = collab.vaultClient();
    const made = await shareOnItsOwn(
      {
        client,
        conn: client.conn,
        workspace: collab.workspace,
        liveChannel: collab.liveChannel,
        library,
        links,
      },
      doc,
      collab.config.name,
    );
    await collab.refresh();
    onShared(made.localId);
    const next = { vault: made.vault, project: made.project };
    setShared(next);
    return next;
  };

  return (
    <LibraryDialog
      label="Share project"
      onClose={onClose}
      restoreFocusTo={null}
      title={`Share “${doc.name}”`}
    >
      <div className="collab-share">
        {problem !== null && (
          <p className="collab-problem" role="alert">
            {problem}
          </p>
        )}
        {!collab.connected ? (
          <FirstTime
            busy={busy}
            onCancel={onClose}
            onStart={(...args) => void act(() => collab.quickStart(...args))}
          />
        ) : (
          <>
            <LinkMaker
              busy={busy}
              make={async (access, days, rights) => {
                const link = await act(async () => {
                  const target = await ensureShared();
                  const client = collab.vaultClient();
                  return makeLink(
                    { client, conn: client.conn },
                    { ...target, name: doc.name },
                    access,
                    days,
                    collab.config.name,
                    rights,
                  );
                });
                if (link !== null) setMade((n) => n + 1);
                return link;
              }}
            />
            {collab.config.backedUp === null && <BackupNudge />}
            {shared !== null && (
              <VaultPeople
                key={`${shared.vault.id}:${made}`}
                makers={false}
                members={members}
                onChanged={() => void readMembers(shared.vault).catch(() => {})}
                vault={shared.vault}
              />
            )}
          </>
        )}
        {collab.connected && (
          <div className="library-dialog__actions">
            <button onClick={onClose} type="button">
              Done
            </button>
          </div>
        )}
      </div>
    </LibraryDialog>
  );
}

/** The one question before the first share: what others see you as. */
function FirstTime({
  busy,
  onStart,
  onCancel,
}: {
  busy: boolean;
  onStart: (name: string, server?: string, enrollment?: string) => void;
  onCancel: () => void;
}) {
  const collab = useCollab();
  const [name, setName] = useState(collab.config.name);
  const [own, setOwn] = useState(false);
  const [server, setServer] = useState('');
  const [code, setCode] = useState('');
  return (
    <form
      className="collab-share__first"
      onSubmit={(event) => {
        event.preventDefault();
        if (own) onStart(name, server, code);
        else onStart(name);
      }}
    >
      <p className="library-dialog__note">
        People you share with see changes as they are made and can work in it at the same time.
        Everything is encrypted on this computer before it leaves.
      </p>
      <Group label="You">
        <Row label="Your name" note="How others in a shared project see you.">
          <input
            aria-label="Your name"
            className="prefs-select collab-field"
            maxLength={60}
            onChange={(event) => setName(event.target.value)}
            placeholder="Johann"
            required
            value={name}
          />
        </Row>
      </Group>
      <details className="collab-share__server" onToggle={(e) => setOwn(e.currentTarget.open)}>
        <summary>Use a server you run</summary>
        <Row label="Server" note={`Instead of ${SHARED_SERVER}, which anyone may use.`}>
          <input
            aria-label="Server address"
            className="prefs-select collab-field"
            onChange={(event) => setServer(event.target.value)}
            placeholder="sync.example.org"
            value={server}
          />
        </Row>
        <Row label="Enrollment code" note="If the server asks for one.">
          <input
            aria-label="Enrollment code"
            className="prefs-select collab-field"
            onChange={(event) => setCode(event.target.value)}
            value={code}
          />
        </Row>
      </details>
      <div className="library-dialog__actions">
        <button onClick={onCancel} type="button">
          Cancel
        </button>
        <button
          disabled={busy || name.trim() === '' || (own && server.trim() === '')}
          type="submit"
        >
          {busy ? 'Getting ready…' : 'Continue'}
        </button>
      </div>
    </form>
  );
}

/** What the link allows and for how long, and the link once it is made. */
function LinkMaker({
  busy,
  make,
}: {
  busy: boolean;
  make: (
    access: LinkAccess,
    days: number,
    rights: LinkRights,
  ) => Promise<{ link: string; expiresAt: string } | null>;
}) {
  const [access, setAccess] = useState<LinkAccess>('edit');
  // Looking: by name by default, so each person can be removed alone; export allowed.
  const [rights, setRights] = useState<LinkRights>({ people: true, export: true });
  const [days, setDays] = useState(DEFAULT_DAYS.edit);
  const [made, setMade] = useState<{ link: string; expiresAt: string; access: LinkAccess } | null>(
    null,
  );
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLInputElement | null>(null);

  const copy = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      // Clipboard refused (some webviews): the link stays selected to copy by hand.
      field.current?.select();
    }
  };

  const ends = (iso: string) =>
    new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });
  const explain =
    access === 'edit'
      ? `Up to ${INVITE_USES} people can join with it and change the model. Each is listed below and can be removed.`
      : rights.people
        ? `Up to ${VIEWER_USES} people can open it, each with a name. They can look and comment, change nothing, and each can be removed below.`
        : 'Anyone with it can look and comment, without a name, and change nothing. Stopping the link stops it for all of them.';
  const reset = () => {
    setMade(null);
    setCopied(false);
  };

  return (
    <Group label="Link" note={explain}>
      <Row label="Whoever has the link">
        <Segmented
          name="link-access"
          onChange={(next) => {
            setAccess(next);
            setDays(DEFAULT_DAYS[next]);
            setMade(null);
            setCopied(false);
          }}
          options={ACCESS}
          value={access}
        />
      </Row>
      {access === 'view' && (
        <>
          <Row label="Who can open it">
            <Segmented
              name="link-people"
              onChange={(next) => {
                setRights({ ...rights, people: next === 'people' });
                reset();
              }}
              options={[
                ['people', 'Only people I let in'],
                ['anyone', 'Anyone with the link'],
              ]}
              value={rights.people ? 'people' : 'anyone'}
            />
          </Row>
          <Row
            label="May export the model"
            note="Bezier hides Export for them. A courtesy, not a lock: whoever can see a model could still copy it."
          >
            <Switch
              checked={rights.export}
              label="May export the model"
              onChange={(next) => {
                setRights({ ...rights, export: next });
                reset();
              }}
            />
          </Row>
        </>
      )}
      <Row label="Ends after">
        <select
          aria-label="Ends after"
          className="prefs-select"
          onChange={(event) => {
            setDays(Number(event.target.value));
            setMade(null);
            setCopied(false);
          }}
          value={days}
        >
          {LINK_DAYS[access].map((d) => (
            <option key={d} value={d}>
              {d === 1 ? 'a day' : `${d} days`}
            </option>
          ))}
        </select>
      </Row>
      {made === null ? (
        <Row label="">
          <button
            className="prefs-button prefs-button--primary"
            data-testid="make-share-link"
            disabled={busy}
            onClick={() =>
              void make(access, days, rights).then((next) => {
                if (next === null) return;
                setMade({ ...next, access });
                void copy(next.link);
              })
            }
            type="button"
          >
            {busy ? 'Making the link…' : 'Copy link'}
          </button>
        </Row>
      ) : (
        <Row
          label={copied ? 'Copied' : 'Link'}
          note={`Works until ${ends(made.expiresAt)}, or until you stop it below.`}
        >
          <span className="collab-inline">
            <input
              aria-label="Share link"
              className="prefs-select collab-field collab-field--wide"
              data-testid="share-link"
              onFocus={(event) => event.currentTarget.select()}
              readOnly
              ref={field}
              value={made.link}
            />
            <button className="prefs-button" onClick={() => void copy(made.link)} type="button">
              Copy
            </button>
          </span>
        </Row>
      )}
    </Group>
  );
}

/** Once, while the account lives only on this device: one row, not a section. */
function BackupNudge() {
  const collab = useCollab();
  const [passphrase, setPassphrase] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div className="collab-share__backup">
      <Row
        label="Save a backup of your account"
        note="It lives on this computer only; with a backup you can use it on another."
      >
        <span className="collab-inline">
          <input
            aria-label="Backup passphrase"
            autoComplete="new-password"
            className="prefs-select collab-field"
            minLength={10}
            onChange={(event) => setPassphrase(event.target.value)}
            placeholder="Passphrase, 10 characters or more"
            type="password"
            value={passphrase}
          />
          <button
            className="prefs-button"
            disabled={passphrase.length < 10}
            onClick={() =>
              void collab
                .backup(passphrase)
                .then(() => setProblem(null))
                .catch((error: unknown) =>
                  setProblem(error instanceof Error ? error.message : String(error)),
                )
            }
            type="button"
          >
            Save
          </button>
        </span>
      </Row>
      {problem !== null && (
        <p className="collab-problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
