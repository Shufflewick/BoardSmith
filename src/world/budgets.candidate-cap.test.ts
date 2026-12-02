import { describe, it, expect } from 'vitest';
import { worldBudgets } from './budgets.js';
import { MAX_FLAT_CHOICE_CANDIDATES } from '../engine/element/action-metadata.js';

describe('R2: the engine cap is the safety net above the panel threshold', () => {
  it('ships a default well above the panel threshold', () => {
    expect(worldBudgets().maxCandidatesPerSelection).toBeGreaterThan(MAX_FLAT_CHOICE_CANDIDATES);
  });

  it('lets a host raise it', () => {
    expect(worldBudgets({ maxCandidatesPerSelection: 400 }).maxCandidatesPerSelection).toBe(400);
  });

  it('refuses a host that sets it at or below the panel threshold', () => {
    expect(() => worldBudgets({ maxCandidatesPerSelection: MAX_FLAT_CHOICE_CANDIDATES }))
      .toThrow(/maxCandidatesPerSelection/);
    expect(() => worldBudgets({ maxCandidatesPerSelection: 10 }))
      .toThrow(new RegExp(String(MAX_FLAT_CHOICE_CANDIDATES)));
  });

  it('says why, in a sentence a host can act on', () => {
    expect(() => worldBudgets({ maxCandidatesPerSelection: 4 }))
      .toThrow(/board/i);
  });
});
