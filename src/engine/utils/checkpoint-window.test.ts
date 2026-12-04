import { describe, it, expect } from 'vitest';
import {
  checkpointAt,
  checkpointCount,
  type ActionCheckpointWindow,
  type HeadCheckpoint,
  type OlderCheckpoint,
} from './snapshot.js';

const entry = (actionIndex: number): OlderCheckpoint =>
  ({ actionIndex } as unknown as OlderCheckpoint);
const head = (actionIndex: number): HeadCheckpoint =>
  ({ actionIndex } as unknown as HeadCheckpoint);

const window: ActionCheckpointWindow = {
  baseIndex: 5,
  older: [entry(5), entry(6), entry(7)],
  head: head(8),
};

describe('checkpointAt', () => {
  it('returns the checkpoint for every retained index', () => {
    for (let index = 5; index <= 8; index++) {
      expect(checkpointAt(window, index)).toEqual({ checkpoint: { actionIndex: index } });
    }
  });

  it('resolves the index through baseIndex, not raw array position', () => {
    expect(checkpointAt(window, 5).checkpoint).toBe(window.older[0]);
    expect(checkpointAt(window, 8).checkpoint).toBe(window.head);
  });

  it("reports 'pruned' for an index older than the retained window", () => {
    expect(checkpointAt(window, 4)).toEqual({ checkpoint: null, absence: 'pruned' });
    expect(checkpointAt(window, 0)).toEqual({ checkpoint: null, absence: 'pruned' });
  });

  it("reports 'uncaptured' for an index ahead of the window", () => {
    expect(checkpointAt(window, 9)).toEqual({ checkpoint: null, absence: 'uncaptured' });
    expect(checkpointAt(window, 100)).toEqual({ checkpoint: null, absence: 'uncaptured' });
  });

  it("reports 'uncaptured' when there is no window at all", () => {
    expect(checkpointAt(undefined, 0)).toEqual({ checkpoint: null, absence: 'uncaptured' });
  });

  it('distinguishes the two absences at the boundaries of the window', () => {
    expect(checkpointAt(window, 4)).toEqual({ checkpoint: null, absence: 'pruned' });
    expect(checkpointAt(window, 5).checkpoint).not.toBeNull();
    expect(checkpointAt(window, 8).checkpoint).not.toBeNull();
    expect(checkpointAt(window, 9)).toEqual({ checkpoint: null, absence: 'uncaptured' });
  });

  it('handles a window that starts at action 0', () => {
    const fromStart: ActionCheckpointWindow = { baseIndex: 0, older: [entry(0)], head: head(1) };
    expect(checkpointAt(fromStart, 0).checkpoint).toBe(fromStart.older[0]);
    expect(checkpointAt(fromStart, 2)).toEqual({ checkpoint: null, absence: 'uncaptured' });
  });

  it('does not mutate the window it reads', () => {
    const snapshot = JSON.parse(JSON.stringify(window));
    checkpointAt(window, 6);
    checkpointAt(window, 99);
    expect(JSON.parse(JSON.stringify(window))).toEqual(snapshot);
  });
});

describe('checkpointCount', () => {
  it('counts the retained entries', () => {
    expect(checkpointCount(window)).toBe(4);
  });

  it('is 0 for an absent window', () => {
    expect(checkpointCount(undefined)).toBe(0);
  });

  it('counts only what is retained, not the actions the window skipped past', () => {
    expect(checkpointCount({ baseIndex: 7, older: [], head: head(7) })).toBe(1);
  });
});
