/**
 * The viewer at app.bezier-cad.xyz: a model someone shared, its comments, Export when the link
 * allows it, and the way to Bezier. Its own page, not the app with parts hidden: nothing here
 * builds or changes the model, so it starts the geometry engine and the view, and none of the
 * editor. The desktop app is never the viewer (`viewer.ts`).
 */

import { previewLink } from '@bezier/sync';
import { CommentIcon, ExportIcon } from '@bezier/ui';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { finishLoading } from '../boot-loader.js';
import { useCollab } from '../collab/CollabProvider.js';
import { CommentsPanel } from '../collab/Comments.js';
import { onLink, takeShared } from '../collab/IncomingLink.js';
import { useCollabProject } from '../collab/use-collab-project.js';
import { useComments } from '../collab/use-comments.js';
import { ExportMenu } from '../ExportMenu.js';
import { Session, type SessionDeps, type SessionView } from '../session.js';
import { bootOnce } from '../use-bootstrap.js';
import { useExport } from '../use-export.js';
import { useTasks } from '../use-tasks.js';
import { ViewCube } from '../ViewCube.js';
import { ViewerHome } from '../ViewerHome.js';
import { Viewport, type ViewportHandle } from '../Viewport.js';
import { GET_BEZIER } from '../viewer.js';
import { type Incoming, ViewerLink } from './ViewerLink.js';
import './viewer-app.css';

const NOTHING: readonly never[] = [];

