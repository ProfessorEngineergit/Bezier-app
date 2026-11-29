/**
 * "Bezier x.y is here": after the app updates, what the new version brings, one thing at a time,
 * each a capture of the app with an arrow to where it is. Shown once per version; the start page
 * opens it again. A new install sees the intro film instead, and this marks the version as seen.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { filmSeen } from '../intro/film.js';
import { useModalIsolation } from '../use-modal-isolation.js';
import { VERSION } from '../version.js';
import { type NewThing, RELEASES, type Release, releasesSince } from './releases.js';
import './whats-new.css';

const SEEN = 'bezier.whats-new.seen';
/** Dispatched to open it again, from the start page. */
export const OPEN_WHATS_NEW = 'bezier:whats-new';

function markSeen(): void {
  try {
    window.localStorage.setItem(SEEN, VERSION);
  } catch {
    // Shown again next time.
  }
}

/** What to show at launch: nothing on a new install or when this version was seen. */
function pending(): readonly Release[] {
  let seen: string | null;
  try {
    seen = window.localStorage.getItem(SEEN);
  } catch {
    return [];
  }
  if (seen !== null) return releasesSince(seen, VERSION);
  // No mark yet: someone who has seen the film had an earlier version, before this window existed.
  if (filmSeen()) return releasesSince('0.0.0', VERSION).slice(0, 1);
  markSeen();
  return [];
}

/** The latest release this build has notes for, for the start page. */
export function latestRelease(): Release | undefined {
  return releasesSince('0.0.0', VERSION)[0];
}

/** "1.5.0" as "1.5", the way the version is spoken. */
export function spokenVersion(version: string): string {
  return version.replace(/\.0$/, '');
}

export function WhatsNew() {
  const [shown, setShown] = useState<readonly Release[]>(pending);
  const close = useCallback(() => {
    markSeen();
    setShown([]);
  }, []);

  useEffect(() => {
    const open = () => {
      const latest = latestRelease();
      if (latest !== undefined) setShown([latest]);
    };
    window.addEventListener(OPEN_WHATS_NEW, open);
    return () => window.removeEventListener(OPEN_WHATS_NEW, open);
  }, []);

  if (shown.length === 0) return null;
  return <Tour onClose={close} releases={shown} />;
}

function Tour({ releases, onClose }: { releases: readonly Release[]; onClose: () => void }) {
  const things = releases.flatMap((release) =>
    release.things.map((thing) => ({ thing, version: release.version })),
  );
  const [at, setAt] = useState(0);
  const card = useRef<HTMLDivElement | null>(null);
  useModalIsolation(card);
  const current = things[at];
  const last = at === things.length - 1;
  const newest = releases[0] ?? RELEASES[0];

  useEffect(() => {
    card.current?.querySelector<HTMLElement>('.whats-new__next')?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      else if (event.key === 'ArrowRight') setAt((i) => Math.min(things.length - 1, i + 1));
      else if (event.key === 'ArrowLeft') setAt((i) => Math.max(0, i - 1));
      else return;
      event.stopPropagation();
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, things.length]);

  if (current === undefined || newest === undefined) return null;
  return (
    <div className="whats-new" role="presentation">
      <div
        aria-label={`What's new in Bezier ${spokenVersion(newest.version)}`}
        aria-modal="true"
        className="whats-new__card"
        ref={card}
        role="dialog"
        tabIndex={-1}
      >
        <header className="whats-new__head">
          <h2>Bezier {spokenVersion(newest.version)} is here.</h2>
          <p>{newest.headline}</p>
        </header>
        <Picture key={current.thing.id} thing={current.thing} />
        <div className="whats-new__words" aria-live="polite">
          <p className="whats-new__count">
            New in {spokenVersion(current.version)} · {at + 1} of {things.length}
          </p>
          <h3>{current.thing.title}</h3>
          <p>{current.thing.text}</p>
          <p className="whats-new__where">
            <span>Where</span>
            {current.thing.where}
          </p>
        </div>
        <footer className="whats-new__foot">
          <div className="whats-new__dots" role="tablist" aria-label="What's new">
            {things.map((item, i) => (
              <button
                aria-label={item.thing.title}
                aria-selected={i === at}
                key={item.thing.id}
                onClick={() => setAt(i)}
                role="tab"
                type="button"
              />
            ))}
          </div>
          <button className="whats-new__skip" onClick={onClose} type="button">
            {last ? 'Close' : 'Skip'}
          </button>
          {at > 0 && (
            <button className="library__action" onClick={() => setAt(at - 1)} type="button">
              Back
            </button>
          )}
          <button
            className="library__action library__action--primary whats-new__next"
            onClick={() => (last ? onClose() : setAt(at + 1))}
            type="button"
          >
            {last ? 'Start using it' : 'Next'}
          </button>
        </footer>
      </div>
    </div>
  );
}

/** Where the arrow starts, as an offset from its tip in pixels of the 1440 × 900 capture. */
const TAIL: Readonly<Record<NonNullable<NewThing['from']>, [number, number]>> = {
  left: [-300, 150],
  right: [300, 150],
  above: [-170, -210],
  below: [-200, 230],
};

/** The capture, with the arrow drawn over it to the place it is about. */
function Picture({ thing }: { thing: NewThing }) {
  const point = thing.point;
  return (
    <figure className="whats-new__picture">
      <img alt={thing.alt} height={900} src={thing.image} width={1440} />
      {point !== undefined && (
        <Arrow from={thing.from ?? 'left'} x={point.x * 14.4} y={point.y * 9} />
      )}
    </figure>
  );
}

function Arrow({ x, y, from }: { x: number; y: number; from: NonNullable<NewThing['from']> }) {
  const [dx, dy] = TAIL[from];
  // Stops short of the tip, so the ring around the place stays clear.
  const length = Math.hypot(dx, dy);
  const gap = 34 / length;
  const end = { x: x + dx * gap, y: y + dy * gap };
  const start = { x: x + dx, y: y + dy };
  // Bowed to one side, the way a hand draws it.
  const bend = { x: x + dx * 0.55 - dy * 0.22, y: y + dy * 0.55 + dx * 0.22 };
  return (
    <svg aria-hidden="true" className="whats-new__arrow" viewBox="0 0 1440 900">
      <defs>
        <marker
          id="whats-new-head"
          markerHeight="7"
          markerUnits="strokeWidth"
          markerWidth="7"
          orient="auto"
          refX="4"
          refY="3.5"
        >
          <path d="M0 0.4 L5 3.5 L0 6.6" />
        </marker>
      </defs>
      <path
        className="whats-new__line"
        d={`M${start.x} ${start.y} Q${bend.x} ${bend.y} ${end.x} ${end.y}`}
        markerEnd="url(#whats-new-head)"
        pathLength={1}
      />
      <circle className="whats-new__ring" cx={x} cy={y} r="22" />
    </svg>
  );
}
