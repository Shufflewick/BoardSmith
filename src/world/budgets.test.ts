import { describe, expect, it } from 'vitest';
import { worldBudgets } from './budgets.js';

describe('world budgets', () => {
  it('gives every host the same numbers unless it says otherwise', () => {
    const budgets = worldBudgets();
    expect(budgets.maxPlayers).toBe(500);
    expect(budgets.partitionMaxBytes).toBe(512 * 1024);
    expect(budgets.maxUnkeyedPendingPerPlayer).toBe(32);
    expect(budgets.maxKeyedPendingPerPlayer).toBe(64);
    expect(budgets.maxCandidatesPerSelection).toBe(200);
  });

  it("lets a host widen or narrow what one selection may offer", () => {
    expect(worldBudgets({ maxCandidatesPerSelection: 30 }).maxCandidatesPerSelection).toBe(30);
  });

  it('derives the batch cap as everything one owner may hold at once', () => {
    const budgets = worldBudgets();
    expect(budgets.maxSchedulesPerCommand).toBe(
      budgets.maxUnkeyedPendingPerPlayer + budgets.maxKeyedPendingPerPlayer,
    );
  });

  it('re-derives the batch cap when a holding cap is raised', () => {
    const budgets = worldBudgets({ maxKeyedPendingPerPlayer: 128 });
    expect(budgets.maxSchedulesPerCommand).toBe(32 + 128);
  });

  it('re-derives the world queue ceiling when the seat ceiling moves', () => {
    const budgets = worldBudgets({ maxPlayers: 4 });
    expect(budgets.maxPendingEvents).toBe(4 * 32);
  });

  it('lets a host name a derived budget outright', () => {
    const budgets = worldBudgets({ maxPlayers: 4, maxPendingEvents: 1000 });
    expect(budgets.maxPendingEvents).toBe(1000);
  });

  it.each(
    Object.keys(worldBudgets()).flatMap((field) =>
      [0, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY].map((bad) => [field, bad] as const),
    ),
  )('refuses %s set to %s, naming the field', (field, bad) => {
    expect(() => worldBudgets({ [field]: bad })).toThrow(new RegExp(`\`${field}\``));
  });
});