export function ViewerApp() {
  const collab = useCollab();
  const tasks = useTasks();
  const viewportRef = useRef<ViewportHandle | null>(null);
  const sessionRef = useRef<Session | null>(null);
  const depsRef = useRef<SessionDeps | null>(null);
  const [view, setView] = useState<SessionView | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [incoming, setIncoming] = useState<Incoming | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [yourName, setYourName] = useState('');
  const [opening, setOpening] = useState<string | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [from, setFrom] = useState<string | null>(null);
  /** Frames the model once it is drawn; the hint goes after the first drag. */
  const [fit, setFit] = useState(0);
  const [moved, setMoved] = useState(false);
  const sheet = useSheet();

  // The viewer is Bezier's dark room, whatever the visitor's system is set to: the model is the
  // light in it. Set before the first paint, so the view cube and canvas draw dark from the start.
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = 'dark';
  }, []);

  useEffect(() => {
    bootOnce()
      .then((booted) => {
        depsRef.current = booted.deps;
        booted.deps.camera = () => viewportRef.current?.cameraView();
      })
      .catch((error: unknown) => setFatal(error instanceof Error ? error.message : String(error)))
      .finally(finishLoading);
  }, []);

  useEffect(
    () =>
      onLink((text, link) => {
        setProblem(null);
        setIncoming({ step: 'checking', link, text });
        previewLink(link)
          .then((preview) =>
            setIncoming(
              preview === null ? { step: 'ended', link } : { step: 'ready', link, text, preview },
            ),
          )
          .catch(() => setIncoming({ step: 'ended', link }));
      }),
    [],
  );

  /** Opens a local copy of a shared project and builds it for the view. */
  const show = useCallback(async (localId: string) => {
    let deps = depsRef.current;
    for (let tries = 0; deps === null && tries < 300; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      deps = depsRef.current;
    }
    if (deps === null) throw new Error('The geometry engine did not start.');
    const session = await Session.open(localId, deps);
    const built = await session.rebuild();
    sessionRef.current = session;
    setSessionId(localId);
    setView(built);
    // Two frames: one for the geometry to reach the scene, one to draw it; then frame it.
    requestAnimationFrame(() => requestAnimationFrame(() => setFit((n) => n + 1)));
  }, []);

  const open = async () => {
    if (incoming?.step !== 'ready') return;
    const { preview } = incoming;
    setIncoming({ ...incoming, step: 'opening' });
    setProblem(null);
    try {
      const taken = await takeShared(
        collab,
        incoming.text,
        incoming.link,
        preview,
        () => depsRef.current?.store ?? null,
        yourName.trim(),
        // The viewer only looks, whatever the link would allow in the app.
        true,
      );
      if (taken === null) throw new Error('This link is to a whole folder; open it in Bezier.');
      setIncoming(null);
      setFrom(preview.from ?? null);
      setOpening(preview.project ?? 'the model');
      await show(taken.localId);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      setIncoming({ ...incoming, step: 'ready' });
    } finally {
      setOpening(null);
    }
  };

  // Arriving: the camera stands back from the framed model, then glides in to leave it room
  // around it, rather than touching the edges.
  useEffect(() => {
    if (fit === 0) return;
    const id = requestAnimationFrame(() => {
      const handle = viewportRef.current;
      if (handle === null) return;
      const framed = handle.cameraView();
      const back = (k: number) => ({
        ...framed,
        position: framed.position.map(
          (p, i) => (framed.target[i] ?? 0) + (p - (framed.target[i] ?? 0)) * k,
        ) as unknown as typeof framed.position,
        zoom: framed.zoom / k,
      });
      const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
      // On a phone the canvas runs far above the screen (under the comments' share of it), so the
      // framing is for a taller picture than the one seen: stand further back.
      const room = matchMedia('(max-width: 760px)').matches ? 1.9 : 1.4;
      if (!calm) handle.showCameraView(back(room * 1.4), false);
      handle.showCameraView(back(room), !calm);
    });
    return () => cancelAnimationFrame(id);
  }, [fit]);

  // Changes made in the app arrive while it is open; the viewer only ever shows them.
  useCollabProject({
    sessionId,
    sessionRef,
    depsRef,
    tasks,
    run: async (change) => {
      const session = sessionRef.current;
      if (session !== null) setView(await change(session));
    },
    open: (id) => void show(id),
  });

  const comments = useComments();
  const exportModel = useExport({ sessionRef, tasks });
  const shared = collab.openProject;
  const mayExport = shared !== null && collab.mayExport(shared.vault);
  const name = view?.document.meta.name ?? null;
  // Only work that runs (an export); "View only" and the like are the app's to say.
  const running = tasks.tasks[0]?.label ?? null;

  return (
    <div
      className="viewer"
      data-moved={moved ? '' : undefined}
      data-state={view === null ? 'home' : 'model'}
    >
      {view !== null && (
        // biome-ignore lint/a11y/noStaticElementInteractions: the hint only listens for the first drag
        <div className="stage viewer-stage" onPointerDown={() => setMoved(true)}>
          <Viewport
            {...(sessionId === null ? {} : { documentId: sessionId })}
            fitSignal={fit}
            geometry={view.display}
            bodies={view.bodies}
            handleRef={viewportRef}
            onPick={() => undefined}
            onSelectBody={() => undefined}
            picking="face"
            selected={NOTHING}
          />
        </div>
      )}
      {/* Outside the stage, whose right edge fades out under the comments. */}
      {view !== null && <ViewCube animate handleRef={viewportRef} />}

      <header className="viewer-top">
        <div className="viewer-glass viewer-title">
          <a className="viewer-title__brand" href="https://bezier-cad.xyz/" aria-label="Bezier">
            <img alt="" height="20" src="/brand/bezier-dark.png" width="20" />
            {name === null && <span>bezier</span>}
          </a>
          {name !== null && (
            <p className="viewer-title__name">
              <b>{name}</b>
              {from !== null && (
                <span className="viewer-title__from">
                  <i aria-hidden="true">{from.slice(0, 1).toUpperCase()}</i>
                  {from}
                </span>
              )}
            </p>
          )}
        </div>
        <div className="viewer-top__end">
          {view !== null && (
            <span className="viewer-anchor">
              <button
                aria-expanded={exportOpen}
                className="viewer-pill viewer-glass"
                onClick={() => setExportOpen((o) => !o)}
                type="button"
              >
                <ExportIcon />
                Export
              </button>
              {exportOpen && (
                <div className="menu__anchor menu__anchor--right">
                  {mayExport ? (
                    <ExportMenu
                      onClose={() => setExportOpen(false)}
                      onPick={(format) => {
                        setExportOpen(false);
                        void exportModel(format);
                      }}
                    />
                  ) : (
                    <div className="menu export-refused" role="status">
                      <p>Whoever shared this project has not allowed exporting it.</p>
                      <button
                        className="prefs-button"
                        onClick={() => setExportOpen(false)}
                        type="button"
                      >
                        Close
                      </button>
                    </div>
                  )}
                </div>
              )}
            </span>
          )}
          <a
            className="viewer-pill viewer-get"
            data-testid="get-bezier"
            href={GET_BEZIER}
            rel="noreferrer"
            target="_blank"
          >
            Get Bezier
            <small>Free and OSS</small>
          </a>
        </div>
      </header>

      {incoming !== null && (
        <ViewerLink
          incoming={incoming}
          name={yourName}
          onClose={() => setIncoming(null)}
          onName={setYourName}
          onOpen={() => void open()}
          problem={problem}
        />
      )}
      {view === null && opening === null && <ViewerHome />}
      {opening !== null && (
        <div className="viewer-opening" role="status">
          <span className="viewer-opening__bar" />
          Opening “{opening}”
        </div>
      )}
      {fatal !== null && (
        <p className="viewer-fatal" role="alert">
          This browser could not start the geometry engine: {fatal}
        </p>
      )}

      {view !== null && (
        <>
          <p className="viewer-glass viewer-hint">
            <span>Drag to turn</span>
            <span>Right-drag to pan</span>
            <span>Scroll to zoom</span>
          </p>
          {running !== null && (
            <p className="viewer-glass viewer-status" role="status">
              {running}
            </p>
          )}
          <aside
            aria-label="Comments"
            className="viewer-glass viewer-comments"
            data-sheet={sheet.stop}
            style={sheet.dragging === null ? undefined : { height: sheet.dragging }}
          >
            <Grip sheet={sheet} />
            <h2 className="viewer-comments__title">
              <CommentIcon />
              Comments
              {comments.open > 0 && <span className="comments-count">{comments.open}</span>}
            </h2>
            {comments.available ? (
              <CommentsPanel comments={comments} docked viewportRef={viewportRef} />
            ) : (
              <p className="viewer-comments__quiet">
                {shared === null ? 'Connecting…' : 'Comments are not on for this link.'}
              </p>
            )}
          </aside>
        </>
      )}
    </div>
  );
}

