import type { GameStateSnapshot } from '../../engine/utils/index.js';
import { declaredGameOptionsOf, withDeclaredGameOptions } from '../../session/game-option-selection.js';
import { executeOp, type GameDefinition } from '../../session/index.js';
import type { MultiplayerHostOptions, TableRules } from './multiplayer-host.js';
import { serveRules } from './rules-worker.js';
import { reloadTableRules } from './table-rules-reload.js';
import type { GameTutorial } from '../../engine/tutorial/types.js';

export type TableDefinition = Pick<
  GameDefinition,
  'gameType' | 'displayName' | 'firstTurnTip' | 'minPlayers' | 'maxPlayers' | 'presets' | 'playerOptions' | 'colorPalette' | 'persistence'
> & {
  readonly declaredGameOptions?: ReturnType<typeof declaredGameOptionsOf>;
  // Each lesson's id and learner seat only: the steps are functions, which cannot leave the worker.
  readonly tutorial?: { learnerSeat: number } | { lessons: { id: string; learnerSeat: number }[] };
  // Names only: the scenarios are functions, which cannot leave the worker.
  readonly scenarios: readonly string[];
};

export interface TableCalls {
  executeOp: Parameters<MultiplayerHostOptions['executeOp']>;
  carry: Parameters<TableRules['carry']>;
}

// Called from the bundle entry bundleTableRules writes, which fallow cannot see.
// fallow-ignore-next-line unused-export
export function serveTableRules(rules: GameDefinition | undefined): void {
  serveRules(rules, (gameDefinition, gameOptions) => {
    const definition = withDeclaredGameOptions(gameDefinition, gameOptions);
    const ready: TableDefinition = {
      gameType: definition.gameType,
      displayName: definition.displayName,
      firstTurnTip: definition.firstTurnTip,
      minPlayers: definition.minPlayers,
      maxPlayers: definition.maxPlayers,
      presets: definition.presets,
      playerOptions: definition.playerOptions,
      colorPalette: definition.colorPalette,
      persistence: definition.persistence,
      declaredGameOptions: declaredGameOptionsOf(definition),
      tutorial: definition.tutorial && tutorialSeats(definition.tutorial),
      scenarios: Object.keys(definition.scenarios ?? {}),
    };
    return {
      ready,
      handlers: {
        executeOp: ([options, snapshot, pendingState, op, hostOptions]: TableCalls['executeOp']) =>
          executeOp(definition, options, snapshot, pendingState, op, hostOptions),
        carry: ([options, snapshot, hostOptions]: TableCalls['carry']) =>
          reloadTableRules(definition, options, snapshot as GameStateSnapshot, hostOptions),
      },
    };
  });
}

function tutorialSeats(tutorial: GameTutorial): TableDefinition['tutorial'] {
  if (!('lessons' in tutorial)) return { learnerSeat: tutorial.learnerSeat };
  return { lessons: tutorial.lessons.map(({ id, learnerSeat }) => ({ id, learnerSeat })) };
}
