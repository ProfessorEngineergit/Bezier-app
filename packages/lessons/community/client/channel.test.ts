import { describe, expect, it } from 'vitest';
import {
  chosenChannel,
  currentChannel,
  onChannelChange,
  reaches,
  readChannel,
  setChannel,
} from './channel.js';

const memory = (): Storage => {
  const kept = new Map<string, string>();
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => void kept.set(key, value),
  } as Storage;
};

describe('the release channel', () => {
  it('is stable until another is chosen, and stable again when anything else is stored', () => {
    const storage = memory();
    expect(readChannel(storage)).toBe('stable');
    setChannel('beta', storage);
    expect(readChannel(storage)).toBe('beta');
    // The alpha channel is gone; a device left on it is on beta, where those parts are now.
    storage.setItem('bezier.channel', 'alpha');
    expect(readChannel(storage)).toBe('beta');
    storage.setItem('bezier.channel', 'nightly');
    expect(readChannel(storage)).toBe('stable');
    setChannel('stable', storage);
    expect(readChannel(storage)).toBe('stable');
  });

  it('shows beta parts on beta only', () => {
    expect(reaches('stable', 'beta')).toBe(false);
    expect(reaches('beta', 'beta')).toBe(true);
  });

  it('holds the choice in memory when storage refuses it', () => {
    setChannel('beta', null);
    expect(chosenChannel()).toBe('beta');
    expect(currentChannel()).toBe('beta');
    setChannel('stable', null);
    expect(currentChannel()).toBe('stable');
  });

  it('tells whoever is listening, once per switch', () => {
    const storage = memory();
    let told = 0;
    const stop = onChannelChange(() => {
      told += 1;
    });
    setChannel('beta', storage);
    setChannel('stable', storage);
    stop();
    setChannel('beta', storage);
    expect(told).toBe(2);
  });
});
