export { FlowEngine, FlowHaltedError } from './engine.js';

export {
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
} from './builders.js';

export { dueSeats, canSeatAct, availableActionsForSeat, followUpForSeat, turnSequence, orderSeatsByTurn } from './seat-activity.js';
export type { SeatActivityState } from './seat-activity.js';

// Compare turns with flowBoundaryKey, never by comparing due-seat sets.
export { flowBoundaryKey } from './boundary-key.js';
export type { BoundaryKeyState } from './boundary-key.js';
export { toPublicFlowState } from './public-flow-state.js';
export type { PublicFlowState } from './public-flow-state.js';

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
} from './types.js';
