/// <reference types="vite/client" />
import { describe, it, expect } from 'vitest';
import { createHeadlessSession } from '../../testing/headless-session.js';
import { GameRunner } from '../../runtime/runner.js';
import {
  Game,
  GameElement,
  Player,
  Action,
  sequence,
  actionStep,
  type FlowContext,
  type GameOptions,
} from '../index.js';
import { snapshotFlowState, type GameStateSnapshot } from '../utils/index.js';
import { EachPlayerGame } from '../../session/testing/fixtures/each-player-fixture.js';
import { executeOp, type GameDefinitionLike } from '../../session/stateless-ops.js';
import type { FlowState } from './types.js';
import { suggestedMoveOp } from '../../session/op-result.test-helper.js';

const fixtureModules = import.meta.glob('../../session/testing/fixtures/*.ts', {
  eager: true,
}) as Record<string, Record<string, unknown>>;

function isGameDefinition(value: unknown): value is GameDefinitionLike {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<GameDefinitionLike>;
  return typeof candidate.gameType === 'string' && typeof candidate.gameClass === 'function';
}

const FIXTURES: Array<{ file: string; exportName: string; def: GameDefinitionLike }> = [];
for (const [file, module] of Object.entries(fixtureModules)) {
  for (const [exportName, value] of Object.entries(module)) {
    if (isGameDefinition(value)) {
      FIXTURES.push({ file: file.split('/').pop()!, exportName, def: value });
    }
  }
}
FIXTURES.sort((a, b) => a.exportName.localeCompare(b.exportName));

const FIXTURE_FILES = new Set(Object.keys(fixtureModules).map((f) => f.split('/').pop()!));

const STEPS = 8;

interface Marker {
  __flowElementId: number;
  className: string;
}

// A live GameElement's parent back-references would make the recursion blow the stack, so the walk stops here.
function walkable(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !(value instanceof GameElement);
}

function isMarker(value: Record<string, unknown>): value is Record<string, unknown> & Marker {
  return typeof value.__flowElementId === 'number' && typeof value.className === 'string';
}

const markerLabel = (path: string, id: number): string => `${path || '<root>'}=${id}`;
const childPath = (path: string, key: string): string => (path ? `${path}.${key}` : key);

function findMarkers(value: unknown, path = '', found: string[] = []): string[] {
  if (!walkable(value)) return found;
  if (isMarker(value)) {
    found.push(markerLabel(path, value.__flowElementId));
    return found;
  }
  for (const [key, entry] of Object.entries(value)) {
    findMarkers(entry, childPath(path, key), found);
  }
  return found;
}

function positionMarkers(position: { variables?: unknown; frameData?: unknown }): string[] {
  return [
    ...findMarkers(position.variables, 'variables'),
    ...findMarkers(position.frameData, 'frameData'),
  ].sort();
}

interface LiveFlowEngine {
  variables: Record<string, unknown>;
  stack: Array<{ data?: Record<string, unknown> }>;
}
function liveEngineOf(game: unknown): LiveFlowEngine {
  const engine = (game as { _flowEngine?: LiveFlowEngine })._flowEngine;
  if (!engine) throw new Error('game has no live flow engine — did you forget to start()?');
  return engine;
}

async function driveFixture(def: GameDefinitionLike) {
  const playerCount = def.minPlayers ?? 2;
  const seats = Array.from({ length: playerCount }, (_, i) => ({ seat: i + 1, level: 'easy' }));
  // No bot seats: a bot roster makes the host's pump play the whole game (minutes for the MCTS fixtures).
  const table = { playerCount, seed: 'flow-state-clone' };
  // Stamped as a host stamps every op, so a fixture whose rules read the step clock runs too (#1532).
  const now = 1_700_000_000_000;
  const session = createHeadlessSession(def, { ...table, now: () => now }, []);
  await session.start();
  let steps = 0;
  for (let i = 0; i < STEPS; i++) {
    const flowState = (session.host.snapshot && snapshotFlowState(session.host.snapshot)) as FlowState | null;
    if (!flowState || flowState.complete) break;
    const found = await executeOp(def, table, session.host.snapshot, null, { type: 'botSuggest', seats }, { now });
    if (!found.success || found.botPlayer === undefined) break;
    const result = await session.host.handleOp(found.botPlayer, suggestedMoveOp(session.host.snapshot, found));
    if (!result.success) break;
    steps++;
  }
  return { session, steps, playerCount };
}

