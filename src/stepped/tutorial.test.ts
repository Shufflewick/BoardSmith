import { describe, expect, it } from 'vitest';
import { defineSchema, events, rulesFor, value, type StateOf, type Tutorial } from './index.js';
import { checkers } from './examples/checkers.js';
import { playLesson } from './testing.js';
import { createLesson } from './tutorial.js';

const schema = defineSchema({ total: value<number>(), turn: value<number>(), kept: value<readonly string[]>() });
type Counting = StateOf<typeof schema>;
const rules = rulesFor(schema, { events: events<{ type: 'added'; amount: number; by: number }>() });
const add = rules
  .move({ label: 'Add', who: (state) => state.turn })
  .choose('amount', ({ state }) => [1, 2, 3].filter((amount) => state.total + amount <= 6))
  .apply(({ draft, seat, picks, emit, end }) => {
    draft.total += picks.amount;
    emit({ type: 'added', amount: picks.amount, by: seat });
    emit({ type: 'added', amount: picks.amount, by: seat }, { to: [3 - seat] });
    draft.turn = 3 - draft.turn;
    if (draft.total === 6) end({ winners: [seat] });
  });
const keep = rules
  .move({ label: 'Keep', who: (state) => state.turn })
  .chooseMany('cards', () => ({ from: ['a', 'b', 'c'], min: 2, max: 2 }))
  .apply(({ draft, picks }) => {
    draft.kept = [...picks.cards];
  });
const moves = { add, keep };
const start = { total: 0, turn: 1, kept: [] };
// Whoever adds the last of six wins: the bot takes the most it can.
const bot = {
  fill: (view: Counting) => view,
  score: (state: Counting, seat: number) => (state.total === 6 ? (state.turn === seat ? 0 : 1) : 0.5),
  candidates: (state: Counting) => [{ move: 'add' as const, picks: { amount: Math.min(3, 6 - state.total) } }],
};
const counting = (tutorial: Tutorial<Counting, typeof moves>) => rules.game({ name: 'Counting', players: { min: 2, max: 2 }, setup: () => start, moves, bot, tutorial });

const scripted = counting({
  learner: 1,
  lessons: [
    {
      id: 'basics',
      title: 'Adding',
      steps: [
        { move: 'add', picks: { amount: 2 }, text: 'Add two.' },
        { seat: 2, move: 'add', picks: { amount: 1 }, text: 'Your opponent adds one.' },
        { move: 'add', picks: { amount: 3 }, text: 'Add three to reach six.' },
      ],
    },
    {
      id: 'race',
      title: 'Race to six',
      setup: () => ({ total: 1, turn: 1, kept: [] }),
      bot: 'easy',
      goal: { text: 'Be the one to reach six.', outcome: (state) => (state.total < 6 ? null : state.turn === 2 ? { passed: 'You reached six.' } : { failed: 'Your opponent reached six first.' }) },
    },
  ],
});

const total = (lesson: ReturnType<typeof createLesson>) => (lesson.shown().view.data as Counting).total;

describe('a lesson’s types', () => {
  it('types each step from the game’s moves, so a step naming a move or pick the game lacks fails to compile', () => {
    counting({ learner: 1, lessons: [{ id: 'one', title: 'One', steps: [{ move: 'add', picks: { amount: 2 }, text: 'Add two.' }] }] });
    // @ts-expect-error the game has no move named subtract
    counting({ learner: 1, lessons: [{ id: 'one', title: 'One', steps: [{ move: 'subtract', text: 'Take one away.' }] }] });
    // @ts-expect-error add's amount is a number
    counting({ learner: 1, lessons: [{ id: 'one', title: 'One', steps: [{ move: 'add', picks: { amount: 'two' }, text: 'Add two.' }] }] });
    // @ts-expect-error another seat's step is made for it, so it names every pick
    counting({ learner: 1, lessons: [{ id: 'one', title: 'One', steps: [{ seat: 2, move: 'add', text: 'Your opponent adds.' }] }] });
    // @ts-expect-error a lesson with no steps needs a goal to end on
    counting({ learner: 1, lessons: [{ id: 'one', title: 'One' }] });
  });
});

