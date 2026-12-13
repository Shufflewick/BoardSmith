import { describe, it, expect } from 'vitest';
import { Game, Player, Action, Piece, Space, actionStep, loop, type GameOptions } from '../engine/index.js';
import type { GameElement } from '../engine/element/game-element.js';
import type { GameStateSnapshot } from '../engine/utils/snapshot.js';
import { decideUndo } from './utils.js';
import { GameRunner } from '../runtime/runner.js';
import { executeOp, type ExecutableOp, type GameDefinitionLike, type OpOfType } from './stateless-ops.js';
import { boundaryKeyOf } from './testing/boundary-stamp.js';
import { succeeded, refused } from './op-result.test-helper.js';

class Unit extends Piece<SquadGame> {
  health = 3;
  role = 'medic';
  wounded = false;
  damage?: number;
  static debugEditable = { health: 'number', role: 'text', wounded: 'boolean', damage: 'number', player: 'seat' } as const;
}

class Weapon extends Piece<SquadGame> {
  dice = 1;
}

class Area extends Space<SquadGame> {}

class SquadGame extends Game<SquadGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    const reserve = this.create(Area, 'reserve');
    reserve.create(Unit, 'surgeon');
    reserve.create(Weapon, 'rifle');
    reserve.create(Unit, 'scout');
    this.create(Area, 'squad');
    this.registerAction(Action.create('pass').execute(() => ({ success: true })));
    this.setFlow({ root: loop({ maxIterations: 1000, do: actionStep({ actions: ['pass'], player: (ctx) => ctx.game.getPlayer(1)! }) }) });
  }
}

const def: GameDefinitionLike = { gameClass: SquadGame, gameType: 'squad', minPlayers: 1, maxPlayers: 3 };
const options = { playerCount: 2, seed: 'squad' };
const debug = { debug: true, fullHistory: true };

interface Node {
  id: number;
  name?: string;
  className?: string;
  attributes?: Record<string, unknown>;
  children?: Node[];
}

const run = <T extends ExecutableOp['type']>(snapshot: GameStateSnapshot | null, op: OpOfType<T>, gameOptions: { playerCount: number } = options) =>
  executeOp(def, gameOptions, snapshot, null, op, debug);

async function board(snapshot: GameStateSnapshot): Promise<Node> {
  return succeeded(await run(snapshot, { type: 'debugDeckView' })).view as unknown as Node;
}

function named(root: Node, name: string): Node {
  const walk = (node: Node): Node | undefined =>
    node.name === name ? node : (node.children ?? []).map(walk).find((hit) => hit !== undefined);
  const hit = walk(root);
  if (!hit) throw new Error(`No element named ${name}`);
  return hit;
}

const childNames = async (snapshot: GameStateSnapshot, space: string) =>
  (named(await board(snapshot), space).children ?? []).map((child) => child.name);

async function started(): Promise<GameStateSnapshot> {
  return succeeded(await run(null, { type: 'start' })).snapshot;
}

async function pass(snapshot: GameStateSnapshot): Promise<GameStateSnapshot> {
  return succeeded(await run(snapshot, { type: 'action', actionName: 'pass', player: 1, args: {}, boundaryKey: boundaryKeyOf(snapshot) })).snapshot;
}

async function give(snapshot: GameStateSnapshot, element: string, to: string): Promise<GameStateSnapshot> {
  const root = await board(snapshot);
  return succeeded(await run(snapshot, {
    type: 'debugTransfer', cardId: named(root, element).id, targetDeckId: named(root, to).id, position: 'last',
  })).snapshot;
}

async function setAttribute(snapshot: GameStateSnapshot, element: string, attribute: string, value: unknown) {
  const elementId = named(await board(snapshot), element).id;
  return run(snapshot, { type: 'debugSetAttribute', elementId, attribute, value });
}

describe('a debug edit is recorded in the history (#1989)', () => {
  it('is an entry of its own, so a rewind to before it takes it back', async () => {
    const edited = await give(await pass(await started()), 'surgeon', 'squad');
    const history = succeeded(await run(edited, { type: 'debugHistory' })).actionHistory;
    expect(history.map((entry) => ('kind' in entry ? entry.kind : entry.name))).toEqual(['pass', 'debugEdit']);
    expect(await childNames(edited, 'squad')).toEqual(['surgeon']);

    const rewound = succeeded(await run(edited, { type: 'debugRewind', actionIndex: 1 })).snapshot;
    expect(await childNames(rewound, 'squad')).toEqual([]);
  });

  it('keeps an edit made before the point a rewind goes back to', async () => {
    const edited = await pass(await give(await started(), 'surgeon', 'squad'));
    const rewound = succeeded(await run(edited, { type: 'debugRewind', actionIndex: 1 })).snapshot;
    expect(await childNames(rewound, 'squad')).toEqual(['surgeon']);
  });

  it('is applied again when the game is replayed from its history', async () => {
    let snapshot = await give(await started(), 'surgeon', 'squad');
    snapshot = succeeded(await setAttribute(snapshot, 'surgeon', 'health', 1)).snapshot;
    snapshot = await pass(snapshot);
    const replayed = GameRunner.replay({ GameClass: SquadGame, gameType: 'squad', gameOptions: { ...options, ...snapshot.gameOptions } }, snapshot);
    const surgeon = replayed.game.first(Unit, 'surgeon')!;
    expect(surgeon.parent!.name).toBe('squad');
    expect(surgeon.health).toBe(1);
  });
});

