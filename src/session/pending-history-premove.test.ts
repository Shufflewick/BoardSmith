import { describe, it, expect } from 'vitest';
import { Action, Game, Piece, Player, Space, actionStep, loop, type GameOptions } from '../engine/index.js';
import { GameRunner } from '../runtime/index.js';
import { PendingActionManager } from './pending-action-manager.js';
import { executeOp, type GameDefinitionLike } from './stateless-ops.js';
import { SnapshotSessionHost, type SnapshotHostState, type SnapshotSessionAdapters } from './snapshot-session-host.js';
import { boundaryKeyOfHost } from './testing/boundary-stamp.js';
import { succeeded } from './op-result.test-helper.js';

// A pending (pick-by-pick) action's history entry names each pick where it was
// before the action (#1128, #1144), so replay can make the same picks.

class Token extends Piece<ShiftGame> {}

/** `stow` picks two and moves the first, which moves the second up `from`, then the second. */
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
        .chooseElement('crate', { elementClass: Token, from: (ctx) => ctx.game.from })
        .chooseElement('next', { elementClass: Token, from: (ctx) => ctx.game.from })
        .execute((args, ctx) => {
          args.crate.putInto(ctx.game.to);
          args.next.putInto(ctx.game.to);
          return { success: true };
        }),
    );
    this.setFlow({
      root: loop({
        maxIterations: 10,
        do: actionStep({ actions: ['stow'], player: (ctx) => ctx.game.getPlayer(1)! }),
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
  ['an execute that moves an earlier pick before a later one', 'stow', ['crate', 'next']],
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
  const adapters: SnapshotSessionAdapters = {
    playerCount: gameOptions.playerCount,
    executeOp: (snap, pend, op) => executeOp(definition, gameOptions, snap, pend, op),
    push: () => {},
    record: () => {},
    // What a Durable Object's storage hands back: a JSON round trip.
    persist: (state) => {
      persisted.push(JSON.parse(JSON.stringify(state)) as SnapshotHostState);
    },
  };
  return {
    adapters,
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
});