describe('a lesson of steps', () => {
  it('refuses a move the step does not ask for with the step’s text, and makes no progress', () => {
    const lesson = createLesson(scripted, 'basics');
    expect(lesson.play({ move: 'add', picks: { amount: 3 }, step: 0 })).toEqual({ ok: false, reason: 'Add two.' });
    expect(lesson.play({ move: 'keep', picks: { cards: ['a', 'b'] }, step: 0 })).toEqual({ ok: false, reason: 'Add two.' });
    expect(lesson.shown()).toMatchObject({ text: 'Add two.', progress: { done: 0, steps: 3 }, outcome: null });
    expect(total(lesson)).toBe(0);
  });

  it('takes the options a step names for a pick of several in any order, as the move does', () => {
    const game = counting({ learner: 1, lessons: [{ id: 'keep', title: 'Keeping', steps: [{ move: 'keep', picks: { cards: ['a', 'b'] }, text: 'Keep a and b.' }] }] });
    expect(createLesson(game, 'keep').play({ move: 'keep', picks: { cards: ['a', 'c'] }, step: 0 })).toEqual({ ok: false, reason: 'Keep a and b.' });
    expect(createLesson(game, 'keep').play({ move: 'keep', picks: { cards: ['b', 'a'] }, step: 0 })).toMatchObject({ ok: true });
  });

  it('plays the other seat’s scripted reply after the learner’s step, with the events the learner may see', () => {
    const lesson = createLesson(scripted, 'basics');
    expect(lesson.play({ move: 'add', picks: { amount: 2 }, step: 0 })).toEqual({
      ok: true,
      events: [
        { type: 'added', amount: 2, by: 1 },
        { type: 'added', amount: 1, by: 2 },
        { type: 'added', amount: 1, by: 2 },
      ],
    });
    expect(lesson.shown()).toMatchObject({ text: 'Add three to reach six.', progress: { done: 2, steps: 3 } });
    expect(total(lesson)).toBe(3);
  });

  it('gives the events of its setup and of the moves scripted before the learner’s first, and none of them again with that step (#2265)', () => {
    const opened = counting({ learner: 2, lessons: [{ id: 'second', title: 'Second', steps: [{ seat: 1, move: 'add', picks: { amount: 1 }, text: 'Your opponent adds one.' }, { move: 'add', picks: { amount: 2 }, text: 'Add two.' }] }] });
    const lesson = createLesson({ ...opened, after: (draft, { emit }) => draft.total === 0 && emit({ type: 'added', amount: 0, by: 0 }) } as typeof opened, 'second');
    expect(lesson.opening).toEqual([{ type: 'added', amount: 0, by: 0 }, { type: 'added', amount: 1, by: 1 }, { type: 'added', amount: 1, by: 1 }]);
    expect(lesson.play({ move: 'add', picks: { amount: 2 }, step: lesson.shown().view.offers!.step })).toEqual({ ok: true, events: [{ type: 'added', amount: 2, by: 2 }] });
  });

  it('undoes the learner’s last step with the scripted reply after it, back to the earlier instruction', () => {
    const lesson = createLesson(scripted, 'basics');
    expect(lesson.shown().view.canUndo).toBe(false);
    expect(lesson.undo({ step: 0 })).toEqual({ ok: false, reason: 'You have made no move in this lesson yet, so there is nothing to undo.' });
    lesson.play({ move: 'add', picks: { amount: 2 }, step: 0 });
    const { step } = lesson.shown().view.offers!;
    expect(lesson.undo({ step })).toEqual({ ok: true });
    expect(lesson.undo({ step })).toEqual({ ok: false, reason: 'This undo was asked for against an earlier move of the lesson. Look at the board again.' });
    expect(lesson.shown()).toMatchObject({ text: 'Add two.', progress: { done: 0 } });
    expect(total(lesson)).toBe(0);
  });

  it('is passed once its last step is made, with nothing left to make or undo', () => {
    const lesson = createLesson(scripted, 'basics');
    lesson.play({ move: 'add', picks: { amount: 2 }, step: 0 });
    const { step } = lesson.shown().view.offers!;
    lesson.play({ move: 'add', picks: { amount: 3 }, step });
    expect(lesson.shown()).toMatchObject({ text: 'Lesson complete.', outcome: { passed: 'Lesson complete.' }, progress: null });
    expect(lesson.shown().view.offers).toBeUndefined();
    expect(lesson.undo({ step })).toEqual({ ok: false, reason: 'This lesson is over, so its moves can no longer be undone. Retry it to play it again.' });
  });

  it('plays the checkers lesson: the double jump, then the end of the turn', () => {
    const lesson = createLesson(checkers, 'capture');
    expect(lesson.nextPick({ move: 'move', picks: { piece: 'learner' } })).toMatchObject({ ok: true, next: { name: 'path' } });
    expect(lesson.play({ move: 'move', picks: { piece: 'learner', path: ['d4', 'b2'] }, step: 0 })).toMatchObject({ ok: true });
    expect(lesson.shown()).toMatchObject({ text: 'The capture chain is complete. End your turn.' });
    expect(lesson.play({ move: 'endTurn', picks: {}, step: lesson.shown().view.offers!.step })).toMatchObject({ ok: true });
    expect(lesson.shown().outcome).toEqual({ passed: 'Lesson complete.' });
  });
});

