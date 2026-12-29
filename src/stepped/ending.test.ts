import { describe, expect, it } from 'vitest';
import { canUndo, defineSchema, due, expire, finish, nextSeat, offers, perSeat, play, rulesFor, searchMove, start, value, viewOf, worldRulesFor, type GameRules, type State } from './index.js';
import { checkGame, checkHostedWorld, replay, table, world } from './testing.js';
import { rulesWire } from './wire.js';

const schema = defineSchema({ phase: value<'play' | 'count'>(), turn: value<number>(), stones: value<number>(), scores: perSeat(value<number>()) });
const rules = rulesFor(schema, { phase: 'phase' });
const setup = ({ perSeat: eachSeat }: { perSeat<V>(make: (seat: number) => V): Record<number, V> }) => ({ phase: 'play' as const, turn: 1, stones: 3, scores: eachSeat(() => 0) });
const two = { min: 2, max: 2 };
const everyone = () => [1, 2];

const stepOf = (state: State<unknown>, seat: number) => state.steps[seat]!;

describe('a table game ends only when its rules say so', () => {
  const closing = (how: 'win' | 'draw' | 'loss' | 'scores') =>
    rules.game({
      name: 'Closing',
      players: two,
      setup,
      moves: {
        close: rules.move({ label: 'Close', who: (state) => state.turn }).apply(({ draft, seat, end }) => {
          draft.scores[seat] = 7;
          if (how === 'win') end({ winners: [seat] });
          else if (how === 'draw') end({ draw: true });
          else if (how === 'loss') end({ winners: [] });
          else end({ winners: [2], scores: draft.scores });
        }),
      },
    });

  it.each([
    ['win', { winners: [1] }],
    ['draw', { draw: true }],
    ['loss', { winners: [] }],
    ['scores', { winners: [2], scores: { 1: 7, 2: 0 } }],
  ] as const)('records a %s, offers nobody a move and refuses one sent anyway', (how, ending) => {
    const game = table(closing(how), { seats: 2 });
    expect(() => game.result()).toThrow('Closing has not ended, so it has no result yet.');
    game.play(1, 'close');
    expect(game.result()).toEqual(ending);
    expect([game.offers(1).moves, game.offers(2).moves]).toEqual([[], []]);
    expect(game.refusal(1, 'close')).toBe('This game has ended, so nothing more can happen in it.');
  });

  it('keeps the ending beside the data in what a host stores, and answers result from it without the scores', () => {
    const wire = rulesWire(closing('scores'));
    const { state } = wire.setup({ seed: 's', seats: 2, options: {} });
    const closed = wire.play(state, { seat: 1, move: 'close', picks: {}, step: 0 });
    if (!closed.ok) throw new Error(closed.reason);
    expect(closed.changes).toContainEqual({ op: 'set', path: ['ending'], value: { winners: [2], scores: { 1: 7, 2: 0 } } });
    expect(wire.result(JSON.parse(JSON.stringify(closed.state)) as typeof state)).toEqual({ winners: [2] });
  });

  it('fails the replay of a recording whose moves now end the game another way (#2226 review F4)', () => {
    const played = table(closing('win'), { seats: 2 });
    expect(played.recording()).not.toHaveProperty('ending');
    played.play(1, 'close');
    const recording = JSON.parse(JSON.stringify(played.recording())) as ReturnType<typeof played.recording>;
    expect(recording.ending).toEqual({ winners: [1] });
    expect(replay(closing('win'), recording)).toMatchObject({ ending: { winners: [1] } });
    expect(() => replay(closing('loss'), recording)).toThrow('The recording ended with {"winners":[1]}, and its moves now end with {"winners":[]}');
  });

  it('ends during setup, from the steps nobody chooses', () => {
    const dealt = rules.game({ name: 'Dealt', players: two, setup, after: (_, { end }) => end({ winners: [2] }), moves: { wait: rules.move({ label: 'Wait', who: everyone }).apply(() => {}) } });
    expect(table(dealt, { seats: 2 }).result()).toEqual({ winners: [2] });
  });

  it('does not run after once a move ends the game', () => {
    const game = rules.game({
      name: 'Last word',
      players: two,
      setup,
      after: (draft) => {
        draft.stones += 1;
      },
      moves: { stop: rules.move({ label: 'Stop', who: () => 1 }).apply(({ end }) => end({ draw: true })) },
    });
    const played = table(game, { seats: 2 });
    expect(played.data.stones).toBe(4);
    played.play(1, 'stop');
    expect(played.data.stones).toBe(4);
  });

  it('ends from work, and owes the platform no work or time limit after it', () => {
    const count = rules.work({ label: 'the count', input: (state) => (state.phase === 'count' ? state.stones : null), advance: (stones) => ({ result: stones % 2 }), apply: ({ result, end }) => end({ winners: [result + 1] }) });
    const counted = rules.game({
      name: 'Counted',
      players: two,
      setup,
      timer: () => ({ window: 1, seconds: 10, idle: 'stop' as const }),
      work: { count },
      moves: {
        stop: rules.move({ label: 'Stop', who: () => 1 }).apply(({ draft }) => {
          draft.phase = 'count';
        }),
      },
    });
    const { state } = start(counted, { seed: 's', seats: 2 });
    const stopped = play(counted, state, { seat: 1, move: 'stop', picks: {}, step: 0 });
    if (!stopped.ok) throw new Error(stopped.reason);
    const done = finish(counted, stopped.state, { work: 'count', input: 3, result: 1 });
    if (!done.ok) throw new Error(done.reason);
    expect(done.state).toMatchObject({ ending: { winners: [2] } });
    expect(due(counted, done.state)).toEqual({ timer: null, work: null });
    expect(finish(counted, done.state, { work: 'count', input: 3, result: 1 }).ok).toBe(false);
  });

  it('takes back no move that ended the game', () => {
    const game = closing('win');
    const { state } = start(game, { seed: 's', seats: 2 });
    const closed = play(game, state, { seat: 1, move: 'close', picks: {}, step: 0 });
    if (!closed.ok) throw new Error(closed.reason);
    expect(canUndo(game, closed.state, [closed.undo], 1)).toBe('Your last move ended the game, so it cannot be taken back.');
  });

  it('refuses to take back a move without which a later one would leave the game stuck, rather than throwing (#2226 review F2)', () => {
    const left = ({ state }: { readonly state: { readonly stones: number } }) => (state.stones > 0 ? true : 'No stones are left');
    const pile = rules.game({
      name: 'Pile',
      players: two,
      setup: (tools) => ({ ...setup(tools), stones: 1 }),
      moves: {
        add: rules.move({ label: 'Add', who: () => 1, when: left }).apply(({ draft }) => {
          draft.stones += 1;
        }),
        take: rules.move({ label: 'Take', who: () => 2, when: left }).apply(({ draft }) => {
          draft.stones -= 1;
        }),
      },
    });
    expect(undoAfter(pile, 'add', 'take')).toBe("Another player's move since then depends on your last move, so it cannot be taken back.");
  });

  it('refuses to take back a move without which a later one would have ended the game (#2226 review F3)', () => {
    const vote = rules.game({
      name: 'Vote',
      players: two,
      setup,
      moves: {
        object: rules.move({ label: 'Object', who: () => 1 }).apply(({ draft }) => {
          draft.scores[1] = 1;
        }),
        close: rules.move({ label: 'Close', who: () => 2 }).apply(({ draft, end }) => {
          if (draft.scores[1] === 0) end({ draw: true });
        }),
      },
    });
    expect(undoAfter(vote, 'object', 'close')).toBe("Another player's move since then depends on your last move, so it cannot be taken back.");
  });

  // What seat 1 is told of taking back its move once seat 2 has made its own.
  function undoAfter<T>(game: GameRules<T>, first: string, second: string): true | string {
    let { state } = start(game, { seed: 's', seats: 2 });
    const rows = [first, second].map((move, index) => {
      const played = play(game, state, { seat: index + 1, move, picks: {}, step: state.steps[index + 1]! });
      if (!played.ok) throw new Error(played.reason);
      state = played.state;
      return played.undo;
    });
    return canUndo(game, state, rows, 1);
  }

  it('stops a bot’s search at the end, though the moves would go on being offered', () => {
    let afterEnd = 0;
    const racing = rules.game({
      name: 'Racing',
      players: two,
      setup,
      moves: {
        take: rules
          .move({ label: 'Take', who: (state) => state.turn })
          .number('count', () => ({ min: 1, max: 2 }))
          .apply(({ draft, seat, picks, end }) => {
            if (draft.stones <= 0) afterEnd += 1;
            draft.stones -= picks.count;
            draft.turn = nextSeat(seat, 2);
            if (draft.stones > 0) return;
            draft.scores[seat] = 1;
            end({ winners: [seat] });
          }),
      },
      bot: { fill: (view) => view, score: (state, seat) => (state.stones > 0 ? 0.5 : state.scores[seat]!) },
    });
    const { state } = start(racing, { seed: 's', seats: 2 });
    const near = { ...state, data: { ...state.data, stones: 2 } } as typeof state;
    expect(searchMove(racing, { view: viewOf(racing.schema, near, 1), seats: 2, seat: 1, seed: 's', level: 'easy' })).toEqual({ ok: true, move: 'take', picks: { count: 2 } });
    expect(afterEnd).toBe(0);
  });
});

