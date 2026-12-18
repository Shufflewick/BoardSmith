import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Piece,
  Space,
  Action,
  actionStep,
  flowBoundaryKey,
  type BoundaryKeyState,
  type GameOptions,
} from '../index.js';
import { executeOp, type GameDefinitionLike } from '../../session/index.js';
import { createHeadlessSession } from '../../testing/headless-session.js';
import { GameRunner } from '../../runtime/index.js';
import { succeeded, refused } from '../../session/op-result.test-helper.js';
import { snapshotFlowState } from '../utils/index.js';

class Item extends Piece<ShopGame> {}
class Zone extends Space<ShopGame> {}

class ShopGame extends Game<ShopGame, Player> {
  vault!: Zone;
  shelf!: Zone;
  shopped = false;

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Item, Zone]);
    this.vault = this.create(Zone, 'vault');
    this.vault.contentsHidden();
    this.vault.addZoneVisibleTo(1);
    this.shelf = this.create(Zone, 'shelf');

    this.registerAction(
      Action.create('buySecretly')
        .chooseFrom('count', { choices: [0, 1, 2, 3, 4, 5] })
        .execute((args, ctx) => {
          const game = ctx.game as ShopGame;
          for (let i = 0; i < (args.count as number); i += 1) game.vault.create(Item, 'secret');
          game.shopped = true;
          return { success: true };
        }),
    );
    this.registerAction(
      Action.create('buy').execute((_args, ctx) => {
        const game = ctx.game as ShopGame;
        game.shelf.create(Item, `bought-by-${ctx.player.seat}`, { player: ctx.player });
        return { success: true };
      }),
    );
    this.setFlow({
      root: actionStep({
        actions: ['buySecretly', 'buy'],
        player: (ctx) => ctx.game.getPlayer(ctx.game.shopped ? 2 : 1)!,
        repeatUntil: () => false,
      }),
    });
  }
}

const shopDefinition = { gameClass: ShopGame, gameType: 'shop', minPlayers: 2, maxPlayers: 2 } satisfies GameDefinitionLike;

type ViewNode = { name?: string; children?: Array<{ id: number; name?: string }> };

async function idSeat2Sees(secret: number): Promise<number> {
  // One seed and id key per run; a start op mints its own key, so a runner given the key starts the game.
  const options = { playerCount: 2, playerNames: ['Ann', 'Bo'], seed: 'shop' };
  const runner = new GameRunner({
    GameClass: ShopGame,
    gameType: 'shop',
    gameOptions: { ...options, elementIdKey: '0123456789abcdef' },
  });
  runner.start();
  let snapshot = runner.getSnapshot();
  const act = async (actionName: string, player: number, args: Record<string, unknown>) => {
    const result = succeeded(await executeOp(shopDefinition, options, snapshot, null, {
      type: 'action',
      actionName,
      player,
      args,
      boundaryKey: flowBoundaryKey(snapshotFlowState(snapshot) as BoundaryKeyState),
    }));
    snapshot = result.snapshot;
    return result;
  };
  await act('buySecretly', 1, { count: secret });
  const second = await act('buy', 2, {});

  const view = (second.playerViews[1] as { state: { view: { children?: ViewNode[] } } }).state.view;
  const shelf = view.children!.find((child) => child.name === 'shelf')!;
  return shelf.children!.find((child) => child.name === 'bought-by-2')!.id;
}

async function startShop(seed: string) {
  const session = createHeadlessSession(shopDefinition, { playerCount: 2, playerNames: ['Ann', 'Bo'], seed });
  await session.start();
  return session;
}

