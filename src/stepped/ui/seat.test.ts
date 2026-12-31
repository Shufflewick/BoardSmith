import { describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { defineSchema, nextPick, choices, play, rulesFor, start, value, view, type State } from '../index.js';
import { checkers } from '../examples/checkers.js';
import { createSeat, type TableLink, type TableView } from './seat.js';
import { jumpPosition, opening, pieceOn, sent, shapes, shapesOpening, table } from './table.test-helper.js';

const shown = (state: State<unknown>, seat: number): TableView => sent({ ...view(checkers, state as never, seat), offers: choices(checkers, state as never)[seat] }) as TableView;

// Seat 1 has moved, so it may end its turn.
const moved = () => {
  const state = opening();
  const done = play(checkers, state, { seat: 1, step: 0, move: 'move', picks: { piece: pieceOn(state, 'b6'), path: ['a5'] } });
  if (!done.ok) throw new Error(done.reason);
  return done.state;
};

// As a world shows a seat whose moves' first picks read what is not loaded: none is listed.
const unlisted = (state: State<unknown>, seat: number): TableView => {
  const view = shown(state, seat);
  return { ...view, offers: { ...view.offers!, first: {} } };
};

// North is walled off; from a, the jump to b is blocked.
const maze = rulesFor(defineSchema({ went: value<string>() }));
const walled = maze.game({
  name: 'Walled',
  players: { min: 1, max: 1 },
  setup: () => ({ went: '' }),
  moves: {
    walk: maze.move({ label: 'Walk', who: () => 1 }).choose('way', () => ['north', 'east'], { when: ({ option }) => (option === 'north' ? 'A wall to the north.' : true) }).apply(({ draft, picks }) => {
      draft.went = picks.way;
    }),
    jump: maze.move({ label: 'Jump', who: () => 1 }).choose('route', () => [['a', 'b'], ['a', 'c']], { when: ({ option }) => (option[1] === 'b' ? 'That jump is blocked.' : true) }).apply(({ draft, picks }) => {
      draft.went = picks.route.join('');
    }),
  },
});

// Seat 2 has folded, so it cannot be asked, and nobody may raise until seat 3 has passed.
const folding = rulesFor(defineSchema({ asked: value<number>() }));
const folded = folding.game({
  name: 'Folded',
  players: { min: 3, max: 3 },
  setup: () => ({ asked: 0 }),
  moves: {
    ask: folding.move({ label: 'Ask', who: () => 1 }).choose('whom', () => [2, 3], { when: ({ option }) => (option === 2 ? 'Seat 2 has folded.' : true) }).apply(({ draft, picks }) => {
      draft.asked = picks.whom;
    }),
    raise: folding.move({ label: 'Raise', who: () => 1, when: () => 'Waiting for seat 3.' }).apply(() => {}),
  },
});

// Its options are objects, and its squares pairs, which a board may keep in a ref.
const pond = rulesFor(defineSchema({ done: value<string[]>() }));
const hopping = pond.game({
  name: 'Hopping',
  players: { min: 1, max: 1 },
  setup: () => ({ done: [] }),
  moves: {
    drop: pond.move({ label: 'Drop', who: () => 1 }).choose('stone', () => [{ at: [0, 0] }, { at: [5, 5] }]).apply(({ draft, picks }) => {
      draft.done = [...draft.done, `drop at ${picks.stone.at.join()}`];
    }),
    hop: pond.move({ label: 'Hop', who: () => 1 }).choose('route', () => [[[0, 0], [0, 1]], [[0, 0], [1, 0]]]).apply(({ draft, picks }) => {
      draft.done = [...draft.done, `hop ${picks.route.join(' ')}`];
    }),
  },
});

describe('the names a seat gives its board (#2264)', () => {
  const seated = async (nameOf?: (seat: number) => string | undefined) => {
    const state = start(folded, { seed: 'folded', seats: 3 }).state;
    const seat = createSeat<typeof folded>({ nextPick: async (partial) => sent(nextPick(folded, state, { seat: 1, ...partial })), play: () => Promise.reject(new Error('unused')), undo: () => Promise.reject(new Error('unused')) }, nameOf);
    await seat.show(sent({ ...view(folded, state, 1), offers: choices(folded, state)[1] }) as TableView);
    return seat;
  };
  const names: Record<number, string> = { 2: 'Sam (seat 2)', 3: 'Wren' };

  it('names a seat by its number when its page names nobody, and leaves the rules\u2019 words as they wrote them', async () => {
    const seat = await seated();
    expect(seat.nameOf(2)).toBe('Seat 2');
    expect(seat.moves).toMatchObject([{ available: true }, { reason: 'Waiting for seat 3.' }]);
  });

  it("puts names in every reason the rules give, and in none a board's own playback gives", async () => {
    const seat = await seated((number) => names[number]);
    expect([1, 2, 3].map(seat.nameOf)).toEqual(['Seat 1', 'Sam (seat 2)', 'Wren']);
    expect(seat.moves[1]).toMatchObject({ label: 'Raise', reason: 'Waiting for Wren.' });
    await seat.start('raise');
    expect(seat.error).toBe('Waiting for Wren.');
    await seat.start('ask');
    expect(seat.making?.next).toMatchObject({ unavailable: [{ option: 2, reason: 'Sam (seat 2) has folded.' }] });
    await seat.pick(2);
    expect(seat.error).toBe('Sam (seat 2) has folded.');
    seat.hold('Sam (seat 2) is folding.', new Promise(() => {}));
    expect(seat.moves).toMatchObject([{ reason: 'Sam (seat 2) is folding.' }, { reason: 'Sam (seat 2) is folding.' }]);
    await seat.start('ask');
    expect(seat.error).toBe('Sam (seat 2) is folding.');
    seat.release();
  });
});

describe('a seat shared by a board and an action panel', () => {
  it('takes picks a board kept in a ref, whole and square by square, as a browser posts them to the table (#2265)', async () => {
    const game = table(hopping, start(hopping, { seed: 'hopping', seats: 1 }).state);
    await game.open();
    const seat = game.seat(1);
    const kept = ref({ stone: { at: [0, 0] }, route: [[0, 0], [0, 1]] });
    await seat.pick(kept.value.stone);
    await seat.start('hop');
    for (const square of kept.value.route) await seat.extend(square);
    await game.settled();
    expect([game.state.data.done, seat.error]).toEqual([['drop at 0,0', 'hop 0,0 0,1'], null]);
  });

  it('keeps why the last thing was refused when a board cancels with no move being made (#2265)', async () => {
    const game = table(walled, start(walled, { seed: 'walled', seats: 1 }).state);
    await game.open();
    const seat = game.seat(1);
    await seat.pick('north');
    seat.cancel();
    expect([seat.making, seat.error]).toEqual([null, 'A wall to the north.']);
  });

  it('says why an option the rules list as unavailable cannot be picked, from the board before any move is begun, square by square on a path, and drops the reason once the move is left', async () => {
    const game = table(walled, start(walled, { seed: 'walled', seats: 1 }).state);
    await game.open();
    const seat = game.seat(1);
    await seat.pick('north');
    expect([seat.making, seat.error]).toEqual([null, 'A wall to the north.']);
    await seat.start('jump');
    await seat.extend('a');
    await seat.extend('b');
    expect([seat.making?.path, seat.error]).toEqual([['a'], 'That jump is blocked.']);
    seat.cancel();
    expect(seat.error).toBeNull();
    await seat.start('walk');
    await seat.pick('north');
    await seat.back();
    expect([seat.making, seat.error]).toEqual([null, null]);
  });

  it('starts a move from the panel and highlights what it may pick first', async () => {
    const game = table(checkers, opening());
    await game.open();
    const seat = game.seat(1);
    expect(seat.isTarget(pieceOn(game.state, 'b6'))).toBe(true);
    await seat.start('move');
    expect(seat.making).toMatchObject({ move: 'move', label: 'Move', next: { name: 'piece' } });
    expect(seat.isTarget(pieceOn(game.state, 'b6'))).toBe(true);
    expect(seat.isTarget(pieceOn(game.state, 'a7'))).toBe(false);
  });

  it('starts the move a board pick begins, and shows where it may go next', async () => {
    const game = table(checkers, opening());
    await game.open();
    const seat = game.seat(1);
    const piece = pieceOn(game.state, 'b6');
    await seat.pick(piece);
    expect(seat.making).toMatchObject({ move: 'move', picks: { piece }, next: { name: 'path' } });
    expect(seat.isPicked(piece)).toBe(true);
    expect(['a5', 'c5', 'd4'].map((square) => seat.canExtend(square))).toEqual([true, true, false]);
    await seat.extend('a5');
    await game.settled();
    expect(game.state.data.pieces[piece]!.square).toBe('a5');
    expect(seat.making).toBeNull();
    expect(seat.moves.find((offer) => offer.move === 'endTurn')).toMatchObject({ available: true });
  });

  it('shows a multi-jump square by square before it is played, and plays it whole', async () => {
    const game = table(checkers, jumpPosition());
    await game.open();
    const seat = game.seat(1);
    await seat.pick('a');
    expect(['e5', 'c3', 'g3'].map((square) => seat.canExtend(square))).toEqual([true, false, false]);
    await seat.extend('e5');
    expect(seat.making).toMatchObject({ path: ['e5'] });
    expect(seat.isPicked('e5')).toBe(true);
    expect(['c3', 'g3'].map((square) => seat.canExtend(square))).toEqual([true, true]);
    expect(game.state.data.pieces['a']!.square).toBe('c7');
    await seat.back();
    expect(seat.making).toMatchObject({ path: [] });
    await seat.extend('e5');
    await seat.extend('g3');
    await game.settled();
    expect(game.state.data.pieces).toEqual({ a: { seat: 1, king: false, square: 'g3' }, c: { seat: 2, king: false, square: 'd4' } });
  });

  it('says why a move cannot be made, and offers nothing to a seat whose turn it is not', async () => {
    const game = table(checkers, opening());
    await game.open();
    await game.seat(1).start('endTurn');
    expect(game.seat(1).error).toBe('Move a piece first');
    expect(game.seat(2).isTarget(pieceOn(game.state, 'a3'))).toBe(false);
    await game.seat(2).pick(pieceOn(game.state, 'a3'));
    expect(game.seat(2).making).toBeNull();
  });

  const counted = (state: State<unknown>, answer: TableLink['nextPick']) => {
    const calls: string[] = [];
    const seat = createSeat<typeof checkers>({
      nextPick: (partial) => (calls.push(`nextPick ${partial.move} ${Object.keys(partial.picks).join()}`), answer(partial)),
      play: async ({ move }) => (calls.push(`play ${move}`), { ok: true }),
      undo: async () => ({ ok: true }),
    });
    return { seat, calls, show: (view = shown(state, 1)) => seat.show(view) };
  };

  it('asks the table nothing to show a view, start a move or check one with no picks yet, which the view already answers (#2228)', async () => {
    const state = opening();
    const { seat, calls, show } = counted(state, async () => ({ ok: false, reason: 'not asked' }));
    await show();
    expect(seat.isTarget(pieceOn(state, 'b6'))).toBe(true);
    await seat.start('move');
    await show();
    expect([seat.making?.next.name, calls]).toEqual(['piece', []]);
  });

  it('asks for a first pick the view leaves out only once the player starts that move (#2228)', async () => {
    const state = opening();
    const { seat, calls, show } = counted(state, async (partial) => sent(nextPick(checkers, state as never, { seat: 1, ...partial })));
    await show(unlisted(state, 1));
    expect([seat.isTarget(pieceOn(state, 'b6')), seat.error, calls]).toEqual([false, null, []]);
    await seat.start('move');
    expect([seat.making?.next.name, calls]).toEqual(['piece', ['nextPick move ']]);
  });

  it('plays a move that takes no pick at once, without asking what it needs (#2228)', async () => {
    const { seat, calls, show } = counted(moved(), async () => ({ ok: false, reason: 'not asked' }));
    await show();
    await seat.start('endTurn');
    expect([seat.error, calls]).toEqual([null, ['play endTurn']]);
  });

  it('plays a move that takes no pick once however often it is pressed before the table shows it, and again once refused (#2228)', async () => {
    const state = moved();
    const answers: ((answer: { ok: true } | { ok: false; reason: string }) => void)[] = [];
    const seat = createSeat<typeof checkers>({
      nextPick: async () => ({ ok: false, reason: 'not asked' }),
      play: () => new Promise((resolve) => answers.push(resolve)),
      undo: async () => ({ ok: true }),
    });
    await seat.show(shown(state, 1));
    const first = seat.start('endTurn');
    await seat.start('endTurn');
    expect(answers).toHaveLength(1);
    answers[0]!({ ok: false, reason: 'Not yet.' });
    await first;
    expect(seat.error).toBe('Not yet.');
    const again = seat.start('endTurn');
    expect(answers).toHaveLength(2);
    answers[1]!({ ok: true });
    await again;
    await seat.start('endTurn');
    expect(answers).toHaveLength(2);
    const next = shown(state, 1);
    await seat.show({ ...next, offers: { ...next.offers!, step: next.offers!.step + 1 } });
    void seat.start('endTurn');
    expect(answers).toHaveLength(3);
  });

  it('keeps a half-made move whose picks still stand when the same seat plays from another tab', async () => {
    const game = table(shapes, shapesOpening());
    await game.open();
    const seat = game.seat(1);
    await seat.start('keep');
    await seat.pick('x');
    const other = play(shapes, game.state, { seat: 1, step: game.state.steps[1]!, move: 'bid', picks: { amount: 3 } });
    if (!other.ok) throw new Error(other.reason);
    await game.set(other.state);
    expect(seat.making).toMatchObject({ move: 'keep', picks: { first: 'x' }, next: { name: 'more' } });
    await seat.pick('z');
    await seat.confirm();
    await game.settled();
    expect(game.state.data.done).toEqual(['bid 3', 'keep x z']);
  });

  it('drops a half-made move with the reason when the same seat plays from another tab and its picks no longer stand', async () => {
    const game = table(checkers, opening());
    await game.open();
    const seat = game.seat(1);
    const piece = pieceOn(game.state, 'b6');
    await seat.pick(piece);
    const other = play(checkers, game.state, { seat: 1, step: game.state.steps[1]!, move: 'move', picks: { piece, path: ['a5'] } });
    if (!other.ok) throw new Error(other.reason);
    await game.set(other.state);
    expect(seat.making).toBeNull();
    expect(seat.error).toBe('You have moved: end your turn');
  });

  it('closes a half-made move with no error when the turn passes to another seat', async () => {
    const game = table(checkers, opening());
    await game.open();
    const seat = game.seat(1);
    const piece = pieceOn(game.state, 'b6');
    await seat.pick(piece);
    const moved = play(checkers, game.state, { seat: 1, step: game.state.steps[1]!, move: 'move', picks: { piece, path: ['a5'] } });
    if (!moved.ok) throw new Error(moved.reason);
    const ended = play(checkers, moved.state, { seat: 1, step: moved.state.steps[1]!, move: 'endTurn', picks: {} });
    if (!ended.ok) throw new Error(ended.reason);
    await game.set(ended.state);
    expect([seat.making, seat.error]).toEqual([null, null]);
  });

  it('keeps a mark made while the table rechecks a half-made move, and drops the option the table no longer offers', async () => {
    const rules = rulesFor(defineSchema({ gone: value<string[]>(), kept: value<string[]>() }));
    const solo = rules.move({ label: 'Keep', who: () => 1 });
    const sorter = rules.game({
      name: 'Sorter',
      players: { min: 1, max: 1 },
      setup: () => ({ gone: [], kept: [] }),
      moves: {
        keep: solo
          .choose('first', () => ['x'])
          .chooseMany('more', ({ state }) => ({ from: ['x', 'y', 'z'].filter((one) => !state.gone.includes(one)), min: 1, max: 3 }))
          .apply(({ draft, picks }) => {
            draft.kept = picks.more;
          }),
      },
    });
    const opened = start(sorter, { seed: 'sorter', seats: 1 }).state;
    const game = table(sorter, opened);
    await game.open();
    const seat = game.seat(1);
    await seat.start('keep');
    await seat.pick('x');
    await seat.pick('z');
    const showing = game.set({ ...opened, data: { ...opened.data, gone: ['z'] }, steps: { 1: opened.steps[1]! + 1 } });
    await seat.pick('y');
    await showing;
    expect(seat.choices).toEqual(['x', 'y']);
    expect(seat.making!.marked).toEqual(['y']);
  });

  it('plays a pick sent just before the same seat played from another tab', async () => {
    const game = table(shapes, shapesOpening());
    await game.open();
    const seat = game.seat(1);
    await seat.start('keep');
    await seat.pick('x');
    await seat.pick('z');
    const other = play(shapes, game.state, { seat: 1, step: game.state.steps[1]!, move: 'bid', picks: { amount: 3 } });
    if (!other.ok) throw new Error(other.reason);
    const confirming = seat.confirm();
    await game.set(other.state);
    await confirming;
    await game.settled();
    expect(game.state.data.done).toEqual(['bid 3', 'keep x z']);
  });

  it('asks again what a half-made move may pick when the game changes and its moves do not', async () => {
    const game = table(checkers, opening());
    await game.open();
    const seat = game.seat(1);
    await seat.pick(pieceOn(game.state, 'b6'));
    expect(seat.choices).toEqual([['a5'], ['c5']]);
    const { state } = game;
    await game.set({ ...state, data: { ...state.data, pieces: { ...state.data.pieces, z: { seat: 2, king: false, square: 'a5' } } } });
    expect(seat.making).toMatchObject({ next: { name: 'path' } });
    expect(seat.choices).toEqual([['c5']]);
    expect(seat.canExtend('a5')).toBe(false);
  });

  it('asks for a move to be chosen in the panel, naming none, when a board pick could start two, until the next click', async () => {
    const rules = rulesFor(defineSchema({ last: value<string>() }));
    const on = (label: string) => rules.move({ label, who: () => 1 }).choose('cell', (): string[] => ['a1']).apply(({ draft, picks }) => {
      draft.last = picks.cell;
    });
    const builder = rules.game({ name: 'Builder', players: { min: 1, max: 1 }, setup: () => ({ last: '' }), moves: { wall: on('Wall'), gate: on('Gate') } });
    const game = table(builder, start(builder, { seed: 'builder', seats: 1 }).state);
    await game.open();
    await game.seat(1).pick('a1');
    expect(game.seat(1).error).toBe('More than one move can start with this. Choose which in the action panel.');
    await game.seat(1).pick('b2');
    expect(game.seat(1).error).toBeNull();
  });

  it('picks an option that is a list whole, and builds a path only square by square', async () => {
    const game = table(shapes, shapesOpening());
    await game.open();
    const seat = game.seat(1);
    expect(seat.isTarget([3, 4])).toBe(true);
    await seat.pick([3, 4]);
    await game.settled();
    expect(seat.error).toBeNull();
    expect(game.state.data.done).toEqual(['place [3,4]']);
  });

  it('ends a path on the board where it is whole, though a longer one goes on from it', async () => {
    const game = table(shapes, shapesOpening());
    await game.open();
    const seat = game.seat(1);
    await seat.extend('n');
    expect(seat.making).toMatchObject({ move: 'walk', path: ['n'] });
    expect(['n', 'e'].map((square) => seat.canExtend(square))).toEqual([true, true]);
    await seat.extend('n');
    await game.settled();
    expect(game.state.data.done).toEqual(['walk n']);
  });

  it('marks options for a pick that takes several apart from what was picked before', async () => {
    const game = table(shapes, shapesOpening());
    await game.open();
    const seat = game.seat(1);
    await seat.start('keep');
    await seat.pick('x');
    expect([seat.isPicked('x'), seat.isMarked('x')]).toEqual([true, false]);
    await seat.pick('x');
    await seat.pick('z');
    expect(seat.making!.marked).toEqual(['x', 'z']);
    await seat.back();
    expect(seat.making).toMatchObject({ picks: { first: 'x' }, marked: ['x'] });
    await seat.confirm();
    await game.settled();
    expect(game.state.data.done).toEqual(['keep x x']);
  });

  it('marks nothing for a board pick the pick of several does not offer (#2188)', async () => {
    const game = table(shapes, shapesOpening());
    await game.open();
    const seat = game.seat(1);
    await seat.start('keep');
    await seat.pick('x');
    await seat.pick('q');
    expect([seat.making!.marked, seat.isMarked('q')]).toEqual([[], false]);
  });

  it('plays only the last of two picks made before the table answered the first', async () => {
    const state = shapesOpening();
    const waiting: (() => void)[] = [];
    const playedWith: unknown[] = [];
    const link: TableLink = {
      nextPick: (partial) => {
        const answer = sent(nextPick(shapes, state, { seat: 1, ...partial }));
        return Object.keys(partial.picks).length === 0 ? Promise.resolve(answer) : new Promise((resolve) => waiting.push(() => resolve(answer)));
      },
      play: async (submission) => {
        playedWith.push(submission.picks);
        return { ok: true };
      },
      undo: async () => ({ ok: true }),
    };
    const seat = createSeat<typeof shapes>(link);
    await seat.show(sent({ ...view(shapes, state, 1), offers: choices(shapes, state)[1] }) as TableView);
    await seat.start('place');
    const first = seat.pick([3, 4]);
    const second = seat.pick([5, 6]);
    waiting.forEach((answer) => answer());
    await Promise.all([first, second]);
    expect(playedWith).toEqual([{ at: [5, 6] }]);
  });

  it('keeps the move, or the undo, and says so when the table cannot be reached', async () => {
    const game = table(checkers, opening());
    await game.open();
    const real = game.seat(1);
    const seat = createSeat<typeof checkers>({
      nextPick: async (partial) => sent(nextPick(checkers, game.state, { seat: 1, ...partial })),
      play: () => Promise.reject(new Error('socket closed')),
      undo: () => Promise.reject(new Error('socket closed')),
    });
    await seat.show(shown(game.state, 1));
    await seat.pick(pieceOn(game.state, 'b6'));
    await seat.extend('a5');
    expect(seat.error).toBe('The table could not be reached, so it may not have taken this. Try again.');
    expect(seat.making).toMatchObject({ next: { name: 'path' } });
    expect(real.making).toBeNull();
    seat.cancel();
    await seat.undo();
    expect(seat.error).toBe('The table could not be reached, so it may not have taken this. Try again.');
  });

  it('says nothing of a lost table when a newer view shows the play or the undo went through (#2163)', async () => {
    const first = opening();
    let state: State<unknown> = first;
    const seat = createSeat<typeof checkers>({
      nextPick: async (partial) => sent(nextPick(checkers, state as never, { seat: 1, ...partial })),
      play: async (submission) => {
        const played = play(checkers, state as never, { seat: 1, ...submission });
        if (!played.ok) return played;
        state = played.state;
        await seat.show(shown(state, 1));
        throw new Error('socket closed');
      },
      undo: async () => {
        state = first;
        await seat.show(shown(state, 1));
        throw new Error('socket closed');
      },
    });
    await seat.show(shown(state, 1));
    await seat.pick(pieceOn(first, 'b6'));
    await seat.extend('a5');
    expect([seat.making, seat.error]).toEqual([null, null]);
    await seat.undo();
    expect(seat.error).toBeNull();
  });

  const flaky = async () => {
    const game = table(checkers, opening());
    await game.open();
    const link = { reachable: true };
    const seat = createSeat<typeof checkers>({
      nextPick: (partial) => {
        if (!link.reachable && 'piece' in partial.picks) throw new Error('socket closed');
        return Promise.resolve(sent(nextPick(checkers, game.state, { seat: 1, ...partial })));
      },
      play: async () => ({ ok: true }),
      undo: async () => ({ ok: true }),
    });
    const first = shown(game.state, 1);
    await seat.show(first);
    const piece = pieceOn(game.state, 'b6');
    await seat.pick(piece);
    link.reachable = false;
    await seat.show(shown(game.state, 1));
    return { game, link, seat, first, piece };
  };

  it('keeps a half-made move and says so when the table cannot be reached to recheck it on a new view', async () => {
    const { seat, first, piece } = await flaky();
    expect(seat.error).toBe('The table could not be reached. Try again.');
    expect(seat.making).toMatchObject({ move: 'move', picks: { piece }, next: { name: 'path' } });
    expect(seat.making?.view).toBe(first);
  });

  it('stops saying the table could not be reached once it answers for the kept move again', async () => {
    const rechecked = await flaky();
    rechecked.link.reachable = true;
    await rechecked.seat.show(shown(rechecked.game.state, 1));
    expect([rechecked.seat.error, rechecked.seat.making?.picks]).toEqual([null, { piece: rechecked.piece }]);
    const backed = await flaky();
    backed.link.reachable = true;
    await backed.seat.back();
    expect([backed.seat.error, backed.seat.making?.next.name]).toEqual([null, 'piece']);
  });

  it('keeps saying the table could not be reached when a board click then starts no move (#2188)', async () => {
    const game = table(checkers, opening());
    await game.open();
    const seat = createSeat<typeof checkers>({
      nextPick: () => Promise.reject(new Error('socket closed')),
      play: async () => ({ ok: true }),
      undo: async () => ({ ok: true }),
    });
    await seat.show(unlisted(game.state, 1));
    const piece = pieceOn(game.state, 'b6');
    const lost = 'The table could not be reached. Try again.';
    await seat.start('move');
    expect(seat.error).toBe(lost);
    await seat.pick(piece);
    expect([seat.making, seat.error]).toEqual([null, lost]);
    await seat.pick(piece);
    expect(seat.error).toBe(lost);
    await seat.extend('a5');
    expect(seat.error).toBe(lost);
  });

  it('keeps saying the table could not be reached when a square the kept move cannot go to is clicked (#2188)', async () => {
    const { seat, piece } = await flaky();
    await seat.extend('d4');
    expect([seat.error, seat.making?.picks]).toEqual(['The table could not be reached. Try again.', { piece }]);
  });

  it('stops saying the table could not be reached once a view comes that it answers, with no move being made (#2188)', async () => {
    const game = table(checkers, opening());
    await game.open();
    const link = { reachable: false };
    const seat = createSeat<typeof checkers>({
      nextPick: (partial) => (link.reachable ? Promise.resolve(sent(nextPick(checkers, game.state, { seat: 1, ...partial }))) : Promise.reject(new Error('socket closed'))),
      play: async () => ({ ok: true }),
      undo: async () => ({ ok: true }),
    });
    await seat.show(unlisted(game.state, 1));
    await seat.start('move');
    expect(seat.error).toBe('The table could not be reached. Try again.');
    link.reachable = true;
    await seat.show(unlisted(game.state, 1));
    expect(seat.error).toBeNull();
  });
});

describe("a seat's event listeners", () => {
  it('stops handing events to a listener as soon as another listener stops it, within the same view', async () => {
    const game = table(checkers, opening());
    await game.open();
    const seat = game.seat(1);
    const heard: string[] = [];
    seat.onEvent(() => {
      heard.push('first');
      stopSecond();
    });
    const stopSecond = seat.onEvent(() => heard.push('second'));
    await seat.show(shown(game.state, 1), [{ type: 'a' }, { type: 'b' }]);
    expect(heard).toEqual(['first', 'first']);
  });
});

describe("a board's playback", () => {
  const playback = () => {
    let end!: () => void;
    let fail!: (error: Error) => void;
    const done = new Promise<void>((resolve, reject) => {
      end = resolve;
      fail = reject;
    });
    return { done, end, fail };
  };

  it('greys every move with its reason, and refuses them from the panel and the board, until it ends', async () => {
    const game = table(checkers, opening());
    await game.open();
    const seat = game.seat(1);
    const piece = pieceOn(game.state, 'b6');
    await seat.start('move');
    const battle = playback();
    seat.hold('The battle is playing.', battle.done);
    expect(seat.holding).toEqual({ reason: 'The battle is playing.', open: [] });
    expect(seat.making).toBeNull();
    expect(seat.moves.map((offer) => [offer.available, !offer.available && offer.reason])).toEqual(seat.moves.map(() => [false, 'The battle is playing.']));
    expect(seat.isTarget(piece)).toBe(false);
    expect(seat.canUndo).toBe(false);
    await seat.pick(piece);
    expect(seat.making).toBeNull();
    expect(seat.error).toBe('The battle is playing.');
    battle.end();
    await battle.done;
    expect(seat.holding).toBeNull();
    expect(seat.moves.find((offer) => offer.move === 'move')).toMatchObject({ available: true });
    await seat.pick(piece);
    expect(seat.making).toMatchObject({ move: 'move', picks: { piece } });
  });

  it("stops giving a playback's reason once it ends or is released (#2188)", async () => {
    const game = table(checkers, opening());
    await game.open();
    const seat = game.seat(1);
    const piece = pieceOn(game.state, 'b6');
    const battle = playback();
    seat.hold('The battle is playing.', battle.done);
    await seat.pick(piece);
    battle.end();
    await battle.done;
    expect(seat.error).toBeNull();
    seat.hold('The battle is playing.', playback().done);
    await seat.pick(piece);
    seat.release();
    expect(seat.error).toBeNull();
  });

  it('lets the board start moves again after a view that came while it played back', async () => {
    const game = table(checkers, opening());
    await game.open();
    const seat = game.seat(1);
    const battle = playback();
    seat.hold('The battle is playing.', battle.done);
    await seat.show(shown(game.state, 1));
    battle.end();
    await battle.done;
    expect(seat.isTarget(pieceOn(game.state, 'b6'))).toBe(true);
  });

  it("refuses the board's Undo with the playback's reason", async () => {
    let asked = 0;
    const game = table(checkers, opening());
    await game.open();
    const seat = createSeat<typeof checkers>({
      nextPick: async (partial) => sent(nextPick(checkers, game.state, { seat: 1, ...partial })),
      play: async () => ({ ok: true }),
      undo: async () => {
        asked += 1;
        return { ok: true };
      },
    });
    await seat.show({ ...shown(game.state, 1), canUndo: true });
    seat.hold('The battle is playing.', playback().done);
    await seat.undo();
    expect([asked, seat.error]).toEqual([0, 'The battle is playing.']);
  });

  it('leaves open the moves it names, on the board too, while every other move and Undo stay closed', async () => {
    const game = table(checkers, opening());
    await game.open();
    const seat = game.seat(1);
    const piece = pieceOn(game.state, 'b6');
    await seat.start('move');
    seat.hold('The battle is playing.', playback().done, { open: ['move'] });
    expect(seat.making).toMatchObject({ move: 'move' });
    expect(seat.moves.map((offer) => [offer.move, offer.available, !offer.available && offer.reason])).toEqual([
      ['move', true, false],
      ['endTurn', false, 'The battle is playing.'],
    ]);
    expect(seat.canUndo).toBe(false);
    seat.cancel();
    expect(seat.isTarget(piece)).toBe(true);
    await seat.pick(piece);
    expect(seat.making).toMatchObject({ move: 'move', picks: { piece } });
  });

  it('closes a move one playback leaves open while another playback closes it', async () => {
    const game = table(checkers, opening());
    await game.open();
    const seat = game.seat(1);
    const piece = pieceOn(game.state, 'b6');
    seat.hold('The battle is playing.', playback().done, { open: ['move'] });
    seat.hold('The game is ending.', playback().done);
    expect(seat.holding).toEqual({ reason: 'The battle is playing.', open: [] });
    expect(seat.isTarget(piece)).toBe(false);
    await seat.pick(piece);
    expect([seat.making, seat.error]).toEqual([null, 'The battle is playing.']);
  });

  it('drops a move it closes that was started before it began, while the table had yet to answer', async () => {
    const game = table(checkers, opening());
    await game.open();
    const answers: (() => void)[] = [];
    const seat = createSeat<typeof checkers>({
      nextPick: (partial) => new Promise((resolve) => answers.push(() => resolve(sent(nextPick(checkers, game.state, { seat: 1, ...partial }))))),
      play: async () => ({ ok: true }),
      undo: async () => ({ ok: true }),
    });
    void seat.show(unlisted(game.state, 1));
    const starting = seat.start('move');
    seat.hold('The battle is playing.', playback().done);
    for (const answer of answers) answer();
    await starting;
    expect([seat.making, seat.error]).toEqual([null, 'The battle is playing.']);
  });

  it('says nothing of the playback for a click that no move could start with', async () => {
    const game = table(checkers, opening());
    await game.open();
    const seat = game.seat(1);
    seat.hold('The battle is playing.', playback().done, { open: ['move'] });
    await seat.pick('no such piece');
    expect([seat.making, seat.error]).toEqual([null, null]);
  });

  it('ends a playback that fails, or that runs past three minutes, and says why', async () => {
    vi.useFakeTimers();
    try {
      const said = vi.spyOn(console, 'error').mockImplementation(() => {});
      const game = table(checkers, opening());
      await game.open();
      const seat = game.seat(1);
      const broken = playback();
      seat.hold('The battle is playing.', broken.done);
      broken.fail(new Error('no sprite'));
      await vi.waitFor(() => expect(seat.holding).toBeNull());
      expect(said).toHaveBeenLastCalledWith('[boardsmith] The board\'s playback "The battle is playing." failed, so the player may move again: no sprite');
      seat.hold('The battle is playing.', playback().done);
      vi.advanceTimersByTime(3 * 60 * 1000 - 1);
      expect(seat.holding).toEqual({ reason: 'The battle is playing.', open: [] });
      vi.advanceTimersByTime(1);
      expect(seat.holding).toBeNull();
      expect(said).toHaveBeenLastCalledWith(
        '[boardsmith] The board\'s playback "The battle is playing." held the page for 3 minutes, the most a playback may, so the player may move again. End the promise handed to seat.hold when the playback ends.',
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
