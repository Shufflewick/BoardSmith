import { describe, it, expect } from 'vitest';
import { createHeadlessSession } from './headless-session.js';
import { eachPlayerFixtureDefinition } from '../session/testing/fixtures/each-player-fixture.js';
import { Game, Player, Action, Space, Deck, Card, actionStep, eachPlayer, loop, type GameOptions } from '../engine/index.js';
import type { GameDefinitionLike } from '../session/stateless-ops.js';
import { selectGameOptions } from '../session/game-option-selection.js';
import type { GameStateSnapshot } from '../runtime/index.js';

class RollGame extends Game<RollGame, Player> {
  lastRoll = 0;

  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create('roll').execute(() => {
        this.lastRoll = Math.floor(this.random() * 6) + 1;
        return { success: true };
      }),
    );
    this.setFlow({
      root: loop({
        maxIterations: 10,
        do: actionStep({ actions: ['roll'], player: (ctx) => ctx.game.getPlayer(1)! , turnScope: 'restart' }),
      }),
    });
  }
}

const rollGameDef: GameDefinitionLike = {
  gameClass: RollGame,
  gameType: 'roll',
  minPlayers: 1,
  maxPlayers: 1,
};

describe('createHeadlessSession (public path)', () => {
  it('is deterministic: the same seed + same op sequence yields identical broadcasts', async () => {
    const opts = { playerCount: 1, seed: 'headless-demo-seed' };
    const sessionA = createHeadlessSession(rollGameDef, opts);
    const sessionB = createHeadlessSession(rollGameDef, opts);

    await sessionA.start();
    await sessionB.start();

    // Broadcasts carry wall-clock history timestamps, so only the seeded draw is compared.
    function lastRoll(res: { playerViews: Array<{ state: { view: { attributes: { lastRoll: number } } } }> }) {
      return res.playerViews[0].state.view.attributes.lastRoll;
    }

    const rollsA: number[] = [];
    const rollsB: number[] = [];
    for (let i = 0; i < 3; i++) {
      const resultA = await sessionA.send(1, { type: 'action', actionName: 'roll', player: 1, args: {} });
      const resultB = await sessionB.send(1, { type: 'action', actionName: 'roll', player: 1, args: {} });
      expect(resultA.success).toBe(true);
      expect(resultB.success).toBe(true);
      rollsA.push(lastRoll(resultA as never));
      rollsB.push(lastRoll(resultB as never));
    }

    expect(rollsA).toEqual(rollsB);
    expect(new Set(rollsA).size).toBeGreaterThan(1);
  });

  it('drives bot seats without an explicit send() for that seat', async () => {
    const opts = { playerCount: 2, seed: 'bot-seat-seed' };
    const session = createHeadlessSession(eachPlayerFixtureDefinition, opts, [{ seat: 2, level: 'easy' }]);
    await session.start();

    const broadcastsBefore = session.broadcasts.length;

    const result = await session.send(1, { type: 'action', actionName: 'pass', player: 1, args: {} });
    expect(result.success).toBe(true);

    expect(session.broadcasts.length).toBeGreaterThan(broadcastsBefore + 1);

    const lastBroadcast = session.broadcasts[session.broadcasts.length - 1] as Array<{
      flowState?: { currentPlayer?: number };
    }>;
    expect(lastBroadcast[0]?.flowState?.currentPlayer).toBe(1);
  });

  it('round-trips a valid action op: send() resolves with success:true', async () => {
    const opts = { playerCount: 1, seed: 'roundtrip-seed' };
    const session = createHeadlessSession(rollGameDef, opts);
    await session.start();

    const result = await session.send(1, { type: 'action', actionName: 'roll', player: 1, args: {} });
    expect(result.success).toBe(true);
  });
});

class TallyGame extends Game<TallyGame, Player> {
  tallies: number[] = [0, 0];
  step: number;

  constructor(options: GameOptions & { step?: number }) {
    super(options);
    this.step = options.step ?? 1;
    this.registerAction(
      Action.create('add').execute((_args, ctx) => {
        this.tallies[ctx.player.seat - 1] += this.step;
        return { success: true };
      }),
    );
    this.setFlow({
      root: loop({ maxIterations: 20, do: eachPlayer({ do: actionStep({ actions: ['add'] }) }) }),
    });
  }
}

const tallyGameDef = { gameClass: TallyGame, gameType: 'tally', minPlayers: 2, maxPlayers: 2 };

function talliesIn(state: { view: unknown }): number[] {
  return (state.view as { attributes: { tallies: number[] } }).attributes.tallies;
}