describe('a hidden creation cannot be counted through element ids (#447)', () => {
  it("seat 2's own new element does not carry the number of seat 1's secret purchases", async () => {
    const baseline = await idSeat2Sees(0);
    expect(await idSeat2Sees(0)).toBe(baseline);
    for (const secret of [1, 2, 3, 4, 5]) {
      expect(await idSeat2Sees(secret) - baseline).not.toBe(secret);
    }
  });

  it('the vault really is hidden from seat 2, so the id was the only channel', async () => {
    const session = await startShop('shop');
    succeeded(await session.send(1, { type: 'action', actionName: 'buySecretly', player: 1, args: { count: 2 } }));
    const view = session.playerState(2).view as { children?: Array<{ name?: string; children?: unknown; childCount?: unknown }> };
    const vault = view.children!.find((child) => child.name === 'vault')!;
    expect('children' in vault).toBe(false);
    expect('childCount' in vault).toBe(false);
  });

  it('ids carry no creation order', () => {
    const game = new ShopGame({ playerCount: 2, seed: 'order' });
    const ids = game.shelf.createMany(64, Item, 'item').map((item) => item.id);
    const ascending = [...ids].sort((a, b) => a - b);

    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toEqual(ascending);
    expect(ids.slice(1).some((id, i) => id - ids[i] !== 1)).toBe(true);
  });

  it('ids are whole, non-negative and safe, so every client keeps treating them as numbers', () => {
    const game = new ShopGame({ playerCount: 2, seed: 'range' });
    for (const item of game.shelf.createMany(256, Item, 'item')) {
      expect(Number.isSafeInteger(item.id)).toBe(true);
      expect(item.id).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('opaque ids keep replay, restore and undo exact (#447)', () => {
  it('the same id key mints the same ids, and another key mints others', () => {
    const idsFor = (elementIdKey: string) =>
      new ShopGame({ playerCount: 2, seed: 'replay', elementIdKey }).shelf.createMany(8, Item, 'item').map((item) => item.id);

    expect(idsFor('00000000000000aa')).toEqual(idsFor('00000000000000aa'));
    expect(idsFor('00000000000000aa')).not.toEqual(idsFor('00000000000000bb'));
  });

  it('a runner restored from a snapshot mints the id the live runner mints', () => {
    const live = new GameRunner({ GameClass: ShopGame, gameType: 'shop', gameOptions: { playerCount: 2, seed: 'restore' } });
    live.start();
    expect(live.performAction('buySecretly', 1, { count: 3 }).success).toBe(true);

    const restored = GameRunner.fromSnapshot(live.getSnapshot(), ShopGame);

    expect(live.performAction('buy', 2, {}).success).toBe(true);
    expect(restored.performAction('buy', 2, {}).success).toBe(true);
    const bought = (runner: GameRunner<ShopGame>) => runner.game.shelf.first(Item, 'bought-by-2')!.id;
    expect(bought(restored)).toBe(bought(live));
  });

  it('an undone creation, made again, gets the id it had', async () => {
    const session = await startShop('undo');
    succeeded(await session.send(1, { type: 'action', actionName: 'buySecretly', player: 1, args: { count: 1 } }));
    succeeded(await session.send(2, { type: 'action', actionName: 'buy', player: 2, args: {} }));
    const before = session.readGame().shelf.first(Item)!.id;

    succeeded(await session.send(1, { type: 'debugRewind', actionIndex: 1 }));
    expect(session.readGame().shelf.first(Item)).toBeUndefined();

    succeeded(await session.send(2, { type: 'action', actionName: 'buy', player: 2, args: {} }));
    expect(session.readGame().shelf.first(Item)!.id).toBe(before);
  });

  it('refuses to load a tree whose ids were minted under another key', () => {
    const source = new ShopGame({ playerCount: 2, seed: 'same' });
    const other = new ShopGame({ playerCount: 2, seed: 'same' });

    expect(() => other.loadSerializedState(source.toJSON())).toThrow(/minted under a different element id key/);
  });
});

describe('the id key does not rest on the seed (#447 review)', () => {
  // A host's seed may be guessable, so an id key derived from it would decode every id.
  it('two games from the same seed mint unrelated ids', () => {
    const a = new ShopGame({ playerCount: 2, seed: '1234' });
    const b = new ShopGame({ playerCount: 2, seed: '1234' });

    expect(a.id).not.toBe(b.id);
    expect(a.shelf.id).not.toBe(b.shelf.id);
  });

  it('mints a 64-bit key and records it with the constructor options every restore uses', () => {
    const runner = new GameRunner({ GameClass: ShopGame, gameType: 'shop', gameOptions: { playerCount: 2, seed: 'k' } });
    runner.start();
    const key = runner.game.getConstructorOptions().elementIdKey;

    expect(key).toMatch(/^[0-9a-f]{16}$/);
    expect(runner.getSnapshot().gameOptions?.elementIdKey).toBe(key);
  });

  it('the stateless executor sends the key only in the snapshot the host keeps, never in a seat or spectator view', async () => {
    const started = succeeded(await executeOp(shopDefinition, { playerCount: 2, seed: 'k' }, null, null, { type: 'start' }));
    expect(started.success, started.error).toBe(true);
    const key = (started.snapshot as { gameOptions?: { elementIdKey?: string } }).gameOptions?.elementIdKey as string;
    expect(key).toMatch(/^[0-9a-f]{16}$/);

    const bought = succeeded(await executeOp(shopDefinition, { playerCount: 2, seed: 'k' }, started.snapshot, null, {
      type: 'action',
      actionName: 'buySecretly',
      player: 1,
      args: { count: 1 },
      boundaryKey: flowBoundaryKey(snapshotFlowState(started.snapshot) as BoundaryKeyState),
    }));

    for (const result of [started, bought]) {
      expect(JSON.stringify(result.playerViews)).not.toContain(key);
      expect(JSON.stringify(result.spectatorView)).not.toContain(key);
    }
  });

  it('a start op refuses a key supplied from outside: a new game mints its own', async () => {
    const result = refused(await executeOp(shopDefinition, { playerCount: 2, seed: 'k', elementIdKey: '0123456789abcdef' }, null, null, { type: 'start' }));

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/elementIdKey/);
    expect(result.category).toBe('protocol');
  });

  it('refuses a key that is not 16 hex digits', () => {
    expect(() => new ShopGame({ playerCount: 2, elementIdKey: '1234' })).toThrow(/elementIdKey/);
    expect(() => new ShopGame({ playerCount: 2, elementIdKey: 'zzzzzzzzzzzzzzzz' })).toThrow(/elementIdKey/);
  });
});
