export { Action } from './action-builder.js';
export { evaluateCondition } from './action.js';
export { DEFAULT_TEXT_MAX_LENGTH, isSeatExpiry, isSeatUndo } from './types.js';
export type { TextPattern } from './text-rules.js';
export type {
  AnnotatedChoice,
  SelectionType,
  Selection,
  BaseSelection,
  ChoiceSelection,
  ElementSelection,
  ElementsSelection,
  TextSelection,
  NumberSelection,
  ActionContext,
  ActionDefinition,
  ActionResult,
  ExecuteResult,
  FollowUpAction,
  FollowUpOffer,
  SerializedAction,
  SerializedSeatExpiry,
  SerializedSeatUndo,
  HistoryEntry,
  ValidationResult,
  RefWithRole,
  ChoiceBoardRefs,
  DependentFilter,
  // Debug tracing types
  ConditionDetail,
  PickTrace,
  ActionTrace,
  // Human-readable debug types
  PickDebugInfo,
  ActionDebugInfo,
  // Repeating selections types
  RepeatConfig,
  RepeatingSelectionState,
  PendingActionState,
  OnSelectContext,
} from './types.js';

// Action temp state helper (for choices → execute state persistence)
export {
  actionTempState,
  type ActionTempState,
} from './helpers.js';
