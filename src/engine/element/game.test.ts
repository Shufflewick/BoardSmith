import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  Game,
  Player,
  Action,
  Space,
  Card,
  Piece,
  Die,
  loop,
  eachPlayer,
  actionStep,
  sequence,
  type GameOptions,
} from '../index.js';
import { _clearShownWarnings } from '../../utils/dev.js';

class MissingActionGame extends Game<MissingActionGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create<MissingActionGame>('known').execute(() => {}),
    );
    this.setFlow({
      root: loop({
        maxIterations: 5,
        do: eachPlayer({
          do: actionStep({ actions: ['known', 'missing'] }),
        }),
      }),
    });
  }
}

class UnreachableActionGame extends Game<UnreachableActionGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create<UnreachableActionGame>('used').execute(() => {}),
    );
    this.registerAction(
      Action.create<UnreachableActionGame>('unused').execute(() => {}),
    );
    this.setFlow({
      root: loop({
        maxIterations: 5,
        do: eachPlayer({
          do: actionStep({ actions: ['used'] }),
        }),
      }),
    });
  }
}

class CorrectlyWiredGame extends Game<CorrectlyWiredGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create<CorrectlyWiredGame>('draw').execute(() => {}),
    );
    this.registerAction(
      Action.create<CorrectlyWiredGame>('play').execute(() => {}),
    );
    this.setFlow({
      root: loop({
        maxIterations: 5,
        do: eachPlayer({
          do: actionStep({ actions: ['draw', 'play'] }),
        }),
      }),
    });
  }
}

class FunctionValuedActionsGame extends Game<FunctionValuedActionsGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.setFlow({
      root: eachPlayer({
        do: actionStep({ actions: () => ['x'] }),
      }),
    });
  }
}

class DynamicallyReferencedActionGame extends Game<DynamicallyReferencedActionGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create<DynamicallyReferencedActionGame>('dynamic').execute(() => {}),
    );
    this.registerAction(
      Action.create<DynamicallyReferencedActionGame>('static').execute(() => {}),
    );
    this.setFlow({
      root: eachPlayer({
        do: actionStep({ actions: () => ['dynamic'] }),
      }),
    });
  }
}

function makeOptions(): GameOptions {
  return {
    playerCount: 2,
    playerNames: ['Alice', 'Bob'],
    seed: 'pit-03-test',
  };
}

class Ghost extends Piece<UnregisteredQueryGame> {}

class TestDeck extends Space<UnregisteredQueryGame> {}

class UnregisteredQueryGame extends Game<UnregisteredQueryGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([TestDeck, Card]);
    const deck = this.create(TestDeck, 'deck');
    deck.create(Card, 'card');
    this.setFlow({
      setup: (ctx) => {
        (ctx.game as UnregisteredQueryGame).all(Ghost);
      },
      root: eachPlayer({
        do: actionStep({ actions: [] }),
      }),
    });
  }
}

class CorrectlyRegisteredQueryGame extends Game<CorrectlyRegisteredQueryGame, Player> {
  queriedCards: Card[] = [];

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([TestDeck2]);
    const deck = this.create(TestDeck2, 'deck');
    deck.create(Card, 'card');
    this.setFlow({
      setup: (ctx) => {
        this.queriedCards = (ctx.game as CorrectlyRegisteredQueryGame).all(Card);
      },
      root: eachPlayer({
        do: actionStep({ actions: [] }),
      }),
    });
  }
}
class TestDeck2 extends Space<CorrectlyRegisteredQueryGame> {}

class TestDeck3 extends Space<UnregisteredHasQueryGame> {}

class UnregisteredHasQueryGame extends Game<UnregisteredHasQueryGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([TestDeck3, Card]);
    const deck = this.create(TestDeck3, 'deck');
    deck.create(Card, 'card');
    this.setFlow({
      setup: (ctx) => {
        (ctx.game as UnregisteredHasQueryGame).has(Ghost);
      },
      root: eachPlayer({
        do: actionStep({ actions: [] }),
      }),
    });
  }
}

class TestBagB extends Space<BuiltinBaseQueryGame> {}

class BuiltinBaseQueryGame extends Game<BuiltinBaseQueryGame, Player> {
  dieCount = -1;

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([TestBagB]);
    const bag = this.create(TestBagB, 'bag');
    bag.create(Die, 'd6');
    this.setFlow({
      setup: (ctx) => {
        this.dieCount = (ctx.game as BuiltinBaseQueryGame).all(Die).length;
      },
      root: eachPlayer({
        do: actionStep({ actions: [] }),
      }),
    });
  }
}

