import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Action,
  FlowEngine,
  Game,
  Player,
  actionStep,
  actionTempState,
  execute,
  forEach,
  sequence,
  setVar,
  type FlowDefinition,
  type PersistentMap,
} from '../index.js';
import { serializedRoundTrip } from './serialized-round-trip.test-helper.js';
import { buildActionMetadata } from './action-metadata.js';
import { _clearShownWarnings } from '../../utils/dev.js';

const NAMES = ['toString', 'constructor', '__proto__'] as const;
const PROBE = 'prototypeNamesProbe';

function expectNoSharedWrites(): void {
  expect(Object.hasOwn(Object, PROBE)).toBe(false);
  expect(Object.hasOwn(Object.prototype, PROBE)).toBe(false);
  expect(Object.hasOwn(Object.prototype.toString, PROBE)).toBe(false);
  expect(Object.getPrototypeOf({})).toBe(Object.prototype);
}

afterEach(() => {
  for (const target of [Object, Object.prototype, Object.prototype.toString]) {
    delete (target as unknown as Record<string, unknown>)[PROBE];
  }
});

describe.each(NAMES)('an author name %s that Object.prototype also has (#1900)', (name) => {
  class NamedGame extends Game<NamedGame, Player> {
    map: PersistentMap<string, number> = this.persistentMap<string, number>(name);
  }
  const newGame = () => new NamedGame({ playerCount: 2, playerNames: ['P1', 'P2'] }).ready();

  it('is a persistentMap of its own, before and after a restore', async () => {
    const game = await newGame();
    game.map.set(PROBE, 1);
    expectNoSharedWrites();
    expect(game.map.get(PROBE)).toBe(1);
    expect(game.map.size).toBe(1);

    const restored = await serializedRoundTrip(game, NamedGame);
    expect(restored.map.get(PROBE)).toBe(1);
    expect(restored.map.size).toBe(1);
    expectNoSharedWrites();
  });

  it("is an action's own temp store, before and after a restore", async () => {
    const game = await newGame();
    const temp = actionTempState(game, game.getPlayer(1)!, name);
    expect(temp.get(PROBE)).toBeUndefined();
    temp.set(PROBE, 1);
    expectNoSharedWrites();
    expect(temp.get(PROBE)).toBe(1);

    const restored = await serializedRoundTrip(game, NamedGame);
    const restoredTemp = actionTempState(restored, restored.getPlayer(1)!, name);
    expect(restoredTemp.get(PROBE)).toBe(1);
    restoredTemp.clear();
    expect(restoredTemp.get(PROBE)).toBeUndefined();
    expectNoSharedWrites();
  });

  it('is an action no rule refuses, before and after a restore', async () => {
    const game = await newGame();
    const action = Action.create(name).execute(() => {});
    game.registerAction(action);
    expect(game.getActionRefusalReason(action, game.getPlayer(1)!)).toBeNull();

    const restored = await serializedRoundTrip(game, NamedGame);
    restored.registerAction(action);
    expect(restored.getActionRefusalReason(action, restored.getPlayer(1)!)).toBeNull();
  });

  it('is an action the metadata lists under its own name (#1900 review F3)', async () => {
    const game = await newGame();
    game.registerAction(Action.create(name).execute(() => {}));
    const metadata = buildActionMetadata(game, game.getPlayer(1)!, [name]);
    expect(Object.keys(metadata)).toEqual([name]);
    expectNoSharedWrites();
  });

  it('is a selection that counts as made only when the args hold it, before and after a restore', async () => {
    const game = await newGame();
    const restored = await serializedRoundTrip(game, NamedGame);
    const action = Action.create('pick').chooseFrom(name, { choices: ['a', 'b'] }).execute(() => {});
    for (const g of [game, restored]) {
      const executor = g.getActionExecutor();
      const player = g.getPlayer(1)!;
      expect(executor.validateAction(action, player, {})).toEqual({
        valid: false,
        errors: [`Missing required selection: ${name}`],
      });
      const args = JSON.parse(`{${JSON.stringify(name)}: "a"}`) as Record<string, unknown>;
      expect(executor.validateAction(action, player, args)).toEqual({ valid: true, errors: [] });
      const resolved = executor.resolveArgs(action, args, player);
      expect(Object.hasOwn(resolved, name)).toBe(true);
      expect(resolved[name]).toBe('a');
      expectNoSharedWrites();
    }
  });
});

describe.each(NAMES)('a flow variable named %s (#1900)', (name) => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    _clearShownWarnings();
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it('reads as unset until it is set, and warns', () => {
    const game = new Game({ playerCount: 2 });
    let read: unknown = 'sentinel';
    new FlowEngine(game, { root: execute((ctx) => { read = ctx.get(name); }) }).start();
    expect(read).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps its value through set, forEach and a restore of the flow', () => {
    const game = new Game({ playerCount: 2 });
    game.registerAction(Action.create('step').execute(() => {}));
    const reads: unknown[] = [];
    const flow: FlowDefinition = {
      root: sequence(
        setVar(name, { [PROBE]: 1 }),
        execute((ctx) => { reads.push(ctx.get(name)); }),
        forEach({
          collection: ['two'],
          as: name,
          do: sequence(
            actionStep({ actions: ['step'] }),
            execute((ctx) => { reads.push(ctx.get(name)); }),
          ),
        }),
      ),
    };
    const state = new FlowEngine(game, flow).start();
    expect(Object.hasOwn(state.position.variables, name)).toBe(true);
    expectNoSharedWrites();

    const restored = new FlowEngine(game, flow);
    expect(restored.restoreFullState(JSON.parse(JSON.stringify(state)))).toEqual({ success: true });
    restored.resume('step', {});
    expect(reads).toEqual([{ [PROBE]: 1 }, 'two']);
    expect(warnSpy).not.toHaveBeenCalled();
    expectNoSharedWrites();
  });
});
