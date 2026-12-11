// Bundled beside the rules: it builds game objects from the author's classes, so it must run on the engine they were built with.
import { GameRunner } from '../../runtime/index.js';
import type { GameStateSnapshot } from '../../engine/utils/index.js';
import { actionCountOf } from '../../engine/utils/snapshot.js';
import { executeOp, type GameDefinitionLike, type OpResultFor, type RulesReload } from '../../session/index.js';

type HostOptions = { teachingDisabled?: boolean; now: number; tutorial?: boolean; scenario?: boolean };

export async function reloadTableRules(
  definition: GameDefinitionLike,
  gameOptions: { playerCount: number },
  snapshot: GameStateSnapshot,
  { tutorial, scenario, ...hostOptions }: HostOptions,
): Promise<RulesReload> {
  const restore = (state: GameStateSnapshot): Promise<OpResultFor<'start'>> =>
    executeOp(definition, gameOptions, null, null, { type: 'start' }, {
      ...hostOptions,
      seedSnapshot: state,
      // The open step keeps the instant it opened, as the host keeps its deadline, so a save gives nobody more time (#1535).
      keepStepClock: true,
      fullHistory: true,
    });

  const restored = await restore(snapshot);
  if (restored.success) return { kind: 'restored', result: restored };

  const restoreError = restored.error;
  const moves = actionCountOf(snapshot);
  const failed = (replayError: string): RulesReload => ({
    kind: 'failed',
    reason:
      `the game's saved position does not fit them (${restoreError}), and replaying its ` +
      `${moves} move${moves === 1 ? '' : 's'} on them failed too (${replayError})`,
  });

  if (tutorial === true) {
    return failed("a tutorial game cannot be replayed, since a replay starts from the game's opening and skips the tutorial and its setup");
  }
  if (scenario === true) {
    return failed("a game started from a scenario cannot be replayed, since a replay starts from the game's normal deal and skips the scenario");
  }
  if (snapshot.gameOptions === undefined) {
    return failed('the saved state does not record the options the game started with, so there is nothing to replay from');
  }
  let replayed: GameStateSnapshot;
  try {
    replayed = GameRunner.replay(
      {
        GameClass: definition.gameClass,
        gameType: definition.gameType,
        gameOptions: snapshot.gameOptions as { playerCount: number },
        checkpoints: { ...definition.checkpoints, history: 'full' },
        undo: definition.undo,
      },
      snapshot,
    ).getSnapshot();
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
  const result = await restore(replayed);
  if (!result.success) return failed(result.error);
  return { kind: 'replayed', restoreError, moves, result };
}
