/**
 * The viewer: a link someone shared, opened in a browser (app.bezier-cad.xyz). It shows the model
 * and its comments, and nothing to build with: its own page (`viewer/ViewerApp.tsx`), not the editor.
 * Working on a project is the app's (Get Bezier). Decided once, before the link is taken out of
 * the address (`takeLinkFromAddress`); the desktop app is never the viewer.
 */

import { isTauri } from '@tauri-apps/api/core';

let viewer = false;

/** The build served at app.bezier-cad.xyz is only the viewer, with a link or without. */
const WEB_VIEWER =
  (import.meta as ImportMeta & { env?: { VITE_WEB_VIEWER?: string } }).env?.VITE_WEB_VIEWER === '1';

/** Marks the page as the viewer: the web build, or a browser opened with a shared link. */
export function markViewer(): void {
  viewer = !isTauri() && (WEB_VIEWER || /[#&](join|view)=/.test(window.location.hash));
  if (!viewer) return;
  document.documentElement.dataset.viewer = '';
  try {
    // Nib does not introduce himself to someone who came to look at one model.
    if (localStorage.getItem('bezier.nib') === null)
      localStorage.setItem('bezier.nib', JSON.stringify({ met: true, guides: [] }));
  } catch {
    // Without storage he may say hello; nothing breaks.
  }
}

/** Whether this page is the viewer. */
export function isViewer(): boolean {
  return viewer;
}

/** Where Bezier is downloaded. */
export const GET_BEZIER = 'https://bezier-cad.xyz/download/';

/** The same link for the desktop app (`link.rs`). */
export function appLink(link: string): string {
  const hash = link.indexOf('#');
  return hash < 0 ? 'bezier://open' : `bezier://open${link.slice(hash)}`;
}
