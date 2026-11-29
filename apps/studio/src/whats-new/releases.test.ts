import { describe, expect, it } from 'vitest';
import { compareVersions, RELEASES, releasesSince } from './releases.js';

describe("what's new after an update", () => {
  it('compares versions by number, not by text', () => {
    expect(compareVersions('1.10.0', '1.9.0')).toBe(1);
    expect(compareVersions('1.5.0', '1.5.0')).toBe(0);
    expect(compareVersions('1.0.2', '1.5.0')).toBe(-1);
    expect(compareVersions('1.5.0-beta.1', '1.5.0')).toBe(0);
  });

  it('shows 1.5 to someone coming from 1.0.2, once', () => {
    expect(releasesSince('1.0.2', '1.5.0').map((r) => r.version)).toEqual(['1.5.0']);
    expect(releasesSince('1.5.0', '1.5.0')).toEqual([]);
  });

  it('shows nothing for a fix release without notes', () => {
    expect(releasesSince('1.5.0', '1.5.1')).toEqual([]);
  });

  it('never shows a release newer than the app', () => {
    expect(releasesSince('1.0.2', '1.0.3')).toEqual([]);
  });

  it('points every arrow inside its picture', () => {
    for (const release of RELEASES) {
      for (const thing of release.things) {
        if (thing.point === undefined) continue;
        expect(thing.point.x).toBeGreaterThan(0);
        expect(thing.point.x).toBeLessThan(100);
        expect(thing.point.y).toBeGreaterThan(0);
        expect(thing.point.y).toBeLessThan(100);
      }
    }
  });
});
