/**
 * What a release brings, shown once after the app updates to it (`WhatsNew.tsx`). A release adds
 * one entry at the top; a version without an entry (a fix release) shows nothing.
 *
 * Every picture is a capture of the app (`e2e/tour/whats-new.spec.ts`), at 1440 × 900. `point` is
 * where the arrow ends, in percent of the picture, taken from the element's box in that capture;
 * the app draws the arrow, the picture itself is not changed.
 */

export interface NewThing {
  id: string;
  title: string;
  text: string;
  /** Under /whats-new. */
  image: string;
  alt: string;
  /** Where it is in the app, said in the words of its place. */
  where: string;
  /** The arrow's tip, in percent of the picture; none for a picture that is all of it. */
  point?: { x: number; y: number };
  /** Where the arrow comes from, so it never covers what it points at. */
  from?: 'left' | 'right' | 'above' | 'below';
}

export interface Release {
  version: string;
  /** The line under "Bezier x.y is here." */
  headline: string;
  things: readonly NewThing[];
}

export const RELEASES: readonly Release[] = [
  {
    version: '1.5.0',
    headline: 'Work on one model together, comment on it, and convert any 3D file.',
    things: [
      {
        id: 'share',
        title: 'Share a project',
        text: 'Share makes a link. Whoever opens it is in the project with you and sees every change as it is made. Everything is encrypted on your devices; the server only passes it on.',
        image: '/whats-new/1.5/share.webp',
        alt: 'The Share dialog over a project, with a link made to edit',
        where: 'Share, in the title bar of a project',
        point: { x: 90.6, y: 2.9 },
        from: 'below',
      },
      {
        id: 'comments',
        title: 'Comments on the part',
        text: 'Click a spot on the model and write. The comment stays on that spot when the model changes, and the others see it come in. Answer it, and resolve it when it is done.',
        image: '/whats-new/1.5/comments.webp',
        alt: 'A comment pinned to the model, with an answer below it',
        where: 'Comments, beside Share',
        point: { x: 85.6, y: 2.9 },
        from: 'left',
      },
      {
        id: 'look',
        title: 'Links to look',
        text: 'A link can also let people only look and comment, without an account. Choose whether they may export the model, and how long the link works. Stop it any time.',
        image: '/whats-new/1.5/look.webp',
        alt: 'The Share dialog set to view and comment, with export switched off',
        where: 'Share, Can view and comment',
        point: { x: 62.8, y: 14.1 },
        from: 'left',
      },
      {
        id: 'convert',
        title: 'Convert files',
        text: 'Drop a STEP, IGES, STL, OBJ, PLY, 3MF or glTF file and save it as another. A mesh can come into the project as a real body, to cut and join like one you drew.',
        image: '/whats-new/1.5/convert.webp',
        alt: 'The converter with two files ready to save as GLB',
        where: 'Convert files, in the right rail',
        point: { x: 98.1, y: 82.9 },
        from: 'left',
      },
      {
        id: 'zoom',
        title: 'Closer than before',
        text: 'Zoom stops above the grid instead of diving under it, and on a part it comes right up to the smallest edge, quickly, and back out just as fast.',
        image: '/whats-new/1.5/zoom.webp',
        alt: 'The round edge of the pen holder seen up close, filling the window',
        where: 'Scroll over the model',
      },
    ],
  },
];

/** -1, 0 or 1, comparing x.y.z (a pre-release counts as its release). */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) =>
    v
      .split('-')[0]
      ?.split('.')
      .map((n) => Number(n) || 0) ?? [];
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i += 1) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * The releases to show after updating from `seen` to `now`, newest first: those after `seen` up to
 * and including `now`. Two releases skipped at once show both.
 */
export function releasesSince(seen: string, now: string): readonly Release[] {
  return RELEASES.filter(
    (release) =>
      compareVersions(release.version, seen) > 0 && compareVersions(release.version, now) <= 0,
  );
}