class TurnGame extends SquadGame {
  constructor(options: GameOptions) {
    super(options);
    this.setFlow({ root: loop({ maxIterations: 1000, do: actionStep({ actions: ['pass'], maxMoves: 3, player: (ctx) => ctx.game.getPlayer(1)! }) }) });
  }
}
const turnDef: GameDefinitionLike = { gameClass: TurnGame, gameType: 'squad', minPlayers: 1, maxPlayers: 3 };

describe('a debug edit inside a turn (#1989 review)', () => {
  it('is taken back by an undo of the turn, with the moves around it (F2)', async () => {
    const runTurn = <T extends ExecutableOp['type']>(snapshot: GameStateSnapshot | null, op: OpOfType<T>) =>
      executeOp(turnDef, options, snapshot, null, op, debug);
    let snapshot = succeeded(await runTurn(null, { type: 'start' })).snapshot;
    snapshot = succeeded(await runTurn(snapshot, { type: 'action', actionName: 'pass', player: 1, args: {}, boundaryKey: boundaryKeyOf(snapshot) })).snapshot;
    const root = succeeded(await runTurn(snapshot, { type: 'debugDeckView' })).view as unknown as Node;
    snapshot = succeeded(await runTurn(snapshot, {
      type: 'debugTransfer', cardId: named(root, 'surgeon').id, targetDeckId: named(root, 'squad').id, position: 'last',
    })).snapshot;

    const undone = succeeded(await runTurn(snapshot, { type: 'undo', player: 1 })).snapshot;
    expect(undone.actionHistory).toEqual([]);
    expect(await childNames(undone, 'squad')).toEqual([]);
  });

  it('keeps every checkpoint when edits follow an action with no snapshot between (F1)', async () => {
    const runner = new GameRunner({ GameClass: SquadGame, gameType: 'squad', gameOptions: options, checkpoints: { history: 'full' } });
    runner.start();
    expect(runner.performAction('pass', 1, {}).success).toBe(true);
    const surgeon = runner.game.first(Unit, 'surgeon')!;
    expect(runner.applyDebugEdit({ type: 'setAttribute', elementId: surgeon.id, attribute: 'health', value: 1 }).success).toBe(true);
    expect(runner.applyDebugEdit({ type: 'setAttribute', elementId: surgeon.id, attribute: 'health', value: 2 }).success).toBe(true);
    const snapshot = runner.getSnapshot();

    for (const [index, health] of [[1, 3], [2, 1]] as const) {
      const rewound = succeeded(await run(snapshot, { type: 'debugRewind', actionIndex: index })).snapshot;
      expect(named(await board(rewound), 'surgeon').attributes!.health).toBe(health);
    }
  });
});

describe('debugSetAttribute (#1989)', () => {
  it('sets an attribute the element class lists in debugEditable', async () => {
    const snapshot = await started();
    const res = succeeded(await setAttribute(snapshot, 'surgeon', 'health', 1));
    expect(named(await board(res.snapshot), 'surgeon').attributes!.health).toBe(1);
    const rewound = succeeded(await run(res.snapshot, { type: 'debugRewind', actionIndex: 0 })).snapshot;
    expect(named(await board(rewound), 'surgeon').attributes!.health).toBe(3);
  });

  it('sets a number attribute that holds nothing yet (#1993)', async () => {
    const res = succeeded(await setAttribute(await started(), 'surgeon', 'damage', 2));
    expect(named(await board(res.snapshot), 'surgeon').attributes!.damage).toBe(2);
  });

  it('gives an element to a seat, and takes it back to no owner (#1993)', async () => {
    const owned = succeeded(await setAttribute(await started(), 'surgeon', 'player', 2)).snapshot;
    const replay = (snapshot: GameStateSnapshot) =>
      GameRunner.replay({ GameClass: SquadGame, gameType: 'squad', gameOptions: { ...options, ...snapshot.gameOptions } }, snapshot).game;
    expect(replay(owned).first(Unit, 'surgeon')!.player?.seat).toBe(2);
    const unowned = succeeded(await setAttribute(owned, 'surgeon', 'player', null)).snapshot;
    expect(replay(unowned).first(Unit, 'surgeon')!.player).toBeUndefined();
  });

  it('refuses a seat the game does not have (#1993)', async () => {
    const res = refused(await setAttribute(await started(), 'surgeon', 'player', 3));
    expect(res.error).toBe('Unit "surgeon" takes a seat in player, and this game has no seat 3. Give a seat from 1 to 2, or none.');
  });

  it('refuses an attribute the class does not list, naming the ones it does', async () => {
    const res = refused(await setAttribute(await started(), 'surgeon', 'name', 'medic'));
    expect(res.error).toBe(
      'Unit does not let the debug panel edit "name". It lists health, role, wounded, damage, player in static debugEditable; add "name" there to edit it.',
    );
  });

  it('refuses every attribute of a class that lists none', async () => {
    const res = refused(await setAttribute(await started(), 'rifle', 'dice', 3));
    expect(res.error).toBe(
      'Weapon does not let the debug panel edit "dice". It lists no attributes; add static debugEditable = { dice: <kind> } as const to the class, where the kind is \'number\', \'text\', \'boolean\' or \'seat\'.',
    );
  });

  it('refuses a value of another kind than the class lists for the attribute', async () => {
    const res = refused(await setAttribute(await started(), 'surgeon', 'health', 'full'));
    expect(res.error).toBe('Unit "surgeon" takes a number in health, so it cannot be set to "full". Give a number.');
  });

  it('lists what each element class lets the panel edit, and the seats an element can be given to', async () => {
    const res = succeeded(await run(await started(), { type: 'debugEditOptions' }));
    expect(res.editable).toEqual({ Unit: { health: 'number', role: 'text', wounded: 'boolean', damage: 'number', player: 'seat' } });
    expect(res.seats).toEqual([{ seat: 1, name: 'Player 1' }, { seat: 2, name: 'Player 2' }]);
  });
});

