import { describe, it, expect } from 'vitest';
import { Action, Game, Piece, Player, Space, actionStep, loop, type GameOptions } from '../engine/index.js';
import { GameRunner } from '../runtime/index.js';
import { PendingActionManager } from './pending-action-manager.js';
import { executeOp, type GameDefinitionLike } from './stateless-ops.js';
import { SnapshotSessionHost, type SnapshotHostState, type SnapshotSessionAdapters } from './snapshot-session-host.js';
import { boundaryKeyOfHost } from './testing/boundary-stamp.js';
import { succeeded } from './op-result.test-helper.js';

// #1144: a pending (pick-by-pick) action's history was encoded after its
// onSelect had moved the picks, so it recorded where they ended up and
// replay could not make the same picks. A history entry names each pick where
// it was before the action (#1128), whatever the action's callbacks moved since.

class Token extends Piece<ShiftGame> {}

/**
 * `stow` picks two and the first's onSelect moves it; `conjure`'s first pick
 * creates a token its second pick may take; `jostle`'s onSelect moves its pick
 * and then throws.
 */
class ShiftGame extends Game<ShiftGame, Player> {
  from!: Space;
  to!: Space;

  constructor(options: GameOptions) {
    super(options);
    this.from = this.create(Space, 'from');
    this.to = this.create(Space, 'to');
    for (const name of ['first', 'second', 'third', 'fourth']) this.from.create(Token, name);
    this.registerActions(
      Action.create<ShiftGame>('stow')
        .chooseElement('crate', {
          elementClass: Token,
          from: (ctx) => ctx.game.from,
          onSelect: (token) => token.putInto(this.to),
        })
        .chooseElement('next', { elementClass: Token, from: (ctx) => ctx.game.from })
        .execute((args, ctx) => {
          (args.next as Token).putInto(ctx.game.to);
          return { success: true };
        }),
      Action.create<ShiftGame>('conjure')
        .chooseElement('source', {
          elementClass: Token,
          from: (ctx) => ctx.game.from,
          onSelect: () => this.to.create(Token, 'conjured'),
        })
        .chooseElement('made', { elementClass: Token, from: (ctx) => ctx.game.to })
        .execute(() => ({ success: true })),
      Action.create<ShiftGame>('jostle')
        .chooseElement('tokens', {
          elementClass: Token,
          from: (ctx) => ctx.game.from,
          onSelect: (token) => {
            token.putInto(this.to);
            throw new Error('jostle threw after its move');
          },
        })
        .execute(() => ({ success: true })),
    );
    this.setFlow({
      root: loop({
        maxIterations: 10,
        do: actionStep({ actions: ['stow', 'conjure', 'jostle'], player: (ctx) => ctx.game.getPlayer(1)! }),
      }),
    });
  }
}

const gameOptions = { playerCount: 2, seed: 'shift' };
const options = { GameClass: ShiftGame, gameType: 'shift', gameOptions };
const definition: GameDefinitionLike = { gameClass: ShiftGame, gameType: 'shift', minPlayers: 2, maxPlayers: 2 };
const places = (game: ShiftGame) => [game.from, game.to].map((space) => space.all(Token).map((token) => token.name));

/** Each case: the action and its picks in order, the tokens `first` then `second`. */
const cases = [
  ['an onSelect that moves an earlier pick', 'stow', ['crate', 'next']],
] as const;
const picked = ['first', 'second'];

/** The history args each case must record: each token where it was before the action. */
function argsBefore(picks: readonly string[]) {
  const game = new GameRunner(options).game;
  const ref = (name: string) => ({ __elementRef: game.from.first(Token, name)!.branch() });
  return Object.fromEntries(picks.map((pick, i) => [pick, ref(picked[i]!)]));
}

const idOf = (game: ShiftGame, name: string) => game.first(Token, name)!.id;

function expectReplaysToLive(history: GameRunner['actionHistory'], live: ShiftGame, action: string, picks: readonly string[]) {
  expect(history).toEqual([{ name: action, player: 1, args: argsBefore(picks) }]);
  const replayed = GameRunner.replay(options, { actionHistory: history });
  expect(places(replayed.game)).toEqual(places(live));
}

/** A host whose every step runs on a fresh process, restored from what the last one persisted. */
function freshHostEachStep() {
  const persisted: SnapshotHostState[] = [];
  const seatOneViews: unknown[] = [];
  const adapters: SnapshotSessionAdapters = {
    playerCount: gameOptions.playerCount,
    executeOp: (snap, pend, op) => executeOp(definition, gameOptions, snap, pend, op),
    push: () => {},
    record: ({ players }) => seatOneViews.push(players[0]),
    // What a Durable Object's storage hands back: a JSON round trip.
    persist: (state) => {
      persisted.push(JSON.parse(JSON.stringify(state)) as SnapshotHostState);
    },
  };
  return {
    adapters,
    persisted,
    seatOneViews,
    restored: () => SnapshotSessionHost.restore(adapters, { ...persisted.at(-1)!, botSeats: [] }),
  };
}

