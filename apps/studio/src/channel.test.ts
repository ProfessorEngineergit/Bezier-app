import { describe, expect, it } from 'vitest';
import { CHANNEL_FEATURES } from './channel-features.js';
import { ARTICLES, articlesFor } from './help/index.js';
import { settingsMatching, settingsOf } from './settings-catalog.js';

const ids = (channel: 'stable' | 'beta') => settingsOf(channel).map((s) => s.id);

describe('stable and beta', () => {
  it('shows Collaboration on both, and Community on beta', () => {
    for (const channel of ['stable', 'beta'] as const) {
      expect(ids(channel)).toContain('collaboration');
      expect(ids(channel)).toContain('updates');
    }
    expect(ids('stable')).not.toContain('community');
    expect(ids('beta')).toContain('community');
  });

  it('does not find a beta page by searching on stable', () => {
    expect(settingsMatching(['community'], 'stable')).toEqual([]);
    expect(settingsMatching(['community'], 'beta').map((s) => s.id)).toEqual(['community']);
    expect(settingsMatching(['channel'], 'stable').map((s) => s.id)).toEqual(['updates']);
    expect(settingsMatching(['beta'], 'stable').map((s) => s.id)).toEqual(['updates']);
  });

  it('shows no article about a beta thing on stable, and no link that leads to one', () => {
    const hidden = new Set(ARTICLES.filter((article) => article.gate === 'beta').map((a) => a.id));
    expect(hidden.size).toBeGreaterThan(0);
    const shown = articlesFor('stable');
    expect(shown.some((article) => hidden.has(article.id))).toBe(false);
    for (const article of shown)
      for (const [, id] of article.body.matchAll(/\]\(doc:([a-z0-9-]+)\)/g))
        expect(hidden.has(id ?? ''), `${article.id} links to ${id}`).toBe(false);
    expect(articlesFor('beta')).toBe(ARTICLES);
  });

  it('names what beta adds once, and every name is unique', () => {
    const named = CHANNEL_FEATURES.map((feature) => feature.id);
    expect(new Set(named).size).toBe(named.length);
    expect(named).toEqual(expect.arrayContaining(['community', 'plugins', 'self-hosting']));
  });
});
