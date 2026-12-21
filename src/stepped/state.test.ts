import { describe, expect, it } from 'vitest';
import { types } from 'node:util';
import { applyChanges, createState, defineSchema, edit, perSeat, piece, value, zone, type State, type StateOf } from './index.js';

const card = piece({ suit: value<'H' | 'S' | 'D' | 'C'>(), rank: value<number>(), faceUp: value<boolean>() });
const truck = piece({ fuel: value<number>(), cargo: zone(card) });
const schema = defineSchema({
  deck: zone(card),
  hands: perSeat(zone(card)),
  scores: perSeat(value<number>()),
  trucks: zone(truck),
  order: value<string[]>(),
  round: value<number>(),
});
type Game = StateOf<typeof schema>;

function start(seed = 'seed-1', deckSize = 52): State<Game> {
  return createState({
    schema,
    seed,
    seats: 2,
    setup: ({ newId, perSeat: eachSeat }) => {
      const deck: Game['deck'] = {};
      for (let i = 0; i < deckSize; i += 1) deck[newId()] = { suit: 'HSDC'[i % 4] as 'H', rank: (i % 13) + 1, faceUp: false };
      return {
        deck,
        hands: eachSeat(() => ({})),
        scores: eachSeat(() => 0),
        trucks: { [newId()]: { fuel: 3, cargo: {} } },
        order: Object.keys(deck),
        round: 1,
      };
    },
  });
}

const json = (state: unknown): string => JSON.stringify(state);

function hasProxy(node: unknown): boolean {
  if (types.isProxy(node)) return true;
  return typeof node === 'object' && node !== null && Object.values(node).some(hasProxy);
}