describe('createHeadlessSession as a test harness (#529)', () => {
  it("reads a seat's state of record after a move", async () => {
    const session = createHeadlessSession(tallyGameDef, { playerCount: 2, seed: 'harness' });
    await session.start();
    expect(session.playerState(1).isMyTurn).toBe(true);

    const result = await session.send(1, { type: 'action', actionName: 'add', player: 1, args: {} });
    expect(result.success).toBe(true);

    const seat1 = session.playerState(1);
    expect(seat1.isMyTurn).toBe(false);
    expect(talliesIn(seat1)).toEqual([1, 0]);
    expect(session.playerState(2).isMyTurn).toBe(true);
  });

  it('refuses to read a seat that is not at the table, or a table that has not started', async () => {
    const session = createHeadlessSession(tallyGameDef, { playerCount: 2, seed: 'harness' });
    expect(() => session.playerState(1)).toThrow(/start\(\)/);
    await session.start();
    expect(() => session.playerState(3)).toThrow(/seats 1 to 2/);
  });

  it('reads the game as it stands now, typed as the game class, as a copy', async () => {
    const session = createHeadlessSession(tallyGameDef, { playerCount: 2, seed: 'harness' });
    await session.start();
    await session.send(1, { type: 'action', actionName: 'add', player: 1, args: {} });

    const game: TallyGame = session.readGame();
    expect(game.tallies).toEqual([1, 0]);

    game.tallies[0] = 99;
    expect(session.readGame().tallies).toEqual([1, 0]);
  });

  it('arranges a position that the next move and every seat then see', async () => {
    const session = createHeadlessSession(tallyGameDef, { playerCount: 2, seed: 'harness' });
    await session.start();

    await session.arrange((game) => {
      game.tallies = [10, 20];
    });
    expect(talliesIn(session.playerState(2))).toEqual([10, 20]);

    await session.send(1, { type: 'action', actionName: 'add', player: 1, args: {} });
    expect(session.readGame().tallies).toEqual([11, 20]);
  });

  it('keeps a container order set on an instance across the restore every move makes (#1966)', async () => {
    class PileGame extends TallyGame {
      constructor(options: GameOptions) {
        super(options);
        this.registerElements([Space, Deck, Card]);
        this.create(Space, 'pile').setOrder('stacking');
        this.create(Deck, 'deck').setOrder('normal');
        const supply = this.create(Space, 'supply');
        for (const name of ['A', 'B', 'C', 'D', 'E', 'F']) supply.create(Card, name);
      }
    }
    const session = createHeadlessSession(
      { gameClass: PileGame, gameType: 'pile', minPlayers: 2, maxPlayers: 2 },
      { playerCount: 2, seed: 'harness' },
    );
    await session.start();

    for (const [card, into] of [['A', 'pile'], ['B', 'pile'], ['C', 'pile'], ['D', 'deck'], ['E', 'deck'], ['F', 'deck']]) {
      await session.arrange((game) => game.first(Card, card)!.putInto(game.first(into)!));
    }

    const game = session.readGame();
    expect(game.first(Space, 'pile')!.all(Card).map((c) => c.name)).toEqual(['C', 'B', 'A']);
    expect(game.first(Deck, 'deck')!.all(Card).map((c) => c.name)).toEqual(['D', 'E', 'F']);
  });

  it('offers no action once an arranged position finishes the game, as the server refuses one (#1427)', async () => {
    const session = createHeadlessSession(tallyGameDef, { playerCount: 2, seed: 'harness' });
    await session.start();

    await session.arrange((game) => {
      game.finish([game.getPlayer(1)!]);
    });

    const seat1 = session.playerState(1);
    expect(seat1.isMyTurn).toBe(false);
    expect(seat1.availableActions).toEqual([]);
    expect(seat1.actionMetadata).toBeUndefined();
    const result = await session.send(1, { type: 'action', actionName: 'add', player: 1, args: {} });
    expect(result.success).toBe(false);
  });

  it("offers what the arranged position allows, not what the step offered before the edit (#2040)", async () => {
    class GatedGame extends Game<GatedGame, Player> {
      open = true;
      constructor(options: GameOptions) {
        super(options);
        this.registerAction(Action.create('gated').condition({ 'the gate is open': (ctx) => ctx.game.open }).execute(() => ({ success: true })));
        this.registerAction(Action.create('pass').execute(() => ({ success: true })));
        this.setFlow({ root: loop({ maxIterations: 20, do: actionStep({ actions: ['gated', 'pass'] }) }) });
      }
    }
    const session = createHeadlessSession(
      { gameClass: GatedGame, gameType: 'gated', minPlayers: 1, maxPlayers: 1 },
      { playerCount: 1, seed: 'harness' },
    );
    await session.start();

    await session.arrange((game) => {
      game.open = false;
    });
    expect(session.readGame().getFlowState()?.availableActions).toEqual(['pass']);

    await session.arrange((game) => {
      game.open = true;
    });
    expect(session.readGame().getFlowState()?.availableActions).toEqual(['gated', 'pass']);
    expect(session.playerState(1).availableActions).toEqual(['gated', 'pass']);
  });

  it("finishes the game when an arranged position meets the game's own isFinished() (#1427)", async () => {
    class FirstToTenGame extends TallyGame {
      override isFinished(): boolean {
        return this.tallies.some((t) => t >= 10);
      }
    }
    const session = createHeadlessSession(
      { gameClass: FirstToTenGame, gameType: 'first-to-ten', minPlayers: 2, maxPlayers: 2 },
      { playerCount: 2, seed: 'harness' },
    );
    await session.start();

    await session.arrange((game) => {
      game.tallies = [10, 0];
    });

    expect(session.readGame().phase).toBe('finished');
    expect(session.playerState(1).isMyTurn).toBe(false);
    expect(session.playerState(1).availableActions).toEqual([]);
  });

  it("starts the game with the players' names and a chosen game option", async () => {
    const options = selectGameOptions({ step: { type: 'number', label: 'Step', default: 1 } }, { step: 5 });
    const session = createHeadlessSession(tallyGameDef, {
      playerCount: 2,
      seed: 'harness',
      playerNames: ['Alice', 'Bob'],
      options,
    });
    await session.start();
    await session.send(1, { type: 'action', actionName: 'add', player: 1, args: {} });

    const game = session.readGame();
    expect(game.tallies).toEqual([5, 0]);
    expect(game.getPlayer(2)!.name).toBe('Bob');
  });
});

