import { describe, it, expect } from 'vitest';
import {
  Game,
  Piece,
  Player,
  Space,
  actionTempState,
  type ElementJSON,
  type GameOptions,
  type VisibilityMode,
} from '../index.js';
import { fillPlaceholders, placeholderIdOf, sharePlaceholders } from './seat-placeholders.js';

class Stall extends Space<PlazaGame> {
  goods = 0;

  static serializations = 0;

  override toJSON(): ElementJSON {
    Stall.serializations += 1;
    return super.toJSON();
  }
}

class Purse extends Piece<PlazaGame> {
  coins = 0;
}

class PlazaGame extends Game<PlazaGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Stall, Purse]);
  }
}

const SEATS = 4;

function newPlaza(): PlazaGame {
  const game = new PlazaGame({ playerCount: SEATS, seed: 'plaza', elementIdKey: '00000000000000a4' });
  const square = game.create(Stall, 'square', { goods: 9 });
  square.create(Stall, 'baker', { goods: 3 });
  square.create(Stall, 'smith', { goods: 5 });
  for (let seat = 1; seat <= SEATS; seat += 1) {
    const purse = game.create(Purse, `purse-${seat}`, { coins: seat });
    purse.player = game.players[seat - 1];
    purse.showOnlyTo(seat);
  }
  Stall.serializations = 0;
  return game;
}

const seatsOf = (count: number): number[] =>
  Array.from({ length: count }, (_unused, index) => index + 1);

describe('#408 -- one serialization answers a whole audience', () => {
  it('gives every seat exactly what asking one seat at a time gives it', () => {
    const one = newPlaza();
    const apart = seatsOf(SEATS).map((seat) => one.toJSONForPlayer(seat));

    const many = newPlaza();
    const together = many.toJSONForPlayers(seatsOf(SEATS));

    expect(together).toEqual(apart);
  });

  it('still hides each seat\'s own purse from everybody else', () => {
    // Its own case: toEqual above would also pass if the projection leaked to every seat alike.
    const game = newPlaza();
    const views = game.toJSONForPlayers(seatsOf(SEATS));
    for (const [index, view] of views.entries()) {
      const purses = (view.children ?? []).filter((child) => child.className === 'Purse');
      const mine = purses.filter((purse) => purse.attributes.coins !== undefined);
      expect(mine.map((purse) => purse.attributes.coins), `seat ${index + 1}`).toEqual([index + 1]);
    }
  });

  it('serializes the tree once for the whole audience instead of once per seat', () => {
    const perSeat = newPlaza();
    for (const seat of seatsOf(SEATS)) perSeat.toJSONForPlayer(seat);
    const apart = Stall.serializations;

    const batched = newPlaza();
    batched.toJSONForPlayers(seatsOf(SEATS));
    const together = Stall.serializations;

    expect(apart, 'one call per seat serializes the tree once per seat').toBe(3 * SEATS);
    expect(
      together,
      `Describing the plaza to ${SEATS} seats in one call serialized it ${together / 3} times. ` +
        'The full-fidelity pass has no seat in it, so an audience of any size is one pass.',
    ).toBe(3);
  });

  it('serializes once per seat for a game that rewrites its own player view', () => {
    // playerView may rewrite in place and a batch shares attribute bags, so such a game projects seat by seat.
    class RewritingPlaza extends PlazaGame {
      static override playerView = (state: ElementJSON, seat: number | null): ElementJSON => {
        state.attributes = { ...state.attributes, lookedAt: seat };
        return state;
      };
    }
    const game = new RewritingPlaza({ playerCount: SEATS, seed: 'plaza' });
    game.create(Stall, 'square', { goods: 9 });
    Stall.serializations = 0;

    const views = game.toJSONForPlayers(seatsOf(SEATS));

    expect(views.map((view) => view.attributes.lookedAt)).toEqual(seatsOf(SEATS));
    expect(Stall.serializations, 'one pass per seat, because the hook may write').toBe(SEATS);
  });
});

