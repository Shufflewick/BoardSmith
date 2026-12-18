export type { CheckpointPolicy, UndoPolicy, GameClass } from '../engine/index.js';

export type {
  GameDefinition,
  PlayerGameState,
  PlayerOptionDefinition,
  StandardPlayerOption,
  NumberPlayerOption,
  BooleanPlayerOption,
  ExclusivePlayerOption,
  PlayerConfig,
  GamePreset,
  PresetSeat,
  GameOptionDefinition,
  NumberOption,
  SelectOption,
  BooleanOption,
  PickMetadata,
  PickFilter,
  PickChoicesResponse,
  PickTrace,
  ActionMetadata,
} from './types.js';

export { ErrorCode } from './types.js';
export type { GameScenarios } from './scenarios.js';

export {
  buildActionMetadata,
  buildPlayerState,
} from './utils.js';

export {
  type ColorChoice,
  type ColorOptionDefinition,
} from './colors.js';

export {
  selectGameOptions,
  parseGameOptionList,
  GameOptionSelectionError,
  isGameOptionSelectionError,
  HOST_OWNED_GAME_OPTION_KEYS,
  type GameOptionSelection,
} from './game-option-selection.js';

export { PickHandler } from './pick-handler.js';

export { debuggingOffMessage } from './utils.js';

export { snapshotTree, snapshotFlowState } from '../engine/utils/index.js';

export * from './stateless-ops.js';
export { searchBotPosition, type SearchPosition } from './bot-position.js';
export { buildExternalReport } from './external-report.js';
export { parseExecutorOp, type ParsedExecutorOp } from './parse-executor-op.js';

export * from './snapshot-session-host.js';
export type { HostWorkGate } from './host-work-gate.js';

export {
  GAME_BACKENDS,
  isGameBackend,
  resolveCapabilities,
  capabilityContradictions,
  shipsBot,
} from './capabilities.js';
export type { CapabilityInputs, CompiledRules, GameBackend, GameCapabilities } from './capabilities.js';

export {
  TIME_PER_TURN_MS,
  DEFAULT_TIME_PER_TURN,
  WATCH_SECONDS_CEILING,
  maxWatchSecondsProblem,
  timePerTurnProblem,
  timedStepDeadline,
  type TimePerTurn,
} from './time-per-turn.js';

export {
  firstTurnTipProblem,
  resolveFirstTurnTip,
} from './first-turn-tip.js';
