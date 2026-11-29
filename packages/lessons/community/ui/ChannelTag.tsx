/** A small tag marking beta features. */

import type { Gate } from '../client/channel.js';

const MEANING: Record<Gate, string> = {
  beta: 'New, and still being proved. Part of the beta channel.',
};

export function ChannelTag({ gate }: { gate: Gate }) {
  return (
    <span className="beta-tag" data-gate={gate} title={MEANING[gate]}>
      Beta
    </span>
  );
}
