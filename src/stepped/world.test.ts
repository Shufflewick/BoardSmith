import { describe, expect, it } from 'vitest';
import { checkHiddenInformation, defineSchema, perSeat, piece, rulesFor, value, wakes, worldRulesFor, zone, type Loads } from './index.js';
import { world } from './testing.js';
import { residentState, worldChoices, worldMove } from './index.js';

const room = piece({ seenBy: value<number[]>(), visitors: value<number>() });
const schema = defineSchema({
  standing: value<Record<string, string>>(),
  rooms: zone(room, { see: 'each' }),
  notes: perSeat(value<string[]>(), { see: 'owner' }),
  report: value<number[]>(),
});
const rules = worldRulesFor(schema);
const SEATS = [1, 2];
const OTHERS = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'];

const survey = rules.move({ label: 'Survey', who: () => SEATS }).apply(({ draft }) => {
  draft.report = OTHERS.map((id) => draft.rooms[id]!.visitors);
});

const hintedSurvey = rules
  .move({ label: 'Survey', who: () => SEATS })
  .hint(() => ({ rooms: OTHERS }))
  .apply(({ draft }) => {
    draft.report = OTHERS.map((id) => draft.rooms[id]!.visitors);
  });

const build = rules.move({ label: 'Build', who: () => SEATS }).apply(({ draft }) => {
  if (draft.rooms['r9'] === undefined) draft.rooms['r9'] = { seenBy: [], visitors: 0 };
});

const census = rules.move({ label: 'Census', who: () => SEATS }).apply(({ draft }) => {
  draft.report = [Object.keys(draft.rooms).length];
});

const rebuild = rules.move({ label: 'Rebuild', who: () => SEATS }).apply(({ draft }) => {
  if (!Object.hasOwn(draft.rooms, 'r1')) draft.rooms['r1'] = { seenBy: [], visitors: 0 };
});

const demolish = rules.move({ label: 'Demolish', who: () => SEATS }).apply(({ draft }) => {
  delete draft.rooms['r1'];
});

const visit = rules
  .move({ label: 'Visit', who: () => SEATS })
  .choose('to', ({ state }) => ['r1', 'r7'].filter((id) => Object.hasOwn(state.rooms, id)))
  .apply(() => {});

const odd = rules.move({ label: 'Odd', who: () => SEATS }).apply(({ draft }) => {
  draft.report = [draft.rooms['constructor']!.visitors];
});

const nosy = rules.move({ label: 'Peek', who: () => SEATS, when: ({ state }) => (state.rooms['r1']!.visitors > 0 ? true : 'Nobody has been to r1.') }).apply(() => {});

const surveyor = (moves: Parameters<typeof rules.world>[0]['moves']) =>
  rules.world({
    name: 'Corridor',
    seats: 2,
    setup: () => ({
      standing: { 1: 'r0', 2: 'r0' },
      rooms: Object.fromEntries(['r0', ...OTHERS].map((id, index) => [id, { seenBy: id === 'r0' ? SEATS : [], visitors: index }])),
      notes: { 1: [], 2: [] },
      report: [],
    }),
    moves,
  });

