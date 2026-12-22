import { describe, expect, it } from 'vitest';
import type { GameRules } from '../../stepped/index.js';
import { notes, WANDERERS } from '../../stepped/examples/notes.js';
import { createDevTable } from './stepped-dev-table.js';
import { seatPage } from './seat-page.js';

describe("a dev page's seat", () => {
  it("plays a world's seat while the world holds it, and watches it with no move once the table travels back before it arrived", () => {
    const table = createDevTable(notes as unknown as GameRules<unknown>, { seats: WANDERERS, seed: 'dev', carried: null, bots: [] });
    table.presence(1, 'arrive', 0);
    const playing = seatPage(table.shown(), 1);
    expect(playing.viewer).toBe(1);
    expect(playing.frame!.view.offers?.moves.length).toBeGreaterThan(0);
    table.travel(0);
    const watching = seatPage(table.shown(), 1);
    expect(watching.viewer).toBe('spectator');
    expect(Object.keys(watching.frame!.view)).toEqual(['data', 'derived']);
  });
});