/** Seat 1's selection step on `host`, with the token's id read from the host's own game. */
function pickOn(host: SnapshotSessionHost, action: string, selectionName: string, token: string) {
  const value = idOf(GameRunner.fromSnapshot(host.snapshot!, ShiftGame).game, token);
  return host.handleOp(1, { type: 'selectionStep', player: 1, selectionName, value, actionName: action, boundaryKey: boundaryKeyOfHost(host) });
}

describe('a pending action records its picks where they were before the action (#1144)', () => {
  it.each(cases)('PendingActionManager: %s', async (_name, action, picks) => {
    const live = new GameRunner(options);
    live.start();
    const manager = new PendingActionManager(live);

    for (const [i, name] of picks.entries()) {
      expect((await manager.processSelectionStep(1, name, idOf(live.game, picked[i]!), action)).error).toBeUndefined();
    }

    expectReplaysToLive(live.actionHistory, live.game, action, picks);
  });

  it.each(cases)('a stateless host restored from storage at every step: %s', async (_name, action, picks) => {
    const { adapters, restored } = freshHostEachStep();
    let host = new SnapshotSessionHost(adapters);
    await host.start();

    for (const [i, name] of picks.entries()) {
      host = restored();
      succeeded(await pickOn(host, action, name, picked[i]!));
    }

    const live = GameRunner.fromSnapshot(host.snapshot!, ShiftGame);
    expectReplaysToLive(live.actionHistory, live.game, action, picks);
  });

  it('refuses to record a pick of an element an earlier pick created, which did not exist before the action', async () => {
    const live = new GameRunner(options);
    live.start();
    const picks = new PendingActionManager(live);

    picks.startPendingAction('conjure', 1);
    expect((await picks.processSelectionStep(1, 'source', idOf(live.game, 'first'))).error).toBeUndefined();
    await expect(picks.processSelectionStep(1, 'made', idOf(live.game, 'conjured'))).rejects.toThrow(
      /Cannot record action 'conjure': 'args.made' is "conjured", which an earlier pick's onSelect created/,
    );
    expect(live.actionHistory).toEqual([]);
  });

  it('refuses to complete a pending action saved without its record of what its picks moved', async () => {
    const live = new GameRunner(options);
    live.start();
    const picks = new PendingActionManager(live);

    const pending = picks.startPendingAction('stow', 1).pendingState!;
    delete pending.branchesBeforePicks;
    expect((await picks.processSelectionStep(1, 'crate', idOf(live.game, 'first'))).error).toBeUndefined();
    await expect(picks.processSelectionStep(1, 'next', idOf(live.game, 'second'))).rejects.toThrow(
      /started before the game was updated and cannot be finished\. Cancel it and take it again\./,
    );
    expect(live.actionHistory).toEqual([]);
  });

  it("keeps the record in the saved pending state and out of the seat's view and debug answer, since it names where face-down cards were", async () => {
    const { adapters, persisted, seatOneViews } = freshHostEachStep();
    const host = new SnapshotSessionHost(adapters);
    await host.start();
    succeeded(await pickOn(host, 'stow', 'crate', 'first'));

    const saved = persisted.at(-1)!.pendingStates['1']!;
    expect(Object.keys(saved.branchesBeforePicks as object).length).toBeGreaterThan(0);
    const shown = (seatOneViews.at(-1) as { state: { pendingAction?: Record<string, unknown> } }).state.pendingAction;
    expect(shown?.actionName).toBe('stow');
    expect(shown).not.toHaveProperty('branchesBeforePicks');

    const debug = succeeded(await executeOp(
      definition, gameOptions, persisted.at(-1)!.snapshot!, saved, { type: 'debugFlowState', player: 1 }, { debug: true },
    ));
    expect(debug.pendingAction?.actionName).toBe('stow');
    expect(debug.pendingAction).not.toHaveProperty('branchesBeforePicks');
  });

  it('tells the player a pending action saved by an older engine cannot be finished, and lets them cancel and take it again', async () => {
    const { adapters, persisted, restored } = freshHostEachStep();
    const first = new SnapshotSessionHost(adapters);
    await first.start();
    succeeded(await pickOn(first, 'stow', 'crate', 'first'));
    delete persisted.at(-1)!.pendingStates['1']!.branchesBeforePicks;

    const host = restored();
    const refused = await pickOn(host, 'stow', 'next', 'second');
    expect(refused).toMatchObject({
      success: false,
      error: 'This action was started before the game was updated and cannot be finished. Cancel it and take it again.',
    });

    succeeded(await host.handleOp(1, { type: 'cancelAction', player: 1 }));
    succeeded(await pickOn(host, 'stow', 'crate', 'third'));
    succeeded(await pickOn(host, 'stow', 'next', 'second'));
    expect(host.snapshot!.actionHistory.map((entry) => 'name' in entry && entry.name)).toEqual(['stow']);
  });

  it('undoes a pick callback that moved a token and threw, and its note of where the token was (#1169)', async () => {
    const live = new GameRunner(options);
    live.start();
    const picks = new PendingActionManager(live);
    const before = places(live.game);

    picks.startPendingAction('jostle', 1);
    expect((await picks.processSelectionStep(1, 'tokens', idOf(live.game, 'first'))).error).toMatch(/"jostle" action could not be/);

    expect(places(live.game)).toEqual(before);
    expect(picks.getPendingAction(1)?.branchesBeforePicks).toEqual({});
  });
});