describe('a position nobody can move on from', () => {
  // The one move takes a stone, and what it leaves is up to `who` and `when`.
  const emptied = (options: { who?: (stones: number) => number[]; when?: (stones: number) => true | string; timer?: true; phase?: false }) => {
    const plain = options.phase === false ? rulesFor(schema) : rules;
    const take = plain
      .move({ label: 'Take', who: (state) => options.who?.(state.stones) ?? [1], when: ({ state }) => options.when?.(state.stones) ?? true })
      .apply(({ draft }) => {
        draft.stones -= 1;
      });
    return plain.game({ name: 'Emptied', players: two, setup, ...(options.timer ? { timer: () => ({ window: 1, seconds: 10, idle: 'take' as const }) } : {}), moves: { take } });
  };
  const toLast = (game: ReturnType<typeof emptied>) => {
    const played = table(game, { seats: 2 });
    played.play(1, 'take');
    played.play(1, 'take');
    return () => played.play(1, 'take');
  };
  const stuck = 'no seat has a move it can make, no work is running, and its rules have not ended it.';

  it('is an error once no moves are left, naming the phase', () => {
    expect(toLast(emptied({ who: (stones) => (stones > 0 ? [1] : []) }))).toThrow(`Emptied is stuck in the phase "play": ${stuck}`);
  });

  it('names no phase for a game that has none', () => {
    expect(toLast(emptied({ phase: false, who: (stones) => (stones > 0 ? [1] : []) }))).toThrow(`Emptied is stuck: ${stuck}`);
  });

  it('is an error when only greyed-out moves are left, naming one and why', () => {
    expect(toLast(emptied({ when: (stones) => (stones > 0 ? true : 'No stones are left') }))).toThrow('Seat 1\'s "Take" is greyed out: No stones are left');
  });

  it('is an error at the start too', () => {
    expect(() => table(emptied({ who: () => [] }), { seats: 2 })).toThrow('Emptied is stuck in the phase "play"');
  });

  it('is an error under a time limit, which can only make a move a seat could make itself', () => {
    expect(toLast(emptied({ timer: true, who: (stones) => (stones > 0 ? [1] : []) }))).toThrow('Emptied is stuck');
  });

  it('fails the check boardsmith test runs on every game', () => {
    expect(() => checkGame(emptied({ who: (stones) => (stones > 0 ? [1] : []) }), { maxStateBytes: 4096, games: 1 })).toThrow(/In random game 0 \(seed ".*"\) after 2 moves, move "take" by seat 1: Emptied is stuck/);
  });

  it('is not one that waits only on a timer, whose idle move the platform makes', () => {
    const pausing = rules.game({
      name: 'Pausing',
      players: two,
      setup,
      timer: (state) => ({ window: state.stones, seconds: 5, idle: 'goOn' as const }),
      moves: {
        goOn: rules.move({ label: 'Go on', who: () => 1, optional: true }).apply(({ draft, end }) => {
          draft.stones -= 1;
          if (draft.stones === 0) end({ draw: true });
        }),
      },
    });
    let { state } = start(pausing, { seed: 's', seats: 2 });
    for (const window of [3, 2, 1]) {
      const ran = expire(pausing, state, { seat: 1, window });
      if (!ran.ok) throw new Error(ran.reason);
      state = ran.state;
    }
    expect(state).toMatchObject({ ending: { draw: true } });
  });

  it('is fine in a world, which waits for its clock and for players to come back', () => {
    const quiet = worldRulesFor(schema).world({ name: 'Quiet', seats: 2, setup, moves: {} });
    expect(checkHostedWorld(quiet, { games: 1 }).positions).toBeGreaterThan(0);
  });
});