describe('PIT-02', () => {
  beforeEach(() => {
    _clearShownWarnings();
  });

  it('does not throw when the flow queries a built-in element class (Die) that was never explicitly registered', () => {
    const game = new BuiltinBaseQueryGame(makeOptions());
    expect(() => game.startFlow()).not.toThrow();
    expect(game.dieCount).toBe(1);
  });

  it('throws naming an element class queried but never registered during first traversal', () => {
    const game = new UnregisteredQueryGame(makeOptions());
    expect(() => game.startFlow()).toThrowError(/Ghost/);
    expect(() => new UnregisteredQueryGame(makeOptions()).startFlow()).toThrowError(
      /registerElements/,
    );
  });

  it('throws naming an element class queried only via has() but never registered during first traversal (WR-01)', () => {
    const game = new UnregisteredHasQueryGame(makeOptions());
    expect(() => game.startFlow()).toThrowError(/Ghost/);
    expect(() => new UnregisteredHasQueryGame(makeOptions()).startFlow()).toThrowError(
      /registerElements/,
    );
  });

  it('does not throw for a correctly-registered game whose flow queries a created class', () => {
    const game = new CorrectlyRegisteredQueryGame(makeOptions());
    expect(() => game.startFlow()).not.toThrow();
    expect(game.queriedCards).toHaveLength(1);
  });

  it('stops recording after the first traversal — a later query for an unregistered class does not throw', () => {
    const game = new CorrectlyRegisteredQueryGame(makeOptions());
    expect(() => game.startFlow()).not.toThrow();
    expect(() => game.all(Ghost)).not.toThrow();
    expect(game.all(Ghost)).toHaveLength(0);
  });

  it('does not leak recorded classes across games (per-game _ctx isolation)', () => {
    const registered = new CorrectlyRegisteredQueryGame(makeOptions());
    expect(() => registered.startFlow()).not.toThrow();

    const untouched = new CorrectlyRegisteredQueryGame(makeOptions());
    expect(() => untouched.startFlow()).not.toThrow();

    expect((registered as any)._ctx).not.toBe((untouched as any)._ctx);
    expect((registered as any)._ctx.classRegistry).not.toBe(
      (untouched as any)._ctx.classRegistry,
    );

    const unregistered = new UnregisteredQueryGame(makeOptions());
    expect(() => unregistered.startFlow()).toThrowError(/Ghost/);
  });
});

describe('PIT-03', () => {
  beforeEach(() => {
    _clearShownWarnings();
  });

  it('throws naming the unregistered action referenced by an actionStep', () => {
    const game = new MissingActionGame(makeOptions());
    expect(() => game.startFlow()).toThrowError(/missing/);
    expect(() => new MissingActionGame(makeOptions()).startFlow()).toThrowError(/registerActions/);
  });

  it('emits a devWarn (not a throw) for a registered action referenced by no actionStep', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const game = new UnreachableActionGame(makeOptions());

    expect(() => game.startFlow()).not.toThrow();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('unused'));

    warnSpy.mockRestore();
  });

  it('starts clean with no throw and no unreachable-action devWarn when correctly wired', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const game = new CorrectlyWiredGame(makeOptions());

    expect(() => game.startFlow()).not.toThrow();
    expect(warnSpy).not.toHaveBeenCalled();

    warnSpy.mockRestore();
  });

  it('function-valued actions escape the STATIC walk but not the runtime check (#51)', () => {
    const game = new FunctionValuedActionsGame(makeOptions());
    expect(() => game.startFlow()).toThrow(/unknown action 'x'/);
    expect(() => new FunctionValuedActionsGame(makeOptions()).startFlow()).toThrow(/registerActions/);
  });

  it('suppresses the unreachable-action devWarn when any actionStep has function-valued actions', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const game = new DynamicallyReferencedActionGame(makeOptions());

    expect(() => game.startFlow()).not.toThrow();
    expect(warnSpy).not.toHaveBeenCalled();

    warnSpy.mockRestore();
  });
});

class HandlerlessRegistrationGame extends Game<HandlerlessRegistrationGame, Player> {
  constructor(options: GameOptions) {
    super(options);
  }
}

class HandCollisionA extends Piece<CollisionGame> {}
class HandCollisionB extends Piece<CollisionGame> {}
Object.defineProperty(HandCollisionA, 'name', { value: 'Hand' });
Object.defineProperty(HandCollisionB, 'name', { value: 'Hand' });