describe('a world runs a move again when it reaches a partition that is not loaded', () => {
  it('is marked a world, which only rules.world can mark', () => {
    expect(surveyor({}).world).toBe(true);
    const claimed = () =>
      rulesFor(schema).game({
        name: 'Not a world',
        players: { min: 1, max: 1 },
        setup: () => ({ standing: {}, rooms: {}, notes: {}, report: [] }),
        moves: {},
        // @ts-expect-error a game cannot mark itself a world, which a host would then store partition by partition
        world: true,
      });
    expect(claimed).toBeTypeOf('function');
  });

  it('runs a six-room survey seven times without a hint and twice with one', () => {
    expect(world(surveyor({ survey })).play(1, 'survey').runs).toBe(7);
    const hinted = world(surveyor({ survey: hintedSurvey }));
    expect(hinted.play(1, 'survey').runs).toBe(2);
    expect(hinted.partitions['report']).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('stores only the partitions a move changed', () => {
    const corridor = world(surveyor({ survey }));
    const before = corridor.partitions;
    corridor.play(1, 'survey');
    const changed = Object.keys(before).filter((name) => JSON.stringify(before[name]) !== JSON.stringify(corridor.partitions[name]));
    expect(changed).toEqual(['report']);
  });

  it('reads a partition the host found does not exist as nothing, and creates it', () => {
    const corridor = world(surveyor({ build }));
    expect(corridor.play(1, 'build').runs).toBe(2);
    expect(corridor.partitions['rooms/r9']).toEqual({ seenBy: [], visitors: 0 });
  });

  it('loads a partition a move asks the draft whether it holds', () => {
    const corridor = world(surveyor({ rebuild }));
    expect(corridor.play(1, 'rebuild').runs).toBe(2);
    expect(corridor.partitions['rooms/r1']).toEqual({ seenBy: [], visitors: 1 });
  });

  it('loads a partition a move deletes, so the delete reaches the host', () => {
    const corridor = world(surveyor({ demolish }));
    corridor.play(1, 'demolish');
    expect(corridor.partitions['rooms/r1']).toBeUndefined();
  });

  it('loads a partition a pick asks the state whether it holds', () => {
    const corridor = world(surveyor({ visit }));
    expect(corridor.play(1, 'visit', { to: 'r1' }).runs).toBe(3);
  });

  it('treats a key named like an object member as a partition', () => {
    const corridor = rules.world({
      name: 'Odd',
      seats: 2,
      setup: () => ({ standing: { 1: 'r0', 2: 'r0' }, rooms: { r0: { seenBy: SEATS, visitors: 0 }, constructor: { seenBy: [], visitors: 7 } }, notes: { 1: [], 2: [] }, report: [] }),
      moves: { odd },
    });
    const odds = world(corridor);
    expect(odds.play(1, 'odd').runs).toBe(2);
    expect(odds.partitions['report']).toEqual([7]);
  });

  // Each room names the next, so a run learns of one more partition at a time.
  const chain = (length: number) =>
    rules.world({
      name: 'Chain',
      seats: 2,
      setup: () => ({
        standing: {},
        rooms: Object.fromEntries(Array.from({ length }, (_, k) => [`c${k}`, { seenBy: [], visitors: k + 1 }])),
        notes: {},
        report: [],
      }),
      moves: {
        follow: rules.move({ label: 'Follow', who: () => SEATS }).apply(({ draft }) => {
          let at = 0;
          while (at < length) at = draft.rooms[`c${at}`]!.visitors;
          draft.report = [at];
        }),
      },
    });

  it('gives up on a move that reached for more partitions in each of 50 runs, in the words the platform uses', () => {
    const followed = world(chain(49));
    expect(followed.play(1, 'follow').runs).toBe(50);
    expect(followed.partitions['report']).toEqual([49]);
    const refused = world(chain(50));
    expect(() => refused.play(1, 'follow')).toThrow(
      "The game's rules failed, so nothing changed: the move reached for more partitions 50 times. For the game's developer: give it a hint naming what it loads.",
    );
    expect(refused.partitions['report']).toEqual([]);
  });

  it('refuses to list every partition of a field, which would load the world', () => {
    expect(() => world(surveyor({ census })).play(1, 'census')).toThrow('Rules cannot list every partition of a world');
  });

  it('answers the host with the partitions to load, changing nothing', () => {
    const corridor = surveyor({ survey: hintedSurvey });
    const state = residentState(corridor.schema, { random: { s0: 1, s1: 2, s2: 3, s3: 4 } as never, nextId: 1, steps: { 1: 0, 2: 0 } }, { standing: { 1: 'r0', 2: 'r0' }, report: [] });
    expect(worldMove(corridor, { state, absent: [] }, { seat: 1, move: 'survey', picks: {}, step: 0, now: 0 })).toEqual({ ok: false, missing: OTHERS.map((id) => `rooms/${id}`) });
  });
});

describe('a wake names the partitions it will reach with load', () => {
  const town = piece({ seenBy: value<number[]>(), people: value<number>(), next: value<string>() });
  const landSchema = defineSchema({ keys: value<string[]>(), ledger: value<string[]>({ see: 'nobody' }), towns: zone(town, { see: 'each' }), grown: value<number>() });
  const landRules = worldRulesFor(landSchema, { wakes: wakes<{ grow: null }>() });
  type Land = Parameters<Parameters<typeof landRules.wake<null>>[0]['apply']>[0];
  const growing = (size: number, apply: (context: Land) => void) => {
    const names = Array.from({ length: size }, (_, k) => `t${k}`);
    return landRules.world({
      name: 'Land',
      seats: 1,
      setup: () => ({ keys: names, ledger: names, towns: Object.fromEntries(names.map((name, k) => [name, { seenBy: [], people: 1, next: `t${k + 1}` }])), grown: 0 }),
      moves: { sow: landRules.move({ label: 'Sow', who: () => [1] }).apply(({ now, wake }) => wake('grow', { at: now + 1000, move: 'grow', args: null })) },
      wakes: { grow: landRules.wake({ args: () => null, apply }) },
      presence: { arrive: ({ draft }) => grow(draft, draft.keys) },
    });
  };
  const grow = (draft: Land['draft'], names: readonly string[]) => {
    for (const name of names) draft.towns[name]!.people += 1;
    draft.grown += names.length;
  };
  const woken = (size: number, apply: (context: Land) => void) => {
    const land = world(growing(size, apply));
    land.play(1, 'sow');
    return { land, wake: () => land.advance(1000)[0]!.runs };
  };

  it('grows 60 towns in 2 runs when every seat sees their names, and in 3 when none does', () => {
    const seen = woken(60, ({ draft, load }) => {
      load({ towns: draft.keys });
      grow(draft, draft.keys);
    });
    expect(seen.wake()).toBe(2);
    expect(seen.land.partitions).toMatchObject({ grown: 60, 'towns/t0': { people: 2 }, 'towns/t59': { people: 2 } });
    const unseen = woken(60, ({ draft, load }) => {
      load({ ledger: true });
      load({ towns: draft.ledger });
      grow(draft, draft.ledger);
    });
    expect(unseen.wake()).toBe(3);
    expect(unseen.land.partitions['grown']).toBe(60);
  });

  it('loads again, naming what the first load brought in', () => {
    const { land, wake } = woken(6, ({ draft, load }) => {
      const first = ['t0', 't2'];
      load({ towns: first });
      const next = first.map((name) => draft.towns[name]!.next);
      load({ towns: next });
      grow(draft, [...first, ...next]);
    });
    expect(wake()).toBe(3);
    expect(land.partitions['grown']).toBe(4);
  });

  it('gives up on a wake that reached for more partitions in each of 50 runs, naming load', () => {
    const oneByOne = woken(60, ({ draft }) => grow(draft, draft.keys));
    expect(oneByOne.wake).toThrow(
      "The game's rules failed, so nothing changed: the wake reached for more partitions 50 times. For the game's developer: have it call load, naming what it loads.",
    );
    expect(oneByOne.land.partitions['grown']).toBe(0);
  });

  it('gives up on a handler that reached for more partitions in each of 50 runs, naming a wake', () => {
    expect(() => woken(60, () => {}).land.arrive(1)).toThrow(
      "The game's rules failed, so nothing changed: the handler reached for more partitions 50 times. For the game's developer: have it set a wake that calls load, naming what it loads.",
    );
  });

  it.each([
    ['no field', { cities: ['t0'] }, "A wake's load names cities, which is not part of this world's state."],
    ['a field kept per key without its keys', { towns: true }, "A wake's load names towns with true: name a field kept whole with true, and one kept per key or per seat with a list of its keys."],
  ])('refuses a load that names %s, in a world and in the hidden-information check', (_, loads, refusal) => {
    const wrong = ({ load }: Land) => load(loads as Loads<unknown>);
    expect(woken(1, wrong).wake).toThrow(refusal);
    expect(() => checkHiddenInformation(growing(1, wrong), { seats: 1, games: 1, plies: 5 })).toThrow(refusal);
  });

  it('passes the hidden-information check, which holds the whole world', () => {
    const land = growing(3, ({ draft, load }) => {
      load({ towns: draft.keys });
      grow(draft, draft.keys);
    });
    expect(checkHiddenInformation(land, { seats: 1, games: 1, plies: 5 }).positions).toBeGreaterThan(5);
  });
});

describe('whether a move is available never loads a partition', () => {
  it('fails in a test when a when reads a partition the seat does not see', () => {
    expect(() => world(surveyor({ nosy })).offers(1)).toThrow("A move's who or when read rooms/r1, which seat 1 does not see.");
  });

  it('fails even when the partition happens to be loaded', () => {
    const corridor = surveyor({ nosy });
    const loaded = residentState(corridor.schema, { random: { s0: 1, s1: 2, s2: 3, s3: 4 } as never, nextId: 1, steps: { 1: 0, 2: 0 } }, {
      standing: { 1: 'r0', 2: 'r0' },
      report: [],
      'rooms/r1': { seenBy: [], visitors: 1 },
    });
    expect(() => worldChoices(corridor, { state: loaded, absent: [] }, 1)).toThrow('which seat 1 does not see');
    expect(() => worldMove(corridor, { state: loaded, absent: [] }, { seat: 1, move: 'nosy', picks: {}, step: 0, now: 0 })).toThrow('which seat 1 does not see');
  });

  it('shows a seat its own per-seat partition and not another seat’s', () => {
    expect(world(surveyor({ survey })).view(1).data.notes).toEqual({ mine: [] });
  });
});

describe('a world declares who sees each partition', () => {
  it('works shared derived values out from the partitions kept for everyone, never a room, even one every seat sees, as the platform does', () => {
    const lobby = worldRulesFor(schema);
    const shared = lobby.world({
      name: 'Lobby',
      seats: 2,
      setup: () => ({ standing: {}, rooms: { r0: { seenBy: SEATS, visitors: 3 } }, notes: {}, report: [] }),
      moves: {},
      derived: { shared: (view) => ({ open: view.rooms.length }), mine: (view) => ({ seen: view.rooms.length }) },
    });
    expect(world(shared).view(1).derived).toEqual({ open: 0, seen: 1 });
  });

  it('refuses a zone seen by everyone, which would put the whole world in every view', () => {
    const open = worldRulesFor(defineSchema({ rooms: zone(room) }));
    expect(() => open.world({ name: 'Open', seats: 1, setup: () => ({ rooms: {} }), moves: {} })).toThrow("Declare it { see: 'each' }");
  });
});