class Mislisted extends Piece<SquadGame> {
  hp = 3;
  static debugEditable = { hp: 'string' } as unknown as typeof GameElement.debugEditable;
}

class MislistedGame extends SquadGame {
  constructor(options: GameOptions) {
    super(options);
    this.create(Mislisted, 'golem');
  }
}

describe('a debugEditable listing with a kind the panel does not know (#1993 review F1)', () => {
  const mislisted: GameDefinitionLike = { gameClass: MislistedGame, gameType: 'squad', minPlayers: 1, maxPlayers: 3 };
  const runMislisted = <T extends ExecutableOp['type']>(snapshot: GameStateSnapshot | null, op: OpOfType<T>) =>
    executeOp(mislisted, options, snapshot, null, op, debug);
  const message = 'Mislisted lists "string" as the kind of hp in static debugEditable. ' +
    "Give each attribute one of the kinds 'number', 'text', 'boolean' or 'seat', such as static debugEditable = { hp: 'number' } as const.";

  it('is refused by name when the panel asks what it may edit', async () => {
    const snapshot = succeeded(await runMislisted(null, { type: 'start' })).snapshot;
    expect(refused(await runMislisted(snapshot, { type: 'debugEditOptions' })).error).toBe(message);
  });

  it('is refused by name when the panel sets the attribute', async () => {
    const snapshot = succeeded(await runMislisted(null, { type: 'start' })).snapshot;
    const view = succeeded(await runMislisted(snapshot, { type: 'debugDeckView' })).view as unknown as Node;
    const res = refused(await runMislisted(snapshot, { type: 'debugSetAttribute', elementId: named(view, 'golem').id, attribute: 'hp', value: 1 }));
    expect(res.error).toBe(message);
  });
});

describe('saving and loading the state (#1989)', () => {
  it('saves the state as the snapshot boardsmith dev --seed reads', async () => {
    const live = await give(await pass(await started()), 'surgeon', 'squad');
    const saved = (succeeded(await run(live, { type: 'debugSaveState' }))).state;
    const seeded = succeeded(await executeOp(def, options, null, null, { type: 'start' }, { ...debug, seedSnapshot: saved })).snapshot;
    expect(await childNames(seeded, 'squad')).toEqual(['surgeon']);
  });

  it('loads a saved state into the game in play, with the history it was saved with', async () => {
    const live = await give(await pass(await started()), 'surgeon', 'squad');
    const saved = (succeeded(await run(live, { type: 'debugSaveState' }))).state;
    const other = await started();
    const loaded = succeeded(await run(other, { type: 'debugLoadState', state: saved })).snapshot;
    expect(await childNames(loaded, 'squad')).toEqual(['surgeon']);
    expect(loaded.actionHistory).toEqual(saved.actionHistory);
    expect(loaded.gameInstanceId).not.toBe(other.gameInstanceId);
  });

  it('refuses a state saved at another player count', async () => {
    const saved = (succeeded(await run(await started(), { type: 'debugSaveState' }))).state;
    const threeSeats = succeeded(await run(null, { type: 'start' }, { playerCount: 3 })).snapshot;
    const res = refused(await run(threeSeats, { type: 'debugLoadState', state: saved }, { playerCount: 3 }));
    expect(res.error).toBe('That state was saved in a 2-player game, and this table seats 3. Deal a 2-player game first, then load it.');
  });

  it('refuses a file that is not a saved state', async () => {
    const res = refused(await run(await started(), { type: 'debugLoadState', state: { hello: 'world' } }));
    expect(res.error).toBe('That file is not a saved game state. Load a file the debug panel saved, or one boardsmith dev --seed reads.');
  });
});
