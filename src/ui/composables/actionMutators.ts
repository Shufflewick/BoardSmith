import type { BoardInteraction } from './useBoardInteraction.js';
import type { EnrichedActionMetadata, StartOptions, UseActionControllerReturn } from './useActionControllerTypes.js';
import { copyOfChoice, refsHighlight } from './actionControllerHelpers.js';

export interface ActionMutatorGuards {
  isViewingHistory: () => boolean;
  isMyTurn: () => boolean;
  isCompleted: () => boolean;
  disabledReason: (actionName: string) => string | undefined;
  actionMetadata: (actionName: string) => EnrichedActionMetadata | undefined;
}

export interface ActionMutators {
  startAction(actionName: string, options?: StartOptions): Promise<void>;
  executeAction(actionName: string, args: Record<string, unknown>): Promise<boolean>;
  setSelectionValue(selectionName: string, value: unknown): Promise<boolean>;
  toggleMultiSelectValue(selectionName: string, value: unknown, copy?: number): Promise<void>;
  appendListValue(selectionName: string, value: unknown): Promise<void>;
  updateMultiSelectBoardHighlights(): void;
}

type MutatorController = Pick<
  UseActionControllerReturn,
  | 'start'
  | 'execute'
  | 'currentAction'
  | 'fill'
  | 'toggleMultiSelect'
  | 'appendListEntry'
  | 'resumeFollowUp'
  | 'heldFollowUp'
  | 'actionStartTick'
  | 'currentPick'
  | 'currentChoices'
  | 'multiSelectDraft'
>;

export function createActionMutators(
  controller: MutatorController,
  board: BoardInteraction | undefined,
  guards: ActionMutatorGuards,
): ActionMutators {
  async function startAction(actionName: string, options?: StartOptions): Promise<void> {
    if (guards.isViewingHistory()) return;
    if (guards.disabledReason(actionName)) return;
    if (controller.heldFollowUp.value?.action === actionName) {
      await controller.resumeFollowUp();
      return;
    }
    const meta = guards.actionMetadata(actionName);
    if (!meta || meta.selections.length === 0) {
      await executeAction(actionName, {});
      return;
    }
    // Clear before start(), never after (#185): its fetch fills the board inside the await, and a later clear leaves the board dead.
    board?.clear();
    const startTick = controller.actionStartTick.value;
    await controller.start(actionName, options);
    if (controller.currentAction.value !== actionName && controller.actionStartTick.value === startTick) board?.clear();
  }

  async function executeAction(actionName: string, args: Record<string, unknown>): Promise<boolean> {
    if (guards.isViewingHistory()) return false;
    if (!guards.isMyTurn()) return false;
    if (guards.isCompleted()) return false;
    if (guards.disabledReason(actionName)) return false;
    const filteredArgs: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(args)) if (value !== null) filteredArgs[key] = value;
    // A custom board may start its next pick the moment isExecuting drops (#445), so clear only if no newer action started.
    const startTick = controller.actionStartTick.value;
    await controller.execute(actionName, filteredArgs);
    if (controller.actionStartTick.value === startTick) board?.clear();
    return true;
  }

  async function setSelectionValue(selectionName: string, value: unknown): Promise<boolean> {
    if (guards.isViewingHistory()) return false;
    const result = await controller.fill(selectionName, value);
    return result.valid;
  }

  async function toggleMultiSelectValue(selectionName: string, value: unknown, copy?: number): Promise<void> {
    if (guards.isViewingHistory()) return;
    await controller.toggleMultiSelect(selectionName, value, copy);
    updateMultiSelectBoardHighlights();
  }

  async function appendListValue(selectionName: string, value: unknown): Promise<void> {
    if (guards.isViewingHistory()) return;
    await controller.appendListEntry(selectionName, value);
    updateMultiSelectBoardHighlights();
  }

  function updateMultiSelectBoardHighlights(): void {
    if (!board) return;
    const draft = controller.multiSelectDraft.value;
    const selectedValues = draft?.values ?? [];
    const choices = controller.currentChoices.value;
    const refs = draft?.values.flatMap((val, i) => copyOfChoice(choices, val, draft.copies[i])?.refs ?? []) ?? [];
    if (refs.length === 0) {
      board.setHoveredChoice(null);
      return;
    }
    board.setHoveredChoice({
      value: selectedValues,
      display: `${selectedValues.length} selected`,
      ...refsHighlight(refs),
    });
  }

  return { startAction, executeAction, setSelectionValue, toggleMultiSelectValue, appendListValue, updateMultiSelectBoardHighlights };
}