describe('what end takes', () => {
  // `boardsmith dev` bundles rules without a type check, so each of these reaches a running game.
  const endingWith = (...given: unknown[]) => {
    const game = rules.game({ name: 'Loose', players: two, setup, moves: { stop: rules.move({ label: 'Stop', who: () => 1 }).apply(({ end }) => (end as (...given: unknown[]) => void)(...given)) } });
    const { state } = start(game, { seed: 's', seats: 2 });
    return () => play(game, state, { seat: 1, move: 'stop', picks: {}, step: stepOf(state, 1) });
  };

  it.each([
    [[], 'Loose called end() without saying who won.'],
    [[{ winner: 1 }], 'Loose called end() without saying who won.'],
    [[{ winners: [1], draw: true }], 'Loose ended with both winners and a draw.'],
    [[{ winners: [3] }], "Loose ended naming seat 3 as a winner, but this game's seats are the numbers 1, 2."],
    [[{ winners: [1, 1] }], 'Loose ended naming seat 1 as a winner twice.'],
    [[{ winners: [1], scores: { 1: 4 } }], 'Loose ended with the scores {"1":4}. Give one finite number for each seat, keyed by seat: 1, 2.'],
    [[{ draw: true, scores: { 1: 4, 2: Infinity } }], 'Give one finite number for each seat, keyed by seat: 1, 2.'],
  ])('refuses %j in a table game', (given, reason) => {
    expect(endingWith(...given)).toThrow(reason);
  });

  it('refuses to end a game twice in one run', () => {
    const twice = rules.game({
      name: 'Twice',
      players: two,
      setup,
      moves: {
        stop: rules.move({ label: 'Stop', who: () => 1 }).apply(({ end }) => {
          end({ winners: [1] });
          end({ winners: [2] });
        }),
      },
    });
    expect(() => table(twice, { seats: 2 }).play(1, 'stop')).toThrow('Twice called end() twice in one run');
  });

  it('gives tables and worlds their own type: a table says who won, and a world has no winners', () => {
    const worldRules = worldRulesFor(schema);
    const table = rules.move({ label: 'Stop', who: () => 1 });
    const lasting = worldRules.move({ label: 'Stop', who: () => 1 });
    // @ts-expect-error a table game says who won
    table.apply(({ end }) => end());
    // @ts-expect-error a world's end takes nothing
    const close = lasting.apply(({ end }) => end({ winners: [1] }));
    const run = world(worldRules.world({ name: 'Lasting', seats: 2, setup, moves: { close } }));
    expect(() => run.play(1, 'close')).toThrow('Lasting gave end() {"winners":[1]}, but a world has no winners.');
  });
});