describe('the whole serialized flow state crosses the structured-clone boundary', () => {
  it('derives its fixture list from the fixtures directory', () => {
    expect(FIXTURES.length).toBeGreaterThan(0);
    const contributing = new Set(FIXTURES.map((f) => f.file));
    expect([...FIXTURE_FILES].filter((f) => !contributing.has(f))).toEqual([]);
  });

  const elementBindingSeen: string[] = [];
  const framePlantedIn: string[] = [];

  for (const { exportName, def } of FIXTURES) {
    it(`${exportName}: getState(), its frameData, and a restore round-trip`, async () => {
      const { session, steps } = await driveFixture(def);
      expect(steps).toBeGreaterThan(0);

      const flowState = (session.host.snapshot && snapshotFlowState(session.host.snapshot)) as FlowState;
      expect(flowState).toBeTruthy();

      expect(() => structuredClone(flowState)).not.toThrow();

      expect(() => structuredClone(flowState.position.frameData)).not.toThrow();

      const markersBefore = positionMarkers(flowState.position);
      if (markersBefore.length > 0) elementBindingSeen.push(exportName);

      const snapshot = structuredClone(session.host.snapshot) as GameStateSnapshot;
      const restored = GameRunner.fromSnapshot(
        snapshot,
        def.gameClass as Parameters<typeof GameRunner.fromSnapshot>[1],
      );

      const engine = liveEngineOf(restored.game);
      expect(findMarkers(engine.variables)).toEqual([]);
      for (const frame of engine.stack) {
        expect(findMarkers(frame.data ?? {})).toEqual([]);
      }

      const restoredPosition = restored.game.getFlowState()?.position;
      expect(restoredPosition).toBeTruthy();
      expect(positionMarkers(restoredPosition!)).toEqual(markersBefore);

      // Games cannot write frame.data themselves, so the probe is planted at the engine level.
      const probeFrame = engine.stack[engine.stack.length - 1];
      if (!probeFrame) {
        return;
      }
      framePlantedIn.push(exportName);
      probeFrame.data = { ...(probeFrame.data ?? {}), __cloneProbe: restored.game.getPlayer(1)! };

      const withProbe = restored.game.getFlowState()!;
      expect(() => structuredClone(withProbe)).not.toThrow();

      const reRestored = GameRunner.fromSnapshot(
        structuredClone(restored.getSnapshot()) as GameStateSnapshot,
        def.gameClass as Parameters<typeof GameRunner.fromSnapshot>[1],
      );
      const reEngine = liveEngineOf(reRestored.game);
      const probed = reEngine.stack
        .map((frame) => frame.data?.__cloneProbe)
        .find((value) => value !== undefined);
      expect(probed, 'the planted frame-data element survived the round trip').toBeDefined();
      expect(probed).toBe(reRestored.game.getPlayer(1));
    }, 20000);
  }

  it('the frame-data probe actually ran on most fixtures', () => {
    expect(framePlantedIn.length).toBeGreaterThanOrEqual(Math.ceil(FIXTURES.length / 2));
  });

  it('at least one fixture actually bound a live element into the flow state', () => {
    expect(elementBindingSeen.length).toBeGreaterThan(0);
  });
});