describe('several lessons', () => {
  it('starts each lesson from its own position, chosen by its id', () => {
    expect(total(createLesson(scripted, 'basics'))).toBe(0);
    expect(total(createLesson(scripted, 'race'))).toBe(1);
    expect(createLesson(scripted, 'race').shown()).toMatchObject({ title: 'Race to six', text: 'Be the one to reach six.', progress: null });
  });

  it('starts a lesson afresh each time, so a learner can retry it', () => {
    const first = createLesson(scripted, 'basics');
    first.play({ move: 'add', picks: { amount: 2 }, step: 0 });
    expect(total(createLesson(scripted, 'basics'))).toBe(0);
  });

  it('names the lessons there are when asked for one the tutorial lacks', () => {
    expect(() => createLesson(scripted, 'chess')).toThrow('Counting’s tutorial has no lesson "chess". Its lessons are basics and race.');
  });

  it('refuses two lessons with one id, a lesson the game’s bot cannot play, and a seat the table lacks', () => {
    const lesson = { id: 'one', title: 'One', steps: [{ move: 'add', text: 'Add.' }] } as const;
    expect(() => counting({ learner: 1, lessons: [lesson, { ...lesson, title: 'Again' }] })).toThrow('Counting’s tutorial has two lessons with the id "one". Give each lesson its own id.');
    expect(() => rules.game({ name: 'Counting', players: { min: 2, max: 2 }, setup: () => start, moves, tutorial: { learner: 1, lessons: [{ ...lesson, bot: 'easy' }] } })).toThrow(
      'Counting’s lesson "one" has the bot play, but Counting has no bot. Give its rules.game a bot, or leave the lesson’s bot out.',
    );
    expect(() => counting({ learner: 3, lessons: [lesson] })).toThrow('Counting’s tutorial names seat 3, but it starts with 2 seats (the fewest the game takes). Name seats from 1 to 2.');
    expect(() => counting({ learner: 1, lessons: [{ ...lesson, steps: [{ seat: 0, move: 'add', picks: { amount: 1 }, text: 'Add one.' }] }] })).toThrow(
      'Counting’s tutorial names seat 0, but it starts with 2 seats (the fewest the game takes). Name seats from 1 to 2.',
    );
  });
});

