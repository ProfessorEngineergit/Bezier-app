/** What the viewer shows when no shared model is open: what this page is, and the way to Bezier. */

import { GET_BEZIER } from './viewer.js';

export function ViewerHome() {
  return (
    <section aria-label="Bezier viewer" className="viewer-home">
      <h1>A model shared with you</h1>
      <p>
        A link to a Bezier project opens here, to look at it and comment. To draw your own and work
        on projects together, get Bezier: it is free.
      </p>
      <div className="viewer-home__actions">
        <a className="library__action library__action--primary" href={GET_BEZIER}>
          Get Bezier
        </a>
      </div>
    </section>
  );
}