type Stop = 'low' | 'mid' | 'high';
/** Where the comments sheet rests on a phone, as a share of the window's height. */
const STOPS: Record<Stop, number> = { low: 0.12, mid: 0.5, high: 0.86 };

/** The comments sheet on a phone: where it rests, and its height while it is dragged. */
function useSheet() {
  const [stop, setStop] = useState<Stop>('mid');
  const [dragging, setDragging] = useState<number | null>(null);
  return { stop, setStop, dragging, setDragging };
}

/**
 * The bar at the top of the comments sheet on a phone: drag it up or down and it settles at the
 * nearest stop; a tap opens it fully, or brings it back halfway.
 */
function Grip({ sheet }: { sheet: ReturnType<typeof useSheet> }) {
  const from = useRef<{ y: number; height: number; moved: boolean } | null>(null);
  const settle = (height: number) => {
    const share = height / innerHeight;
    const nearest = (Object.keys(STOPS) as Stop[]).reduce((a, b) =>
      Math.abs(STOPS[b] - share) < Math.abs(STOPS[a] - share) ? b : a,
    );
    sheet.setStop(nearest);
    sheet.setDragging(null);
  };
  return (
    <button
      aria-label={sheet.stop === 'high' ? 'Make the comments smaller' : 'Make the comments larger'}
      className="viewer-comments__grip"
      onClick={() => {
        if (from.current?.moved === true) return;
        sheet.setStop(sheet.stop === 'high' ? 'mid' : 'high');
      }}
      onPointerCancel={() => sheet.setDragging(null)}
      onPointerDown={(event) => {
        const box = event.currentTarget.parentElement?.getBoundingClientRect();
        if (box === undefined) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        from.current = { y: event.clientY, height: box.height, moved: false };
      }}
      onPointerMove={(event) => {
        const start = from.current;
        if (start === null || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const dy = event.clientY - start.y;
        if (Math.abs(dy) > 4) start.moved = true;
        if (!start.moved) return;
        const low = STOPS.low * innerHeight;
        const high = STOPS.high * innerHeight;
        sheet.setDragging(Math.min(high, Math.max(low, start.height - dy)));
      }}
      onPointerUp={(event) => {
        const start = from.current;
        if (start?.moved === true) settle(start.height - (event.clientY - start.y));
      }}
      type="button"
    >
      <span />
    </button>
  );
}
