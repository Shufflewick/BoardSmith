import { describe, expect, it } from 'vitest';
import { checkHiddenInformation, defineSchema, offers, piece, play, rulesFor, start, value, zone } from './index.js';
import { checkHostedWorld } from './testing.js';

// A world where every seat may tap, counting how often the rules are asked who may and whether a seat may now.
function crowd(seats: number) {
  const asked = { who: 0, when: new Map<number, number>() };
  const rules = rulesFor(defineSchema({ taps: value<number>(), open: value<boolean>() }));
  const everyone = (_: unknown, count: number) => {
    asked.who += 1;
    return Array.from({ length: count }, (_, k) => k + 1);
  };
  const tap = rules
    .move({
      label: 'Tap',
      who: everyone,
      when: ({ seat }) => {
        asked.when.set(seat, (asked.when.get(seat) ?? 0) + 1);
        return true;
      },
    })
    .apply(({ draft }) => {
      draft.taps += 1;
    });
  const open = rules.move({ label: 'Open', who: () => 1 }).apply(({ draft }) => {
    draft.open = true;
  });
  const enter = rules.move({ label: 'Enter', who: (state) => (state.open ? [2] : []) }).apply(() => {});
  const game = rules.world({ name: 'Crowd', seats, setup: () => ({ taps: 0, open: false }), moves: { tap, open, enter } });
  return { game, asked };
}

describe('a world of many seats', () => {
  it("asks each move's who once to list every seat's moves, however many seats there are", () => {
    const whoCalls = (seats: number) => {
      const { game, asked } = crowd(seats);
      const { state } = start(game, { seed: 'crowd', seats });
      asked.who = 0;
      offers(game, state);
      return asked.who;
    };
    expect(whoCalls(40)).toBe(whoCalls(3));
  });

  it("raises only the mover's step, as a host does, even when the move changes another seat's moves", () => {
    const { game } = crowd(3);
    const { state } = start(game, { seed: 'crowd', seats: 3 });
    const played = play(game, state, { seat: 1, move: 'open', picks: {}, step: state.steps[1]! });
    if (!played.ok) throw new Error(played.reason);
    expect(offers(game, played.state)[2]!.moves.map((offer) => offer.move)).toContain('enter');
    expect(played.state.steps).toEqual({ ...state.steps, 1: state.steps[1]! + 1 });
  });

  it('works out what the hidden-information check inspects for the watched seat alone', () => {
    const { game, asked } = crowd(6);
    offers(game, start(game, { seed: 'crowd', seats: 6 }).state);
    const oneListing = asked.when.get(1)!;
    asked.when.clear();
    // With no move to play, the check lists every seat once only to see whether the world has ended.
    checkHiddenInformation(game, { seats: 6, watched: 1, games: 1, plies: 0 });
    const counts = [...asked.when.values()].sort((a, b) => a - b);
    expect(counts.slice(0, -1)).toEqual([oneListing, oneListing, oneListing, oneListing, oneListing]);
    expect(counts.at(-1)).toBeGreaterThan(oneListing);
  });

  it('asks seats one at a time in the hosted check until one has a move to make', () => {
    const askedIn = (moves: number) => {
      const { game, asked } = crowd(6);
      checkHostedWorld(game, { moves, games: 0 });
      return asked.when;
    };
    const one = askedIn(1);
    const two = askedIn(2);
    expect([...two].filter(([seat, times]) => times > (one.get(seat) ?? 0)).length).toBe(1);
  });

  it("still fails a world where one seat's when reads what that seat cannot see, at the first position and after the last move", () => {
    const rules = rulesFor(defineSchema({ opened: value<boolean>(), rooms: zone(piece({ seenBy: value<number[]>(), visitors: value<number>() }), { see: 'each' }) }));
    const seats = Array.from({ length: 30 }, (_, k) => k + 1);
    const rooms = { a: { seenBy: seats, visitors: 0 }, b: { seenBy: seats.slice(1), visitors: 0 } };
    const wait = rules.move({ label: 'Wait', who: () => seats.slice(1) }).apply(() => {});
    const peek = rules.move({ label: 'Peek', who: () => 1, when: ({ state }) => (state.rooms['b']!.visitors > 0 ? true : 'Nobody has been to b.') }).apply(() => {});
    const always = rules.world({ name: 'Always', seats: 30, setup: () => ({ opened: false, rooms }), moves: { wait, peek } });
    expect(() => checkHostedWorld(always, { moves: 0, games: 0 })).toThrow("In the hosted world after 0 moves: A move's who or when read rooms/b, which seat 1 does not see.");
    const open = rules.move({ label: 'Open', who: () => seats }).apply(({ draft }) => {
      draft.opened = true;
    });
    const late = rules.move({ label: 'Peek', who: () => 1, when: ({ state }) => (!state.opened ? 'Closed.' : state.rooms['b']!.visitors > 0 ? true : 'Nobody has been to b.') }).apply(() => {});
    const opening = rules.world({ name: 'Opening', seats: 30, setup: () => ({ opened: false, rooms }), moves: { open, late } });
    expect(() => checkHostedWorld(opening, { moves: 1, games: 0 })).toThrow("In the hosted world after 1 moves: A move's who or when read rooms/b, which seat 1 does not see.");
  });
});
