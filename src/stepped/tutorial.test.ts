import { describe, expect, it } from 'vitest';
import { defineSchema, followTutorial, rulesFor, startTutorial, value, type State, type StateOf, type Tutorial } from './index.js';
import { checkers } from './examples/checkers.js';
import { playTutorial } from './testing.js';

const schema = defineSchema({ total: value<number>(), turn: value<number>(), kept: value<readonly string[]>() });
type Counting = StateOf<typeof schema>;
const rules = rulesFor(schema);
const add = rules
  .move({ label: 'Add', who: (state) => state.turn })
  .choose('amount', ({ state }) => [1, 2, 3].filter((amount) => state.total + amount <= 4))
  .apply(({ draft, picks }) => {
    draft.total += picks.amount;
    draft.turn = 3 - draft.turn;
  });
const keep = rules
  .move({ label: 'Keep', who: (state) => state.turn })
  .chooseMany('cards', () => ({ from: ['a', 'b', 'c'], min: 2, max: 2 }))
  .apply(({ draft, picks }) => {
    draft.kept = [...picks.cards];
  });
const moves = { add, keep };
const start = { total: 0, turn: 1, kept: [] };
const counting = (tutorial: Tutorial<Counting, typeof moves>) => rules.game({ name: 'Counting', players: { min: 2, max: 2 }, setup: () => start, moves, tutorial });

describe('tutorials on boardsmith/stepped', () => {
  it('types each step from the game’s moves, so a step naming a move or pick the game lacks fails to compile', () => {
    rules.game({ name: 'Counting', players: { min: 2, max: 2 }, setup: () => start, moves, tutorial: { learner: 1, steps: [{ move: 'add', picks: { amount: 2 }, text: 'Add two.' }] } });
    rules.game({
      name: 'Counting',
      players: { min: 2, max: 2 },
      setup: () => start,
      moves,
      // @ts-expect-error the game has no move named subtract
      tutorial: { learner: 1, steps: [{ move: 'subtract', text: 'Take one away.' }] },
    });
    rules.game({
      name: 'Counting',
      players: { min: 2, max: 2 },
      setup: () => start,
      moves,
      // @ts-expect-error add's amount is a number
      tutorial: { learner: 1, steps: [{ move: 'add', picks: { amount: 'two' }, text: 'Add two.' }] },
    });
    rules.game({
      name: 'Counting',
      players: { min: 2, max: 2 },
      setup: () => start,
      moves,
      // @ts-expect-error another seat's step is made for it, so it names every pick
      tutorial: { learner: 1, steps: [{ seat: 2, move: 'add', text: 'Your opponent adds.' }] },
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
    expect(followTutorial(checkers, state, 0, { seat: 2, move: 'move', picks: { piece: 'spare', path: ['h4'] }, step: 0 })).toEqual({
      ok: false,
      reason: 'This step of the tutorial is seat 1’s to make.',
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
    expect(followed.ok && (followed.state as State<Counting>).data.total).toBe(2);
  });

  it('takes the options a step names for a pick of several in any order, as the move does', () => {
    const game = counting({ learner: 1, steps: [{ move: 'keep', picks: { cards: ['a', 'b'] }, text: 'Keep a and b.' }] });
    const { state } = startTutorial(game);
    expect(followTutorial(game, state, 0, { seat: 1, move: 'keep', picks: { cards: ['b', 'a'] }, step: 0 }).ok).toBe(true);
    expect(followTutorial(game, state, 0, { seat: 1, move: 'keep', picks: { cards: ['a', 'c'] }, step: 0 })).toEqual({ ok: false, reason: 'Keep a and b.' });
  });

  it('plays the other seats’ steps as the moves they name, so a tutorial goes on past the learner’s turn', () => {
    const game = counting({
      learner: 1,
      steps: [
        { move: 'add', picks: { amount: 1 }, text: 'Add one.' },
        { seat: 2, move: 'add', picks: { amount: 2 }, text: 'Your opponent adds two.' },
        { move: 'add', text: 'Add whatever is left.' },
      ],
    });
    expect(playTutorial(game).data).toEqual({ total: 4, turn: 2, kept: [] });
  });

  it('names the step the rules no longer let the learner make', () => {
    const game = counting({ learner: 1, steps: [{ move: 'add', picks: { amount: 3 }, text: 'Add three.' }, { seat: 2, move: 'add', picks: { amount: 2 }, text: 'Your opponent adds two.' }] });
    expect(() => playTutorial(game)).toThrow('Step 2 of the tutorial ("Your opponent adds two.") cannot be made: 2 is not one of the options for amount.');
  });

  it('says it was the tutorial that failed when its setup throws', () => {
    const game = rules.game({ name: 'Counting', players: { min: 2, max: 2 }, setup: () => start, moves, tutorial: { learner: 1, setup: () => { throw new Error('No board.'); }, steps: [{ move: 'add', text: 'Add.' }] } });
    expect(() => playTutorial(game)).toThrow('The tutorial could not start: No board.');
  });

  it('refuses a tutorial that names a seat the table it starts does not have', () => {
    expect(() => counting({ learner: 3, steps: [{ move: 'add', text: 'Add any amount.' }] })).toThrow(
      'Counting’s tutorial names seat 3, but it starts with 2 seats (the fewest the game takes). Name seats from 1 to 2.',
    );
    expect(() => counting({ learner: 1, steps: [{ seat: 0, move: 'add', picks: { amount: 1 }, text: 'Add one.' }] })).toThrow(
      'Counting’s tutorial names seat 0, but it starts with 2 seats (the fewest the game takes). Name seats from 1 to 2.',
    );
  });
});