describe('a lesson played against the bot, to a goal', () => {
  it('lets the bot answer each of the learner’s moves until the goal says how it went', () => {
    const lesson = createLesson(scripted, 'race');
    expect(lesson.play({ move: 'add', picks: { amount: 2 }, step: 0 })).toMatchObject({ ok: true });
    expect(total(lesson)).toBe(6);
    expect(lesson.shown()).toMatchObject({ text: 'Your opponent reached six first.', outcome: { failed: 'Your opponent reached six first.' } });
    expect(lesson.shown().view.offers).toBeUndefined();
  });

  it('takes any move the rules allow, not one listed sequence', () => {
    const lesson = createLesson(scripted, 'race');
    lesson.play({ move: 'add', picks: { amount: 3 }, step: 0 });
    expect(total(lesson)).toBe(6);
    expect(lesson.shown().outcome).toEqual({ failed: 'Your opponent reached six first.' });
    const won = createLesson(scripted, 'race');
    won.play({ move: 'add', picks: { amount: 1 }, step: 0 });
    expect(total(won)).toBe(5);
    won.play({ move: 'add', picks: { amount: 1 }, step: won.shown().view.offers!.step });
    expect(won.shown().outcome).toEqual({ passed: 'You reached six.' });
  });

  it('refuses a goal lesson where another seat must move and no bot plays it', () => {
    const game = counting({ learner: 1, lessons: [{ id: 'alone', title: 'Alone', goal: { text: 'Reach six.', outcome: () => null } }] });
    const lesson = createLesson(game, 'alone');
    expect(() => lesson.play({ move: 'add', picks: { amount: 1 }, step: 0 })).toThrow('Counting’s lesson "alone" leaves seat 2 a move to make, but no bot plays it. Give the lesson a bot, or script the move as a step.');
    expect(total(lesson)).toBe(0);
    expect(lesson.shown().view.canUndo).toBe(false);
  });

  it('stops a bot that keeps moving with no move of the learner’s between', () => {
    const tapping = rulesFor(defineSchema({ taps: value<number>() }));
    const tap = tapping.move({ label: 'Tap', who: () => [1, 2] }).apply(({ draft }) => {
      draft.taps += 1;
    });
    const game = tapping.game({
      name: 'Tapping',
      players: { min: 2, max: 2 },
      setup: () => ({ taps: 0 }),
      moves: { tap },
      bot: { fill: (view) => view, score: () => 0.5 },
      tutorial: { learner: 1, lessons: [{ id: 'tap', title: 'Tapping', bot: 'easy', goal: { text: 'Tap.', outcome: () => null } }] },
    });
    expect(() => createLesson(game, 'tap')).toThrow('The bot made 50 moves in a row in Tapping’s lesson "tap" with no move of the learner’s between, so the lesson stopped.');
  });

  it('leaves the learner to move when the bot seat has only optional moves open, rather than making them forever', () => {
    const tapping = rulesFor(defineSchema({ taps: value<number>() }));
    const game = tapping.game({
      name: 'Tapping',
      players: { min: 2, max: 2 },
      setup: () => ({ taps: 0 }),
      moves: {
        tap: tapping.move({ label: 'Tap', who: () => 1 }).apply(({ draft }) => {
          draft.taps += 1;
        }),
        fidget: tapping.move({ label: 'Fidget', who: () => 2, optional: true }).apply(() => {}),
      },
      bot: { fill: (view) => view, score: () => 0.5 },
      tutorial: { learner: 1, lessons: [{ id: 'tap', title: 'Tapping', bot: 'easy', goal: { text: 'Tap.', outcome: () => null } }] },
    });
    const lesson = createLesson(game, 'tap');
    expect(lesson.play({ move: 'tap', picks: {}, step: 0 })).toMatchObject({ ok: true });
    expect(lesson.shown().view.data).toEqual({ taps: 1 });
  });

  it('hands the learner the move when the bot finds none for a seat it is offered one', () => {
    const game = rules.game({
      name: 'Counting',
      players: { min: 2, max: 2 },
      setup: () => start,
      moves: { add: rules.move({ label: 'Add', who: () => [1, 2] }).choose('amount', () => [1, 2]).apply(({ draft, picks }) => {
        draft.total += picks.amount;
      }) },
      bot: { ...bot, candidates: () => [] },
      tutorial: { learner: 1, lessons: [{ id: 'free', title: 'Free', bot: 'easy', goal: { text: 'Add.', outcome: () => null } }] },
    });
    const lesson = createLesson(game, 'free');
    expect(lesson.play({ move: 'add', picks: { amount: 2 }, step: 0 })).toMatchObject({ ok: true });
    expect(total(lesson)).toBe(2);
  });

  it('is failed when the game ends before its goal decides', () => {
    const game = counting({ learner: 1, lessons: [{ id: 'endless', title: 'Endless', bot: 'easy', goal: { text: 'Reach seven.', outcome: () => null } }] });
    const lesson = createLesson(game, 'endless');
    lesson.play({ move: 'add', picks: { amount: 3 }, step: 0 });
    expect(lesson.shown().outcome).toEqual({ failed: 'The game ended before the lesson’s goal was reached.' });
  });
});