describe("#408/#411/#413 -- which seats hold the same projection", () => {
  function split(audience: readonly number[], keyOf: readonly string[]): number[][] {
    const groups = new Map<string, number[]>();
    for (const [index, key] of keyOf.entries()) {
      const held = groups.get(key);
      if (held === undefined) groups.set(key, [audience[index]!]);
      else held.push(audience[index]!);
    }
    return [...groups.values()].sort((a, b) => a[0]! - b[0]!);
  }

  function grouping(
    game: PlazaGame,
    audience: readonly number[] = [1, 2],
  ): { predicted: number[][] | null; observed: number[][] } {
    const signatures = game.projectionSignaturesFor(audience);
    const bodies = audience.map((seat) => {
      const shownAs = new Map<number, number>();
      const own = game.toJSONForPlayer(seat, shownAs);
      const shared = sharePlaceholders(own, shownAs, game);
      const ids = shared.cards.map((card) => placeholderIdOf(card, seat));
      expect(fillPlaceholders(shared.view, ids), `seat ${seat}'s ids put its own view back`).toEqual(own);
      return JSON.stringify(shared.view);
    });
    return {
      predicted: signatures === null ? null : split(audience, signatures),
      observed: split(audience, bodies),
    };
  }

  function newSquare(): PlazaGame {
    const game = new PlazaGame({ playerCount: SEATS, seed: 'square' });
    const square = game.create(Stall, 'square', { goods: 9 });
    square.create(Stall, 'baker', { goods: 3 });
    return game;
  }

  it("puts a whole audience in one group for a world that declares nothing", () => {
    const { predicted, observed } = grouping(newSquare());
    expect(observed, "two seats really do see the same square").toEqual([[1, 2]]);
    expect(predicted).toEqual([[1, 2]]);
  });

  it("splits an audience over one individually hidden element, and is right", () => {
    const game = newSquare();
    game.first(Stall, 'baker')!.showOnlyTo(1);
    const { predicted, observed } = grouping(game);
    expect(observed).toEqual([[1], [2]]);
    expect(predicted).toEqual([[1], [2]]);
  });

  it("puts every seat of a zone they may all see into one group, and is right", () => {
    const game = newSquare();
    game.first(Stall, 'square')!.addZoneVisibleTo(...seatsOf(SEATS));
    const { predicted, observed } = grouping(game, seatsOf(SEATS));
    expect(observed, "a granted roster is redacted to a grant, not to a seat").toEqual([
      seatsOf(SEATS),
    ]);
    expect(predicted).toEqual([seatsOf(SEATS)]);
  });

  it("splits a partly-granted room into the granted and the ungranted, and is right", () => {
    const game = newSquare();
    const square = game.first(Stall, 'square')!;
    square.contentsHidden();
    square.addZoneVisibleTo(1, 2);
    const { predicted, observed } = grouping(game, seatsOf(SEATS));
    expect(observed, "two answers, however many seats are asking").toEqual([[1, 2], [3, 4]]);
    expect(predicted).toEqual([[1, 2], [3, 4]]);
  });

  it("still shares nothing between the granted and the ungranted", () => {
    const game = newSquare();
    const square = game.first(Stall, 'square')!;
    square.contentsHidden();
    square.addZoneVisibleTo(1, 2);
    const inside = JSON.stringify(game.toJSONForPlayer(1));
    const outside = JSON.stringify(game.toJSONForPlayer(3));
    expect(inside).toBe(JSON.stringify(game.toJSONForPlayer(2)));
    expect(inside).not.toBe(outside);
    expect(inside.includes('baker')).toBe(true);
    expect(outside.includes('baker'), 'an ungranted seat sees no contents').toBe(false);
  });

  it("never gives a seat shown the contents the body of a seat shown nothing", () => {
    for (const granted of [[1], [1, 2], [1, 2, 3], [2, 4]]) {
      const game = newSquare();
      const square = game.first(Stall, 'square')!;
      square.contentsHidden();
      square.addZoneVisibleTo(...granted);
      const audience = seatsOf(SEATS);
      const signatures = game.projectionSignaturesFor(audience)!;
      expect(signatures, `granted ${granted}`).not.toBe(null);
      for (const group of split(audience, signatures)) {
        const shown = group.map((seat) =>
          JSON.stringify(game.toJSONForPlayer(seat)).includes('baker'),
        );
        expect(
          new Set(shown).size,
          `granted ${granted}: a group held both a seat shown the room and one shown nothing`,
        ).toBe(1);
      }
    }
  });

  it("names no other seat in anybody's view of a scoped room", () => {
    const game = newSquare();
    const square = game.first(Stall, 'square')!;
    square.contentsHidden();
    square.addZoneVisibleTo(1, 2, 3);
    for (const seat of seatsOf(SEATS)) {
      const body = JSON.stringify(game.toJSONForPlayer(seat));
      expect(body.includes('addPlayers'), `seat ${seat}`).toBe(false);
      expect(body.includes('exceptPlayers'), `seat ${seat}`).toBe(false);
    }
    expect(JSON.stringify(game.toJSON()).includes('addPlayers')).toBe(true);
  });

  it("collapses a scoped square from one body per seat to one body", () => {
    const game = newSquare();
    game.first(Stall, 'square')!.contentsHidden();
    game.first(Stall, 'square')!.addZoneVisibleTo(...seatsOf(SEATS));
    const bodies = new Set(
      game.toJSONForPlayers(seatsOf(SEATS)).map((view) => JSON.stringify(view)),
    );
    expect(
      bodies.size,
      `${SEATS} seats granted the same room held ${bodies.size} distinct bodies.`,
    ).toBe(1);
  });

  it("refuses for a class that withholds attributes from non-owners, and is right to", () => {
    class Strongbox extends Stall {
      static override visibleAttributes = ['name'];
    }
    class StrongboxPlaza extends PlazaGame {
      constructor(options: GameOptions) {
        super(options);
        this.registerElements([Strongbox]);
      }
    }
    const game = new StrongboxPlaza({ playerCount: SEATS, seed: 'square' });
    const box = game.create(Strongbox, 'box', { goods: 4 });
    box.player = game.players[0];
    const { predicted, observed } = grouping(game);
    expect(observed).toEqual([[1], [2]]);
    expect(predicted, 'ownership is not in the visibility state').toBe(null);
  });

  it("refuses for an owner-only zone, and is right to", () => {
    const game = newSquare();
    const square = game.first(Stall, 'square')!;
    square.setZoneVisibility('owner');
    square.player = game.players[0];
    const { predicted, observed } = grouping(game);
    expect(observed).toEqual([[1], [2]]);
    expect(predicted).toBe(null);
  });

  it("refuses for an owner-only zone even where every seat is DENIED it", () => {
    const game = newSquare();
    const square = game.first(Stall, 'square')!;
    square.setZoneVisibility('owner');
    square.player = game.players[0];
    square.hideContentsFrom(1, 2);
    const { predicted, observed } = grouping(game);
    expect(observed, 'both denied seats are shown placeholders').toEqual([[1, 2]]);
    expect(predicted).toBe(null);
  });

  it("puts every seat shown a count-only pile in one group, each with ids of its own (#1207)", () => {
    const game = newSquare();
    game.first(Stall, 'square')!.contentsCountOnly();
    const audience = seatsOf(SEATS);
    const { predicted, observed } = grouping(game, audience);
    expect(observed).toEqual([audience]);
    expect(predicted).toEqual([audience]);
    const ids = audience.map((seat) => {
      const shownAs = new Map<number, number>();
      game.toJSONForPlayer(seat, shownAs);
      return [...shownAs.values()];
    });
    expect(new Set(ids.flat()).size, 'no two seats share a placeholder id').toBe(ids.flat().length);
  });

  it("refuses for a game that rewrites its own player view", () => {
    class Rewriting extends PlazaGame {
      static override playerView = (state: ElementJSON, seat: number | null): ElementJSON => ({
        ...state,
        attributes: { ...state.attributes, lookedAt: seat },
      });
    }
    const game = new Rewriting({ playerCount: SEATS, seed: 'square' });
    game.create(Stall, 'square', { goods: 9 });
    const { predicted, observed } = grouping(game);
    expect(observed).toEqual([[1], [2]]);
    expect(predicted).toBe(null);
  });

  it("refuses while a seat holds an actionTempState value (#716)", () => {
    const game = newSquare();
    actionTempState(game, game.getPlayer(1)!, 'peek').set('cardId', 'AS');
    const { predicted, observed } = grouping(game);
    expect(observed).toEqual([[1], [2]]);
    expect(predicted).toBe(null);
  });

  it("groups seats again once the last actionTempState value is cleared (#725)", () => {
    const game = newSquare();
    actionTempState(game, game.getPlayer(1)!, 'peek').set('cardId', 'AS');
    actionTempState(game, game.getPlayer(1)!, 'peek').clear();
    expect(game.settings._actionTemp).toBeUndefined();
    const { predicted, observed } = grouping(game);
    expect(observed).toEqual([[1, 2]]);
    expect(predicted).toEqual([[1, 2]]);
  });

  it("keeps refusing while another seat still holds a value after one clears (#725)", () => {
    const game = newSquare();
    actionTempState(game, game.getPlayer(1)!, 'peek').set('cardId', 'AS');
    actionTempState(game, game.getPlayer(3)!, 'peek').set('cardId', 'KH');
    actionTempState(game, game.getPlayer(1)!, 'peek').clear();
    expect(game.settings._actionTemp).toEqual({ 3: { peek: { cardId: 'KH' } } });
    const { predicted, observed } = grouping(game);
    expect(observed).toEqual([[1, 2]]);
    expect(predicted).toBe(null);
  });

  it("refuses while an animation event is addressed to one seat", () => {
    const game = newSquare();
    game.animateTo(1, 'whisper', { to: 'seat one' });
    const { predicted, observed } = grouping(game);
    expect(observed).toEqual([[1], [2]]);
    expect(predicted).toBe(null);
  });

  function everyScoping(): { where: string; apply: (game: PlazaGame) => void }[] {
    const MODES: VisibilityMode[] = ['all', 'owner', 'hidden', 'count-only'];
    const ROSTERS: number[][] = [[], [1], [1, 2], [2, 3], [1, 2, 3]];
    const scope = (
      mode: VisibilityMode,
      granted: number[],
      denied: number[],
      owned: boolean,
      onZone: boolean,
    ): { where: string; apply: (game: PlazaGame) => void } => ({
      where:
        `mode ${mode} granted ${granted} denied ${denied} ` +
        `${owned ? 'owned' : 'unowned'} on ${onZone ? 'the zone' : 'an element'}`,
      apply: (game: PlazaGame): void => {
        const square = game.first(Stall, 'square')!;
        if (owned) square.player = game.players[0];
        if (onZone) {
          square.setZoneVisibility(mode);
          if (granted.length > 0) square.addZoneVisibleTo(...granted);
          if (denied.length > 0) square.hideContentsFrom(...denied);
          return;
        }
        const baker = game.first(Stall, 'baker')!;
        baker.setVisibility(mode);
        if (granted.length > 0) baker.addVisibleTo(...granted);
        if (denied.length > 0) baker.hideFrom(...denied);
      },
    });
    return MODES.flatMap((mode) =>
      ROSTERS.flatMap((granted) =>
        ROSTERS.flatMap((denied) =>
          [false, true].flatMap((owned) =>
            [false, true].map((onZone) => scope(mode, granted, denied, owned, onZone)),
          ),
        ),
      ),
    );
  }

  it("never groups two seats that see different things, over every scoping there is", () => {
    const audience = seatsOf(SEATS);
    let grouped = 0;
    let refused = 0;
    for (const { where, apply } of everyScoping()) {
      const game = newSquare();
      apply(game);
      const { predicted, observed } = grouping(game, audience);
      if (predicted === null) {
        refused += 1;
        continue;
      }
      grouped += 1;
      expect(
        predicted,
        `${where}: the grouping does not match how the projections really fell. ` +
          "Coarser than the bodies means seats were grouped that see different things; " +
          "finer means a body is being encoded more than once.",
      ).toEqual(observed);
    }
    expect(grouped, 'the sweep really did group things').toBeGreaterThan(0);
    expect(refused, 'and really did refuse things').toBeGreaterThan(0);
  });
});
