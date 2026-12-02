// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  announceTurnChange,
  announceGameOver,
  describePlaying,
} from '../composables/liveRegionAnnouncer.js';

describe('announceTurnChange', () => {
  it('returns "Your move", the words the players panel prints, when isMyTurn becomes true', () => {
    expect(announceTurnChange(true)).toBe('Your move');
  });

  it('returns empty string when isMyTurn becomes false (turn passed)', () => {
    expect(announceTurnChange(false)).toBe('');
  });
});

describe('announceGameOver', () => {
  it('includes the winner name in the announcement', () => {
    expect(announceGameOver(['Alice'])).toBe('Game over — Alice wins');
  });

  it('includes multiple winner names', () => {
    expect(announceGameOver(['Alice', 'Bob'])).toBe('Game over — Alice and Bob win');
  });

  it('announces game over without a winner name when there are none', () => {
    expect(announceGameOver([])).toBe('Game over');
  });
});

describe('announceGameOver — draw vs unknown (D10)', () => {
  it('announces "Draw" for a genuine draw (winners=[], isDraw=true)', () => {
    expect(announceGameOver([], true)).toContain('Draw');
    expect(announceGameOver([], true)).not.toBe('Game over');
  });

  it('still announces "Game over" (not "Draw") when winner data is unavailable (isDraw=false)', () => {
    expect(announceGameOver([], false)).toBe('Game over');
  });
});

describe('describePlaying', () => {
  it('names one acting player', () => {
    expect(describePlaying(['Bob'])).toBe('Bob is playing');
  });

  it('names every acting player, not only the first', () => {
    expect(describePlaying(['Carol', 'Dave'])).toBe('Carol and Dave are playing');
    expect(describePlaying(['Bob', 'Carol', 'Dave'])).toBe('Bob, Carol and Dave are playing');
  });

  it('returns empty string when nobody else is acting', () => {
    expect(describePlaying([])).toBe('');
  });
});

describe('mount-time invariant', () => {
  it('produces no announcement for the default isMyTurn=false state at mount', () => {
    expect(announceTurnChange(false)).toBe('');
  });
});
