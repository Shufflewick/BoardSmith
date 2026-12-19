import { describe, expect, it } from 'vitest';
import { defineSchema, followTutorial, rulesFor, startTutorial, value, type State, type Tutorial } from './index.js';
import { checkers } from './examples/checkers.js';
import { playTutorial } from './testing.js';

const schema = defineSchema({ total: value<number>() });
const rules = rulesFor(schema);
const add = rules
  .move({ label: 'Add', who: () => 1 })
  .choose('amount', ({ state }) => [1, 2, 3].filter((amount) => state.total + amount <= 3))
  .apply(({ draft, picks }) => {
    draft.total += picks.amount;
  });
const counting = (tutorial: Tutorial<{ total: number }, { add: typeof add }>) => rules.game({ name: 'Counting', players: { min: 1, max: 1 }, setup: () => ({ total: 0 }), moves: { add }, tutorial });

describe('tutorials on boardsmith/next', () => {
  it('types each step from the game’s moves, so a step naming a move or pick the game lacks fails to compile', () => {
    const steps = { learner: 1, steps: [{ move: 'add', picks: { amount: 2 }, text: 'Add two.' }] } as const;
    rules.game({ name: 'Counting', players: { min: 1, max: 1 }, setup: () => ({ total: 0 }), moves: { add }, tutorial: steps });
    rules.game({
      name: 'Counting',
      players: { min: 1, max: 1 },
      setup: () => ({ total: 0 }),
      moves: { add },
      // @ts-expect-error the game has no move named subtract
      tutorial: { learner: 1, steps: [{ move: 'subtract', text: 'Take one away.' }] },
    });
    rules.game({
      name: 'Counting',
      players: { min: 1, max: 1 },
      setup: () => ({ total: 0 }),
      moves: { add },
      // @ts-expect-error add's amount is a number
      tutorial: { learner: 1, steps: [{ move: 'add', picks: { amount: 'two' }, text: 'Add two.' }] },
    });
  });

  it('plays the checkers tutorial through: the learner’s double jump, then the end of the turn', () => {
    const state = playTutorial(checkers);
    expect(state.data.pieces).toEqual({ learner: { seat: 1, king: false, square: 'b2' }, spare: { seat: 2, king: false, square: 'g3' } });
    expect(state.data.turn).toBe(2);
  });

  it('refuses a learner move the step does not ask for, telling the learner what it does ask', () => {
    let { state } = startTutorial(checkers);
    expect(followTutorial(checkers, state, 0, { seat: 1, move: 'endTurn', picks: {}, step: 0 })).toEqual({
      ok: false,
      reason: 'A capture is available, and in checkers you must take it. Move your piece: jump c5 to d4, then c3 to b2. A multi-jump is one move.',
    });
    expect(followTutorial(checkers, state, 0, { seat: 2, move: 'move', picks: { piece: 'spare', path: ['h2'] }, step: 0 })).toEqual({
      ok: false,
      reason: 'In this tutorial, seat 1 plays.',
    });
    const followed = followTutorial(checkers, state, 0, { seat: 1, move: 'move', picks: { piece: 'learner', path: ['d4', 'b2'] }, step: 0 });
    if (!followed.ok) throw new Error(followed.reason);
    state = followed.state;
    expect(followTutorial(checkers, state, 2, { seat: 1, move: 'endTurn', picks: {}, step: state.steps[1]! })).toEqual({ ok: false, reason: 'The tutorial is over.' });
  });

  it('refuses a pick other than the one the step names', () => {
    const game = counting({ learner: 1, steps: [{ move: 'add', picks: { amount: 2 }, text: 'Add two.' }] });
    const { state } = startTutorial(game);
    expect(followTutorial(game, state, 0, { seat: 1, move: 'add', picks: { amount: 3 }, step: 0 })).toEqual({ ok: false, reason: 'Add two.' });
    const followed = followTutorial(game, state, 0, { seat: 1, move: 'add', picks: { amount: 2 }, step: 0 });
    expect(followed.ok && (followed.state as State<{ total: number }>).data.total).toBe(2);
  });

  it('names the step the rules no longer let the learner make', () => {
    const game = counting({ learner: 1, steps: [{ move: 'add', picks: { amount: 2 }, text: 'Add two.' }, { move: 'add', picks: { amount: 2 }, text: 'Add two more.' }] });
    expect(() => playTutorial(game)).toThrow('Step 2 of the tutorial ("Add two more.") cannot be made: 2 is not one of the options for amount.');
  });

  it('refuses a tutorial whose learner has no seat at the table it starts', () => {
    expect(() => counting({ learner: 2, steps: [{ move: 'add', text: 'Add any amount.' }] })).toThrow(
      'Counting’s tutorial names seat 2 as its learner, but it starts with 1 seat (the fewest the game takes). Name a seat from 1 to 1.',
    );
  });
});
