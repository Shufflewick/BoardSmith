/// <reference path="../types/node-globals.d.ts" />
/// <reference path="../ui/global.d.ts" />

export { ENGINE_CONTRACT, ENGINE_REVISION, PLATFORM_PROTOCOL_VERSION } from '../contract/index.js';
export type { EngineContract, EngineContractRevision, PlatformProtocolVersion } from '../contract/index.js';

export {
  GameElement,
  Space,
  Piece,
  Card,
  Hand,
  Deck,
  Die,
  DicePool,
  Grid,
  GridCell,
  HexGrid,
  HexCell,
  Game,
  ElementCollection,
  PersistentMap,
  DEFAULT_COLOR_PALETTE,
  WORLD_PARTITION_ID_FLOOR,
  RandomnessForbiddenError,
  GAME_ROOT_FIELD_AUDIENCE,
  isEngineRootField,
  ENGINE_OWNED_GAME_OPTION_KEYS,
  animationFloorOf,
} from './element/index.js';

export type {
  GameRootFieldAudience,
  PlayerOf,
  MessageEntry,
  MessageOptions,
  FormattedMessage,
  ElementClass,
  ElementContext,
  ElementTree,
  ElementJSON,
  ElementFinder,
  ElementAttributes,
  SeatAttributeDerivation,
  Sorter,
  GameOptions,
  GameClass,
  GamePhase,
  RunOutcome,
  PlayerViewFunction,
  GameRandom,
  ElementLayout,
  HexOrientation,
  LayoutDirection,
  LayoutAlignment,
  DieSides,
  AnimationEvent,
  AnimationFloor,
  SeatViewJSON,
  RestoreOnlyRootField,
  ActionSpaceView,
  ActionSchemaView,
  ArgTemplate,
} from './element/index.js';
export type { RandomState } from '../utils/random.js';

// The kind types are exported so a game's declaration output can name them (TS2742).
export {
  defineMetrics,
  type GameMetrics,
  type Metric,
  type MetricKinds,
  type CountMetric,
  type ElementCountMetric,
  type CategoryCountMetric,
  type RatioMetric,
  type SampleMetric,
  type EndSampleMetric,
  type CategoryMetric,
  type SegmentMetric,
  type FinalScoreMetric,
} from './metrics.js';
export { parseCsv, type CsvColumnType, type CsvValue, type CsvRow } from './utils/csv.js';

export {
  Player,
  addAbility,
  hasUnusedAbility,
  spendAbility,
  countUnusedAbilities,
  groupAbilities,
} from './player/index.js';

export type { Ability, PlayerStatus } from './player/index.js';

export {
  monotonicTrack,
  counterTrack,
  canAddToTrack,
  addToTrack,
  incrementCounter,
  isTrackComplete,
  trackPoints,
} from './scoring/index.js';

export type {
  TrackEntry,
  TrackConfig,
  MonotonicTrackConfig,
  CounterTrackConfig,
  TrackState,
  MonotonicTrackState,
  CounterTrackState,
} from './scoring/index.js';

export { canPlayerSee } from './element/visibility.js';

export type { VisibilityMode, VisibilityState } from './element/visibility.js';

export { Action, evaluateCondition } from './action/index.js';
export { subjectType, eitherSubject, MAX_SUBJECT_ROWS, type SubjectType, type SubjectTypeOptions, type SubjectBinding } from './action/subject-type.js';
export { subjectIndex, type SubjectIndex, type SubjectEntry, type SubjectVerb } from './action/subject-index.js';

export { actionTempState, type ActionTempState } from './action/index.js';

export { DEFAULT_TEXT_MAX_LENGTH, isSeatExpiry, isSeatUndo, isExternalResult } from './action/index.js';

export type {
  AnnotatedChoice,
  SelectionType,
  Selection,
  BaseSelection,
  ChoiceSelection,
  ElementSelection,
  ElementsSelection,
  TextSelection,
  TextPattern,
  NumberSelection,
  ActionContext,
  ActionDefinition,
  ActionResult,
  ExecuteResult,
  FollowUpAction,
  FollowUpOffer,
  ValidationResult,
  RefWithRole,
  ChoiceBoardRefs,
  PickFilter,
  ConditionDetail,
  PickTrace,
  ActionTrace,
  PickDebugInfo,
  ActionDebugInfo,
  PendingActionState,
} from './action/index.js';

export {
  FlowEngine,
  FlowHaltedError,
  sequence,
  phase,
  loop,
  repeat,
  eachPlayer,
  forEach,
  actionStep,
  simultaneousActionStep,
  switchOn,
  ifThen,
  execute,
  externalResult,
  externalWork,
  setVar,
  dueSeats,
  canSeatAct,
  availableActionsForSeat,
  followUpForSeat,
  turnSequence,
  orderSeatsByTurn,
  flowBoundaryKey,
  toPublicFlowState,
} from './flow/index.js';

export type {
  FlowNodeType,
  FlowPosition,
  FlowContext,
  FlowNode,
  FlowState,
  PublishedFollowUp,
  FlowDebugInfo,
  FlowDefinition,
  BaseFlowConfig,
  SequenceConfig,
  LoopConfig,
  RepeatNodeConfig,
  EachPlayerConfig,
  ForEachConfig,
  ActionStepConfig,
  TurnScope,
  StepTiming,
  TurnRun,
  SimultaneousActionStepConfig,
  SwitchConfig,
  IfConfig,
  ExecuteConfig,
  ExternalResultConfig,
  ExternalWork,
  ExternalVerdict,
  ExternalAdvance,
  PendingExternalWork,
  JsonValue,
  PhaseConfig,
  PlayerAwaitingState,
  SeatActivityState,
  BoundaryKeyState,
  PublicFlowState,
} from './flow/index.js';

export {
  enumerateLegalMoves,
  createActionCheckpoint,
  checkpointAt,
  checkpointCount,
} from './utils/index.js';

export type {
  ActionCheckpoint,
  ActionCheckpointWindow,
  HeadCheckpoint,
  OlderCheckpoint,
  ElementRecord,
  TreeChanges,
  CheckpointAbsence,
  CheckpointPolicy,
  UndoPolicy,
} from './utils/index.js';

export { whenForced } from './tutorial/predicates.js';

export type {
  SelectionMatcher,
  TutorialGateContext,
  TutorialAdvanceCondition,
  TutorialGateCondition,
  TutorialGate,
  TutorialGateAllowList,
  TutorialStep,
  TutorialScriptContext,
  TutorialScriptedMove,
  TutorialGateActionSet,
  TutorialDefinition,
  TutorialLesson,
  TutorialCourse,
  GameTutorial,
  TutorialChoice,
  TutorialOutcome,
  TutorialProgress,
  TutorialStepView,
  Annotation,
  AnnotationTarget,
  AnnotationPlacement,
  ElementRef,
} from './tutorial/types.js';

export { PlayerFacingError, NotSimulableError, RedactedAttributeError, MoveListTooLargeError } from './errors.js';

// Exported here because boardsmith/world may import only the engine at runtime (#270).
export { devWarn } from '../utils/dev.js';