class MinifiedA extends Piece<CollisionGame> {}
class MinifiedB extends Piece<CollisionGame> {}
Object.defineProperty(MinifiedA, 'name', { value: 'H' });
Object.defineProperty(MinifiedB, 'name', { value: 'H' });

type CollisionMode =
  | 'registerElements-collision'
  | 'registerElements-idempotent'
  | 'registerElements-builtin-override-only'
  | 'create-collision'
  | 'createElement-collision'
  | 'minified-collision';

class CollisionGame extends Game<CollisionGame, Player> {
  constructor(options: GameOptions, mode: CollisionMode) {
    super(options);
    switch (mode) {
      case 'registerElements-collision':
        this.registerElements([HandCollisionA]);
        this.registerElements([HandCollisionB]);
        break;
      case 'registerElements-idempotent':
        this.registerElements([HandCollisionA]);
        this.registerElements([HandCollisionA]);
        break;
      case 'registerElements-builtin-override-only':
        this.registerElements([HandCollisionA]);
        break;
      case 'create-collision':
        this.create(HandCollisionA, 'handA');
        this.create(HandCollisionB, 'handB');
        break;
      case 'createElement-collision':
        (this as any).createElement(HandCollisionA, 'handA');
        (this as any).createElement(HandCollisionB, 'handB');
        break;
      case 'minified-collision':
        this.create(MinifiedA, 'm1');
        this.create(MinifiedB, 'm2');
        break;
    }
  }
}

describe('SPACE-04/D25 class registry collision guard', () => {
  it('throws an actionable error naming the class when registerElements registers a DIFFERENT constructor under an already-registered (non-builtin) name', () => {
    expect(() => new CollisionGame(makeOptions(), 'registerElements-collision')).toThrowError(/Hand/);
  });

  it('does not throw when the SAME constructor is registered twice via registerElements (idempotent)', () => {
    expect(() => new CollisionGame(makeOptions(), 'registerElements-idempotent')).not.toThrow();
  });

  it('does not throw when overriding a built-in seeded name with a game class (legitimate override)', () => {
    expect(() => new CollisionGame(makeOptions(), 'registerElements-builtin-override-only')).not.toThrow();
  });

  it('throws when the lazy create() path (game-element.ts) registers a DIFFERENT constructor under an already-registered name', () => {
    expect(() => new CollisionGame(makeOptions(), 'create-collision')).toThrowError(/Hand/);
  });

  it('throws when the lazy createElement() path (game.ts internal) registers a DIFFERENT constructor under an already-registered name', () => {
    expect(() => new CollisionGame(makeOptions(), 'createElement-collision')).toThrowError(/Hand/);
  });

  it('does not throw for a minified/single-char name collision (production-bundle safety)', () => {
    expect(() => new CollisionGame(makeOptions(), 'minified-collision')).not.toThrow();
  });
});

