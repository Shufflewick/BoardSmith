import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Action, Game, Player, Space, actionStep, loop, type ElementJSON, type GameOptions } from '../engine/index.js';
import { executeOp, type GameDefinitionLike } from './stateless-ops.js';
import { succeeded } from './op-result.test-helper.js';
import { boundaryKeyOf } from './testing/boundary-stamp.js';
import type { GameStateSnapshot } from '../engine/utils/index.js';

const RESTORE_MS = 700;
const BATTLE_MS = 3000;
const SERIALIZE_MS = 40;
const OFFER_MS = 500;

// Each phase moves the faked clock by its own amount, so the report can be checked without measuring real time.
class Ledger extends Space<BattleGame> {
  override toJSON(): ElementJSON {
    vi.advanceTimersByTime(SERIALIZE_MS);
    return super.toJSON();
  }
}

class BattleGame extends Game<BattleGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    vi.advanceTimersByTime(RESTORE_MS);
    this.create(Ledger, 'ledger');
    this.registerAction(
      Action.create('battle').execute(() => {
        vi.advanceTimersByTime(BATTLE_MS);
        return { success: true, followUp: { action: 'loot', args: {} } };
      }),
    );
    this.registerAction(
      Action.create('loot')
        .prompt(() => {
          vi.advanceTimersByTime(OFFER_MS);
          return 'Take the spoils';
        })
        .execute(() => ({ success: true })),
    );
    this.setFlow({
      root: loop({ maxIterations: 100, do: actionStep({ actions: ['battle'], player: (ctx) => ctx.game.getPlayer(1)! }) }),
    });
  }
}

const battleDef: GameDefinitionLike = { gameClass: BattleGame, gameType: 'battle', minPlayers: 1, maxPlayers: 2 };
const gameOptions = { playerCount: 1, seed: 'phase-timing' };
const battle = (snapshot: GameStateSnapshot) => ({ type: 'action', actionName: 'battle', player: 1, args: {}, boundaryKey: boundaryKeyOf(snapshot) }) as const;

function phasesOf(result: { phaseMs?: { restore: number; apply: number; serialize: number } }) {
  if (result.phaseMs === undefined) throw new Error('Expected the op to report phaseMs, but it reported none.');
  return result.phaseMs;
}

describe('op phase timings (#1984)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports how long restoring, applying and serializing took when the host asks', async () => {
    const started = succeeded(await executeOp(battleDef, gameOptions, null, null, { type: 'start' }));

    const before = Date.now();
    const moved = succeeded(await executeOp(battleDef, gameOptions, started.snapshot, null, battle(started.snapshot), { measurePhases: true }));
    const elapsed = Date.now() - before;

    expect(moved.followUp?.action).toBe('loot');
    const { restore, apply, serialize } = phasesOf(moved);
    expect(restore).toBe(RESTORE_MS);
    expect(apply).toBeGreaterThanOrEqual(BATTLE_MS + OFFER_MS);
    expect(serialize).toBeGreaterThanOrEqual(SERIALIZE_MS);
    expect(restore + apply + serialize).toBe(elapsed);
  });

  it('reports nothing unless the host asks, since a deployed Worker clock stands still while an op runs', async () => {
    const started = succeeded(await executeOp(battleDef, gameOptions, null, null, { type: 'start' }));

    const moved = succeeded(await executeOp(battleDef, gameOptions, started.snapshot, null, battle(started.snapshot)));

    expect(moved).not.toHaveProperty('phaseMs');
  });
});
