/**
 * What the beta channel adds, for Settings and the docs: the parts that reach a server beyond
 * sharing a project. Promote one to stable by removing it here and its gate where it is checked
 * (`reaches`).
 */

import type { Gate } from '@bezier/lessons';

export interface ChannelFeature {
  id: string;
  name: string;
  /** One-sentence description for someone choosing a channel. */
  summary: string;
  gate: Gate;
}

export const CHANNEL_FEATURES: readonly ChannelFeature[] = [
  {
    id: 'community',
    name: 'Community',
    summary: 'Lessons, plugins and the leaderboard of a community store, with one switch.',
    gate: 'beta',
  },
  {
    id: 'plugins',
    name: 'Plugins',
    summary: 'Code other people wrote, run in a sandbox beside your model.',
    gate: 'beta',
  },
  {
    id: 'wiki-editing',
    name: 'Writing in the wiki',
    summary: 'Write and change articles, with every version kept, in a store you choose.',
    gate: 'beta',
  },
  {
    id: 'self-hosting',
    name: 'Your own servers',
    summary: 'Run the sync server or a community store yourself and point Bezier at it.',
    gate: 'beta',
  },
];