describe('ENG-08 handler-less registration', () => {
  it('throws naming the action and pointing to .execute( when registering a .build()-terminated (handler-less) action, without ever calling startFlow()', () => {
    const game = new HandlerlessRegistrationGame(makeOptions());
    const handlerlessDef = Action.create<HandlerlessRegistrationGame>('noop-action').build();

    expect(() => game.registerAction(handlerlessDef)).toThrowError(/\.execute\(/);
    expect(() => game.registerAction(handlerlessDef)).toThrowError(/noop-action/);
  });

  it('does not throw and registers normally when the action chain ends in .execute(fn)', () => {
    const game = new HandlerlessRegistrationGame(makeOptions());
    const handlerfulDef = Action.create<HandlerlessRegistrationGame>('real-action').execute(() => {});

    expect(() => game.registerAction(handlerfulDef)).not.toThrow();
  });
});

describe('a seat number is not what makes a child a player', () => {
  class SeatBoard extends Space<SeatGame> {
    seat!: number;
  }
  class SeatGame extends Game<SeatGame, Player> {
    constructor(options: GameOptions) {
      super(options);
      this.create(SeatBoard, 'board-3', { seat: 3 });
    }
  }

  it('does not hand back a seat-tagged board as the player at that seat', () => {
    const game = new SeatGame({ playerCount: 2 });

    expect(game.getPlayer(3)).toBeUndefined();
    expect(() => game.getPlayerOrThrow(3)).toThrow();
  });

  it('agrees with game.players about who the players are', () => {
    const game = new SeatGame({ playerCount: 2 });

    expect(game.players.map(p => p.seat)).toEqual([1, 2]);
    for (const player of game.players) {
      expect(game.getPlayer(player.seat)).toBe(player);
    }
  });
});

describe('every player helper answers with the same set of players', () => {
  class Vault extends Space<NestedPlayerGame> {}
  class NestedPlayerGame extends Game<NestedPlayerGame, Player> {
    vault!: Vault;
    constructor(options: GameOptions) {
      super(options);
      this.vault = this.create(Vault, 'vault');
      this.vault.create(Player, 'ghost', { seat: 9 });
    }
  }

  const helperSeats = (game: NestedPlayerGame) => ({
    players: game.players.map(p => p.seat),
    others: game.others(game.getPlayerOrThrow(1)).map(p => p.seat),
    choices: game.playerChoices().map(c => c.value),
    nextAfter: game.nextAfter(game.getPlayerOrThrow(3))?.seat,
  });

  it('does not treat a nested Player element as a seated player', () => {
    const game = new NestedPlayerGame({ playerCount: 3 });

    expect(helperSeats(game)).toEqual({
      players: [1, 2, 3],
      others: [2, 3],
      choices: [1, 2, 3],
      nextAfter: 1,
    });
  });
});

describe('setFlow refuses keys a flow definition does not take (#617)', () => {
  // vitest strips types, so a flow can still carry isComplete/getWinners from before #503.
  const root = loop({ maxIterations: 1, do: eachPlayer({ do: actionStep({ actions: ['a'] }) }) });

  function setFlowWith(definition: Record<string, unknown>): () => void {
    const game = new Game(makeOptions());
    return () => game.setFlow(definition as unknown as Parameters<Game['setFlow']>[0]);
  }

  it.each(['isComplete', 'getWinners'])('names the removed key %s and says to declare the end on Game', (key) => {
    const run = setFlowWith({ root, [key]: () => true });
    expect(run).toThrowError(new RegExp(`\`${key}\``));
    expect(run).toThrowError(/isFinished\(\)/);
    expect(run).toThrowError(/getWinners\(\)/);
    expect(run).toThrowError(/finish\(winners\)/);
  });

  it('refuses any other unknown key, listing the keys a flow definition takes', () => {
    const run = setFlowWith({ root, onEnterPhse: () => {} });
    expect(run).toThrowError(/`onEnterPhse`/);
    expect(run).toThrowError(/root, setup, onEnterPhase, onExitPhase/);
  });

  it('accepts every key FlowDefinition declares', () => {
    const run = setFlowWith({ root, setup: () => {}, onEnterPhase: () => {}, onExitPhase: () => {} });
    expect(run).not.toThrow();
  });
});

describe('settings.playerNames (#757)', () => {
  it('fills a short list the way the players are named, so the two always agree', () => {
    const game = new Game({ playerCount: 3, playerNames: ['Alice'] });
    expect(game.settings.playerNames).toEqual(['Alice', 'Player 2', 'Player 3']);
    expect(game.players.map((p) => p.name)).toEqual(game.settings.playerNames);
  });

  it('keeps its own copy, so changing the caller\'s array later does not reach the game', () => {
    const names = ['Alice', 'Bob'];
    const game = new Game({ playerCount: 2, playerNames: names });
    names[0] = 'Mallory';
    expect(game.settings.playerNames).toEqual(['Alice', 'Bob']);
  });
});

describe('a failed restoreFlowState keeps the flow that was running (#757)', () => {
  class TwoStepGame extends Game<TwoStepGame, Player> {
    constructor(options: GameOptions) {
      super(options);
      this.registerAction(Action.create<TwoStepGame>('go').execute(() => {}));
      this.setFlow({ root: sequence(actionStep({ actions: ['go'] }), actionStep({ actions: ['go'] })) });
    }
  }

  it('throws, and the game still answers from its previous flow position', async () => {
    const game = await new TwoStepGame(makeOptions()).ready();
    game.startFlow();
    const before = game.getFlowState();
    const broken = { ...before!, position: { ...before!.position, path: [99] } };

    expect(() => game.restoreFlowState(broken)).toThrowError(/Flow position invalid/);
    expect(game.getFlowState()).toEqual(before);
  });
});

describe('playerChoices labels a seat with no name by its seat (#1044)', () => {
  it('reads "Player 1", the name every other surface shows for that seat', () => {
    const game = new Game({ playerCount: 2, playerNames: ['', 'Bob'] });
    expect(game.playerChoices().map((c) => c.label)).toEqual(['Player 1', 'Bob']);
  });
});
