import { describe, expect, it } from 'vitest';
import { defineComponent } from 'vue';
import { checkers } from '../stepped/examples/checkers.js';
import { shove } from '../realtime/shove.test-helper.js';
import { defineUi, definedUi } from './define-ui.js';

const Board = defineComponent({});

describe('defineUi, one call for every kind of game (#2227)', () => {
  it("takes a table game's own move names, and refuses a real-time game's controls", () => {
    const ui = defineUi<typeof checkers>({ board: Board, handles: ['move', 'endTurn'], labels: { move: ({ move }) => (move === 'endTurn' ? 'Stop here' : undefined) } });
    expect(definedUi({ default: ui })).toBe(ui);
    // @ts-expect-error checkers has no move named jump
    defineUi<typeof checkers>({ board: Board, handles: ['jump'] });
    // @ts-expect-error with no board, nothing handles a move
    defineUi<typeof checkers>({ handles: ['move'] });
    // @ts-expect-error a table game's moves come from its rules, not from controls
    defineUi<typeof checkers>({ board: Board, controls: [] });
  });

  it("takes a real-time game's own input and state, and needs its board, controls and input", () => {
    const ui = defineUi<typeof shove>({
      board: Board,
      controls: [{ name: 'push', label: 'Push', keys: ['Space'] }],
      input: (active) => (active.includes('push') ? { push: true } : null),
      seatOut: (seat, current) => (current.pawns[seat - 1]!.y > 0 ? 'Fell' : null),
    });
    expect(definedUi({ default: ui })).toBe(ui);
    // @ts-expect-error a real-time game has no page without its controls and input
    defineUi<typeof shove>({ board: Board });
    // @ts-expect-error shove's input has no jump
    defineUi<typeof shove>({ board: Board, controls: [], input: () => ({ jump: true }) });
  });
});