describe("a live element in a frame's data", () => {
  function startEachPlayer() {
    const runner = new GameRunner({
      GameClass: EachPlayerGame as unknown as Parameters<typeof GameRunner.fromSnapshot>[1],
      gameType: 'each-player',
      gameOptions: { playerCount: 2, seed: 'frame-data' },
    });
    runner.start();
    return runner;
  }

  it('round-trips under a field name that is not `previousPlayer`', () => {
    const runner = startEachPlayer();
    const engine = liveEngineOf(runner.game);
    const spotlight = runner.game.getPlayer(2)!;
    const topFrame = engine.stack[engine.stack.length - 1];
    topFrame.data = { ...(topFrame.data ?? {}), spotlight };

    expect(() => structuredClone(runner.game.getFlowState())).not.toThrow();

    const restored = GameRunner.fromSnapshot(
      structuredClone(runner.getSnapshot()),
      EachPlayerGame as unknown as Parameters<typeof GameRunner.fromSnapshot>[1],
    );
    const restoredEngine = liveEngineOf(restored.game);
    const restoredTop = restoredEngine.stack[restoredEngine.stack.length - 1];
    const relinked = restoredTop.data?.spotlight;
    expect(relinked).toBeInstanceOf(Player);
    expect((relinked as Player).seat).toBe(2);
    expect(relinked).toBe(restored.game.getPlayer(2));
  });

  it('leaves plain frame data untouched, including the `eligibleSeats` number[] that turnSequence reads', () => {
    const runner = startEachPlayer();
    const position = runner.game.getFlowState()!.position;
    const frames = Object.values(position.frameData ?? {});
    const withSeats = frames.find((f) => Array.isArray(f.eligibleSeats));
    expect(withSeats, 'the eachPlayer fixture should publish eligibleSeats').toBeTruthy();
    expect(withSeats!.eligibleSeats).toEqual([1, 2]);
    for (const seat of withSeats!.eligibleSeats as unknown[]) {
      expect(typeof seat).toBe('number');
    }
  });
});

class PlayerOverrideGame extends Game<PlayerOverrideGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(Action.create('pass').execute(() => ({ success: true })));
    this.setFlow({
      root: sequence(
        // A player: override makes the engine save the previous current player (a live Player) in frame data.
        actionStep({
          actions: ['pass'],
          player: (ctx: FlowContext) => (ctx.game as PlayerOverrideGame).getPlayer(2)!,
        }),
        actionStep({ actions: ['pass'] }),
      ),
    });
  }
}

describe('`previousPlayer` (the case that used to have a hand-written special case)', () => {
  it('round-trips through a cloned snapshot and still restores the overridden player', () => {
    const runner = new GameRunner({
      GameClass: PlayerOverrideGame as unknown as Parameters<typeof GameRunner.fromSnapshot>[1],
      gameType: 'player-override',
      gameOptions: { playerCount: 2, seed: 'override' },
    });
    runner.start();

    const engine = liveEngineOf(runner.game);
    const saved = engine.stack.find((f) => f.data?.playerSaved === true);
    expect(saved, 'the override step should have saved the previous player').toBeTruthy();
    expect(saved!.data!.previousPlayer).toBeInstanceOf(Player);

    expect(() => structuredClone(runner.game.getFlowState())).not.toThrow();

    const restored = GameRunner.fromSnapshot(
      structuredClone(runner.getSnapshot()),
      PlayerOverrideGame as unknown as Parameters<typeof GameRunner.fromSnapshot>[1],
    );
    const restoredEngine = liveEngineOf(restored.game);
    const restoredSaved = restoredEngine.stack.find((f) => f.data?.playerSaved === true);
    expect(restoredSaved, 'the restored stack should still carry the saved frame').toBeTruthy();
    expect(restoredSaved!.data!.previousPlayer).toBe(restored.game.getPlayer(1));

    const overridden = restored.game.getFlowState()!.currentPlayer;
    expect(overridden).toBe(2);
    const result = restored.performAction('pass', 2, {});
    expect(result.success).toBe(true);
    expect(restored.game.getFlowState()!.currentPlayer).toBe(1);
  });
});