describe('createHeadlessSession with teaching locked (#529)', () => {
  const LOCKOUT = 'Teaching features are disabled for this session.';

  it('refuses the demo and tells every seat', async () => {
    const session = createHeadlessSession(tallyGameDef, { playerCount: 2, seed: 'locked', teachingDisabled: true });
    await session.start();

    await expect(session.send(1, { type: 'demoStart' })).rejects.toThrow(LOCKOUT);
    expect(session.playerState(1).teachingDisabled).toBe(true);
  });

  it('refuses to create the table in tutorial mode', async () => {
    const session = createHeadlessSession(tallyGameDef, { playerCount: 2, seed: 'locked', teachingDisabled: true, tutorial: true });

    await expect(session.start()).rejects.toThrow(/Teaching features are disabled/);
  });

  it('leaves teaching on by default', async () => {
    const session = createHeadlessSession(tallyGameDef, { playerCount: 2, seed: 'unlocked' });
    await session.start();
    expect(session.playerState(1).teachingDisabled).not.toBe(true);
  });
});

describe('host-only ops through send (#1109)', () => {
  it('does not compile, and the host refuses them at run time', async () => {
    const session = createHeadlessSession(tallyGameDef, { playerCount: 2, seed: 'host-only' });
    await session.start();
    const results = [
      // @ts-expect-error start is host-only: use session.start()
      await session.send(1, { type: 'start' }),
      // @ts-expect-error restoreEarlier is host-only: use session.arrange()
      await session.send(1, { type: 'restoreEarlier', snapshot: {} as GameStateSnapshot }),
      // @ts-expect-error botSuggest is host-only: the session wakes bot seats itself
      await session.send(1, { type: 'botSuggest', seats: [{ seat: 2 }] }),
    ];
    expect(results.map((r) => r.success)).toEqual([false, false, false]);
  });
});

describe('a restore that lands on a bot seat\'s turn (#915)', () => {
  async function parkedOnBotTurn(seed: string) {
    const session = createHeadlessSession(tallyGameDef, { playerCount: 2, seed });
    await session.start();
    await session.send(1, { type: 'action', actionName: 'add', player: 1, args: {} });
    session.makeSeatBot(2);
    return session;
  }

  it('wakes the bot when a restoreEarlier goes back to its turn', async () => {
    const session = createHeadlessSession(tallyGameDef, { playerCount: 2, seed: 'restore-bot' });
    await session.start();
    await session.send(1, { type: 'action', actionName: 'add', player: 1, args: {} });
    const botsTurn = session.host.snapshot;
    await session.send(2, { type: 'action', actionName: 'add', player: 2, args: {} });
    session.makeSeatBot(2);

    const result = await session.host.restoreEarlier(botsTurn!);
    await session.host.settled();

    expect(result.success).toBe(true);
    expect(session.readGame().tallies).toEqual([1, 1]);
    expect(session.playerState(1).isMyTurn).toBe(true);
  });

  it('lets the bot reply to an arranged position before arrange resolves', async () => {
    const session = await parkedOnBotTurn('arrange-bot');

    await session.arrange((game) => {
      game.tallies = [10, 20];
    });

    expect(session.readGame().tallies).toEqual([10, 21]);
    expect(session.playerState(1).isMyTurn).toBe(true);
  });

  it("wakes no bot when the arranged position is a human's turn", async () => {
    const session = createHeadlessSession(tallyGameDef, { playerCount: 2, seed: 'arrange-human' }, [{ seat: 2 }]);
    await session.start();

    await session.arrange((game) => {
      game.tallies = [10, 20];
    });

    expect(session.readGame().tallies).toEqual([10, 20]);
    expect(session.playerState(1).isMyTurn).toBe(true);
  });
});
