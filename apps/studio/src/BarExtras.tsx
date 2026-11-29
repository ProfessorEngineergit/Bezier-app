/**
 * What the editor adds to the title bar before notifications and Export: Comments (in a shared
 * project), Share and Report a problem. In one place so the editor passes one
 * element.
 */

import { ImportIcon, PeopleIcon } from '@bezier/ui';
import { type RefObject, useState } from 'react';
import { useCollab } from './collab/CollabProvider.js';
import { CommentsButton } from './collab/Comments.js';
import { ShareDialog } from './collab/ShareDialog.js';
import type { LocalProjects } from './collab/shared-projects.js';
import { ReportButton } from './report/ReportButton.js';
import type { SessionDeps, SessionView } from './session.js';
import type { ViewportHandle } from './Viewport.js';
import { GET_BEZIER, isViewer } from './viewer.js';

export function BarExtras({
  viewportRef,
  view,
  workspace,
  documentId: docId,
  depsRef,
  dash,
}: {
  viewportRef: RefObject<ViewportHandle | null>;
  view: SessionView | null;
  workspace: string;
  documentId: string;
  depsRef: RefObject<SessionDeps | null>;
  /** Opens a project by id: sharing gives the open project a new one. */
  dash: { openDocument: (id: string) => void };
}) {
  const store = (): LocalProjects | null => depsRef.current?.store ?? null;
  const open = dash.openDocument;
  // The name at the time Share was pressed: sharing reopens the project under its new id, and the
  // dialog stays open while it loads.
  const [sharing, setSharing] = useState<string | null>(null);
  // Someone who may only look at a shared project has nothing to share from it.
  const lookingOnly = useCollab().openProject?.readOnly === true;
  return (
    <>
      {view !== null && <CommentsButton viewportRef={viewportRef} />}
      {view !== null && !lookingOnly && (
        <button
          className="titlebar__export"
          data-testid="share-button"
          onClick={() => setSharing(view.document.meta.name)}
          type="button"
        >
          <PeopleIcon />
          Share
        </button>
      )}
      {isViewer() && (
        <a className="titlebar__export" href={GET_BEZIER} rel="noreferrer" target="_blank">
          <ImportIcon />
          Get Bezier
        </a>
      )}
      <ReportButton handleRef={viewportRef} view={view} workspace={workspace} />
      {sharing !== null && (
        <ShareDialog
          doc={{ id: docId, name: view?.document.meta.name ?? sharing }}
          onClose={() => setSharing(null)}
          onShared={(localId) => {
            if (localId !== docId) open(localId);
          }}
          store={store}
        />
      )}
    </>
  );
}
