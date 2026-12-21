import { describe, expect, it } from 'vitest';
import { defineSchema, events, rulesFor, value } from '../index.js';
import { checkers } from '../examples/checkers.js';
import { createTutorialTable } from './tutorial-table.js';

const schema = defineSchema({ total: value<number>(), turn: value<number>() });
const rules = rulesFor(schema, { events: events<{ type: 'added'; amount: number; by: number }>() });
const add = rules
  .move({ label: 'Add', who: (state) => state.turn })
  .choose('amount', ({ state }) => [1, 2, 3].filter((amount) => state.total + amount <= 6))
  .apply(({ draft, seat, picks, emit }) => {
    draft.total += picks.amount;
    emit({ type: 'added', amount: picks.amount, by: seat });
    emit({ type: 'added', amount: picks.amount, by: seat }, { to: [3 - seat] });
    draft.turn = 3 - draft.turn;
  });
const counting = rules.game({
  name: 'Counting',
  players: { min: 2, max: 2 },
  setup: () => ({ total: 0, turn: 1 }),
  moves: { add },
  tutorial: {
    learner: 1,
    steps: [
      { move: 'add', picks: { amount: 2 }, text: 'Add two.' },
      { seat: 2, move: 'add', picks: { amount: 1 }, text: 'Your opponent adds one.' },
      { move: 'add', picks: { amount: 3 }, text: 'Add three to reach six.' },
    ],
  },
});

const total = (table: ReturnType<typeof createTutorialTable>) => (table.shown().view.data as { total: number }).total;

describe('the browser tutorial table of a boardsmith/stepped game', () => {
  it('refuses a move the step does not ask for with the step’s text, and makes no progress', () => {
    const table = createTutorialTable(counting);
    expect(table.play({ move: 'add', picks: { amount: 3 }, step: 0 })).toEqual({ ok: false, reason: 'Add two.' });
    expect(table.shown()).toMatchObject({ text: 'Add two.', done: 0, steps: 3 });
    expect(total(table)).toBe(0);
  });

  it('plays the other seat’s scripted reply after the learner’s step, so the learner is to act again', () => {
    const table = createTutorialTable(counting);
    expect(table.play({ move: 'add', picks: { amount: 2 }, step: 0 })).toEqual({
      ok: true,
      events: [
        { type: 'added', amount: 2, by: 1 },
        { type: 'added', amount: 1, by: 2 },
        { type: 'added', amount: 1, by: 2 },
      ],
    });
    expect(table.shown()).toMatchObject({ text: 'Add three to reach six.', done: 2 });
    expect(total(table)).toBe(3);
    expect(table.shown().view.offers?.moves.map(({ move }) => move)).toEqual(['add']);
  });

  it('offers and undoes the learner’s last step with the scripted reply after it, back to the earlier instruction', () => {
    const table = createTutorialTable(counting);
    expect(table.shown().view.canUndo).toBe(false);
    expect(table.undo({ step: 0 })).toEqual({ ok: false, reason: 'You have made no step of the tutorial yet, so there is nothing to undo.' });
    table.play({ move: 'add', picks: { amount: 2 }, step: 0 });
    expect(table.shown().view.canUndo).toBe(true);
    const { step } = table.shown().view.offers!;
    expect(table.undo({ step })).toEqual({ ok: true });
    expect(table.undo({ step })).toEqual({ ok: false, reason: 'This undo was asked for against an earlier step of the tutorial. Look at the board again.' });
    expect(table.shown()).toMatchObject({ text: 'Add two.', done: 0 });
    expect(total(table)).toBe(0);
    expect(table.play({ move: 'add', picks: { amount: 2 }, step: 0 })).toMatchObject({ ok: true });
    expect(total(table)).toBe(3);
  });

  it('ends once the last step is made, with nothing left to make or undo', () => {
    const table = createTutorialTable(counting);
    table.play({ move: 'add', picks: { amount: 2 }, step: 0 });
    const { step } = table.shown().view.offers!;
    expect(table.play({ move: 'add', picks: { amount: 3 }, step })).toMatchObject({ ok: true });
    expect(table.shown()).toMatchObject({ text: null, done: 3 });
    expect(table.shown().view.offers).toBeUndefined();
    expect(table.undo({ step })).toEqual({ ok: false, reason: 'The tutorial is complete, so its steps can no longer be undone.' });
  });

  it('plays the checkers tutorial: the double jump, then the end of the turn', () => {
    const table = createTutorialTable(checkers);
    expect(table.nextPick({ move: 'move', picks: { piece: 'learner' } })).toMatchObject({ ok: true, next: { name: 'path' } });
    expect(table.play({ move: 'move', picks: { piece: 'learner', path: ['d4', 'b2'] }, step: 0 })).toMatchObject({ ok: true });
    expect(table.shown()).toMatchObject({ text: 'The capture chain is complete. End your turn.', done: 1 });
    expect(table.play({ move: 'endTurn', picks: {}, step: table.shown().view.offers!.step })).toMatchObject({ ok: true });
    expect(table.shown()).toMatchObject({ text: null, done: 2 });
  });
});