describe('plain-data game state', () => {
  it('survives a JSON round trip unchanged, before and after an edit', () => {
    const first = start();
    expect(JSON.parse(json(first))).toEqual(first);
    const { state } = edit(first, (draft, { random }) => {
      const [top] = random.shuffle(draft.order);
      draft.hands[1]![top!] = draft.deck[top!]!;
      delete draft.deck[top!];
      draft.round += 1;
    });
    expect(JSON.parse(json(state))).toEqual(state);
  });

  it('restores the exact prior state when each recorded inverse is applied', () => {
    const before = edit(start(), (draft) => {
      draft.scores[2] = 4;
    }).state;
    const after = edit(before, (draft, { newId }) => {
      const [truckId] = Object.keys(draft.trucks);
      const top = draft.order[0]!;
      draft.deck[top]!.faceUp = true;
      draft.trucks[truckId!]!.cargo[top] = draft.deck[top]!;
      delete draft.deck[top];
      draft.trucks[newId()] = { fuel: 1, cargo: {} };
      draft.order = draft.order.slice(1);
      draft.scores[1] = 7;
    });
    expect(json(applyChanges(after.state, after.inverses))).toBe(json(before));
    expect(json(applyChanges(before, after.changes))).toBe(json(after.state));
  });

  it('issues the same ids and random draws for the same seed, and other draws for another seed', () => {
    const play = (seed: string) =>
      edit(start(seed), (draft, { random, newId }) => {
        draft.order = random.shuffle(draft.order);
        draft.trucks[newId()] = { fuel: random.nextInt(10), cargo: {} };
      }).state;
    expect(json(play('seed-1'))).toBe(json(play('seed-1')));
    expect(play('seed-2').data.order).not.toEqual(play('seed-1').data.order);
  });

  it('records removing one item from a 500-item collection as a change the size of the item', () => {
    const state = start('seed-1', 500);
    const id = state.data.order[250]!;
    const item = state.data.deck[id];
    const { changes, inverses } = edit(state, (draft) => {
      delete draft.deck[id];
    });
    expect(changes).toEqual([{ op: 'delete', path: ['data', 'deck', id] }]);
    expect(inverses).toEqual([{ op: 'set', path: ['data', 'deck', id], value: item }]);
  });

  it('records one change for repeated writes to one field, the random state included', () => {
    const { changes } = edit(start(), (draft, { random }) => {
      for (let i = 0; i < 51; i += 1) draft.round = random.nextInt(100);
    });
    expect(changes.map((change) => change.path)).toEqual([['data', 'round'], ['random']]);
  });

  it('records nothing for a field written back to its old value', () => {
    const { changes, state } = edit(start(), (draft) => {
      draft.round = 9;
      draft.round = 1;
    });
    expect(changes).toEqual([]);
    expect(json(state)).toBe(json(start()));
  });

  it('leaves no proxy behind when a value read from the draft is stored back', () => {
    const { state } = edit(start(), (draft) => {
      const [truckId] = Object.keys(draft.trucks);
      const top = draft.order[0]!;
      const moved = draft.deck[top]!;
      moved.faceUp = true;
      delete draft.deck[top];
      draft.hands[2]![top] = moved;
      draft.trucks[truckId!] = { ...draft.trucks[truckId!]!, cargo: { [top]: moved } };
    });
    expect(hasProxy(state)).toBe(false);
  });

  it('freezes the state, so it changes only through an edit', () => {
    const state = start();
    expect(() => {
      (state.data as Game).round = 2;
    }).toThrow(TypeError);
  });

  it('refuses a value that would not survive a JSON round trip, naming where it was stored', () => {
    expect(() =>
      edit(start(), (draft) => {
        (draft as unknown as { round: unknown }).round = new Date(0);
      }),
    ).toThrow(/Date.*data\.round/);
    expect(() =>
      edit(start(), (draft) => {
        draft.round = Number.NaN;
      }),
    ).toThrow(/NaN.*data\.round/);
  });

  it('refuses a draft used after its edit finished', () => {
    let kept: { round: number } | undefined;
    edit(start(), (draft) => {
      kept = draft;
    });
    expect(() => kept!.round).toThrow(/finished/);
  });

  it('edits a state read back from JSON as it edits the one it was saved from', () => {
    const saved = start();
    const { changes, state } = edit(JSON.parse(json(saved)) as State<Game>, (draft) => {
      draft.round = 2;
    });
    expect(changes).toEqual([{ op: 'set', path: ['data', 'round'], value: 2 }]);
    expect(Object.isFrozen(state.data)).toBe(true);
  });

  it('checks and freezes all of a value the author froze before storing it', () => {
    const shallow = Object.freeze({ fuel: 1, cargo: {} });
    const stored = edit(start(), (draft) => {
      draft.trucks['t'] = shallow as Game['trucks'][string];
    }).state;
    const moved = edit(stored, (draft) => {
      draft.trucks['t']!.cargo['c'] = { suit: 'H', rank: 1, faceUp: true };
    });
    expect(stored.data.trucks['t']!.cargo).toEqual({});
    expect(moved.changes.map((change) => change.path)).toEqual([['data', 'trucks', 't', 'cargo', 'c']]);
    expect(() =>
      edit(start(), (draft) => {
        (draft as unknown as { round: unknown }).round = Object.freeze({ at: new Date(0) });
      }),
    ).toThrow(/Date.*data\.round\.at/);
  });

  it('refuses a __proto__ key, which would change an object rather than store a field', () => {
    expect(() =>
      edit(start(), (draft) => {
        draft.deck['__proto__'] = { suit: 'H', rank: 1, faceUp: false };
      }),
    ).toThrow(/__proto__/);
    expect(() => applyChanges(start(), [{ op: 'set', path: ['data', '__proto__', 'polluted'], value: true }])).toThrow(/__proto__/);
  });

  it('refuses a change with an empty path', () => {
    expect(() => applyChanges(start(), [{ op: 'set', path: [], value: 1 }])).toThrow(/empty path/);
  });

  it('refuses an array with holes, which JSON fills with null', () => {
    expect(() =>
      edit(start(), (draft) => {
        // eslint-disable-next-line no-sparse-arrays
        draft.order = ['a', , 'c'] as string[];
      }),
    ).toThrow(/undefined at state\.data\.order\.1/);
  });

  it('refuses a draft from another edit', () => {
    expect(() =>
      edit(start(), (outer) => {
        edit(start(), (inner) => {
          inner.trucks['t'] = outer.trucks[Object.keys(outer.trucks)[0]!]!;
        });
      }),
    ).toThrow(/another edit/);
  });
});