const drillSchema = defineSchema({ army: value<number | null>(), result: value<'held' | 'broken' | null>() });
const drillRules = rulesFor(drillSchema);
const drill = drillRules.game({
  name: 'Drill',
  players: { min: 1, max: 1 },
  setup: () => ({ army: null, result: null }),
  moves: {
    deploy: drillRules
      .move({ label: 'Deploy', who: (state) => (state.army === null ? 1 : []) })
      .number('strength', () => ({ min: 1, max: 3 }))
      .apply(({ draft, picks }) => {
        draft.army = picks.strength;
      }),
  },
  // The battle takes two units: the first counts the army, the second settles it.
  work: {
    battle: drillRules.work({
      label: 'the battle',
      input: (state) => (state.army !== null && state.result === null ? { army: state.army } : null),
      advance: (input: { army: number }, progress: number | undefined) => (progress === undefined ? { progress: input.army } : { result: progress >= 2 ? ('held' as const) : ('broken' as const) }),
      apply: ({ draft, result, end }) => {
        draft.result = result;
        end({ winners: result === 'held' ? [1] : [] });
      },
    }),
  },
  tutorial: {
    learner: 1,
    lessons: [{ id: 'hold', title: 'Hold the line', goal: { text: 'Deploy an army that holds.', outcome: (state) => (state.result === null ? null : state.result === 'held' ? { passed: 'The line held.' } : { failed: 'The line broke. Deploy at least 2.' }) } }],
  },
});

describe('a lesson that settles by work', () => {
  it('runs the work the game waits on, as the platform does, and passes or fails by how it went', () => {
    const held = createLesson(drill, 'hold');
    held.play({ move: 'deploy', picks: { strength: 3 }, step: 0 });
    expect(held.shown().outcome).toEqual({ passed: 'The line held.' });
    const broken = createLesson(drill, 'hold');
    broken.play({ move: 'deploy', picks: { strength: 1 }, step: 0 });
    expect(broken.shown()).toMatchObject({ text: 'The line broke. Deploy at least 2.', outcome: { failed: 'The line broke. Deploy at least 2.' } });
  });
});

describe('playLesson in a test', () => {
  it('plays a lesson’s steps through, so a test can read where they end', () => {
    expect(playLesson(checkers, 'capture').data.pieces).toEqual({ learner: { seat: 1, king: false, square: 'b2' }, spare: { seat: 2, king: false, square: 'g3' } });
    expect(playLesson(scripted, 'basics').outcome).toEqual({ passed: 'Lesson complete.' });
  });

  it('plays the learner’s own moves after the steps, with the work and the bot’s answers they lead to', () => {
    const race = playLesson(scripted, 'race');
    race.play('add', { amount: 1 });
    race.play('add', { amount: 1 });
    expect(race.outcome).toEqual({ passed: 'You reached six.' });
    const hold = playLesson(drill, 'hold');
    expect(() => hold.play('deploy', { strength: 4 })).toThrow('The learner could not make "deploy": strength takes a whole number from 1 to 3, not 4.');
    hold.play('deploy', { strength: 2 });
    expect(hold.data.result).toBe('held');
  });

  it('names the step the rules no longer let be made, and a setup that throws', () => {
    const stuck = counting({ learner: 1, lessons: [{ id: 'stuck', title: 'Stuck', steps: [{ move: 'add', picks: { amount: 3 }, text: 'Add three.' }, { move: 'add', picks: { amount: 1 }, text: 'Add one.' }] }] });
    expect(() => playLesson(stuck, 'stuck')).toThrow('Step 2 of the lesson "stuck" ("Add one.") cannot be made: Add is not yours to make now.');
    const broken = counting({ learner: 1, lessons: [{ id: 'broken', title: 'Broken', setup: () => { throw new Error('No board.'); }, steps: [{ move: 'add', text: 'Add.' }] }] });
    expect(() => playLesson(broken, 'broken')).toThrow('The lesson "broken" could not start: No board.');
  });
});
