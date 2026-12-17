// Runs in GameShell, not the Action Panel, so board play keeps working when the panel is hidden or replaced.
import { computed, watch, nextTick, type Ref, type ComputedRef } from 'vue';
import type { BoardInteraction, BoardTarget, ElementRef } from './useBoardInteraction.js';
import { matchesRef } from './useBoardInteraction.js';
import type {
  UseActionControllerReturn,
  EnrichedActionMetadata,
  ChoiceWithRefs,
  EnrichedValidElement,
} from './useActionControllerTypes.js';
import { answerMark, availableActionMetadata, choiceBoardTarget, choiceCopies, multiSelectFullReason, orderedChoiceFullReason, orderedListFullReason, resolvePickCounts, snapshotMetadata } from './actionControllerHelpers.js';
import { devWarn } from '../../utils/dev.js';
import { createActionMutators } from './actionMutators.js';
import { usableVerbs } from './sharedSelection.js';
import { ownValue } from '../../utils/own-key.js';

interface BoardActionBridgeOptions {
  controller: UseActionControllerReturn;
  boardInteraction: BoardInteraction;
  isMyTurn: Ref<boolean | undefined> | ComputedRef<boolean | undefined>;
  autoEndTurn: Ref<boolean> | ComputedRef<boolean>;
  actionMetadata: Ref<Record<string, EnrichedActionMetadata> | undefined> | ComputedRef<Record<string, EnrichedActionMetadata> | undefined>;
  availableActions: Ref<string[]> | ComputedRef<string[]>;
  // A disabled action stays available so the panel can explain it, so the board must refuse it separately.
  disabledActions: Ref<Record<string, string> | undefined> | ComputedRef<Record<string, string> | undefined>;
  isViewingHistory: Ref<boolean> | ComputedRef<boolean>;
  completed?: Ref<boolean | undefined> | ComputedRef<boolean | undefined>;
  runnerIdentity: Ref<RunnerIdentity | undefined> | ComputedRef<RunnerIdentity | undefined>;
  /** Fires right before and right after the bridge auto-executes a lone no-pick action on behalf of the player. */
  onAutoExecute?: (phase: 'start' | 'end') => void;
}

export interface RunnerIdentity {
  gameInstanceId: string;
  restoreEpoch: number;
}

function elementClickRef(ve: EnrichedValidElement): ElementRef {
  const ref =
    ve.refs?.find(r => r.role === 'highlight')?.ref ??
    ve.refs?.[0]?.ref;
  return ref ?? { id: ve.id };
}

export function isChoosableElement(ve: EnrichedValidElement, target: ElementRef): boolean {
  if (ve.disabled) return false;
  return ve.id === target.id || matchesRef(target, elementClickRef(ve));
}

export function findStartCandidate(
  controller: UseActionControllerReturn,
  target: ElementRef,
): { action: string; pick: string; element: EnrichedValidElement } | undefined {
  for (const [action, { pick, elements }] of controller.startCandidates.value) {
    const element = elements.find(e => isChoosableElement(e, target));
    if (element) return { action, pick, element };
  }
  return undefined;
}

function boardTarget(ve: EnrichedValidElement): BoardTarget & { display: string } {
  return { id: ve.id, ref: elementClickRef(ve), disabled: ve.disabled, display: ve.display ?? String(ve.id) };
}

export function useBoardActionBridge(opts: BoardActionBridgeOptions): void {
  const { controller, boardInteraction: board, isMyTurn, autoEndTurn, actionMetadata, availableActions, disabledActions, isViewingHistory, completed, runnerIdentity } = opts;

  const currentAction = controller.currentAction;
  const currentPick = controller.currentPick;
  const currentArgs = controller.currentArgs;
  const isExecuting = controller.isExecuting;

  const actionsWithMetadata = computed(() => availableActionMetadata(availableActions.value ?? [], actionMetadata.value));

  function actionDisabledReason(actionName: string): string | undefined {
    return disabledActions?.value?.[actionName];
  }

  const currentActionMeta = computed<EnrichedActionMetadata | null>(() => {
    if (!currentAction.value) return null;
    return snapshotMetadata(currentAction.value, controller.actionSnapshot?.value)
      ?? actionsWithMetadata.value.find(a => a.name === currentAction.value) ?? null;
  });

  const currentPickCounts = computed(() =>
    resolvePickCounts(
      currentPick.value,
      controller.actionSnapshot?.value?.pickSnapshots,
    )
  );
  const currentMultiSelect = computed(() => currentPickCounts.value.multiSelect);
  const currentOrderedList = computed(() => currentPickCounts.value.orderedList);

  const offeredChoices = controller.currentChoices;
  const offeredElements = controller.validElements;

  const { startAction, executeAction, setSelectionValue, toggleMultiSelectValue, appendListValue, updateMultiSelectBoardHighlights } = createActionMutators(
    controller,
    board,
    {
      isViewingHistory: () => isViewingHistory.value,
      isMyTurn: () => !!isMyTurn.value,
      isCompleted: () => !!completed?.value,
      disabledReason: actionDisabledReason,
      actionMetadata: (name) => actionsWithMetadata.value.find(a => a.name === name),
    },
  );
  watch([controller.multiSelectDraft, offeredChoices], ([draft]) => {
    if (draft) updateMultiSelectBoardHighlights();
  });

  // The endTurn broadcast lands on a separate channel after completion, so a one-shot skip=false would see stale actions.
  let autoEndArmed = false;

  // A refused auto-start is left to the player until a new offer arrives, so a refusal is never resent in a loop (#1562).
  let autoStarted: { action: string; offer: EnrichedActionMetadata[] } | undefined;
  let refused: typeof autoStarted;
  watch(() => controller.lastActionResult.value, (last) => {
    if (last && !last.result.success && last.action === autoStarted?.action) refused = autoStarted;
  });

  function tryAutoStartSingleAction(skipNoSelections = false): void {
    if (autoEndTurn.value === false) return;
    if (!isMyTurn.value) return;
    if (currentAction.value) return;
    if (isExecuting.value) return;
    if (controller.pendingFollowUp.value) return;

    const actions = actionsWithMetadata.value;
    if (actions.length !== 1) return;
    const action = actions[0];

    // Checked here, not by filtering the list: filtering would auto-execute a lone pass the moment another action went grey.
    if (actionDisabledReason(action.name)) return;
    if (action.manual) {
      autoEndArmed = false;
      return;
    }
    if (refused?.action === action.name && refused.offer === actions) return;
    autoStarted = { action: action.name, offer: actions };

    if (action.selections.length > 0) {
      autoEndArmed = false;
      void startAction(action.name);
    } else if (!skipNoSelections && actionMetadata.value) {
      autoEndArmed = false;
      devWarn(
        `autoexec:manual-hint:${action.name}`,
        `Action "${action.name}" is the only option and was auto-executed for the player. ` +
          `If this action should require a deliberate tap (e.g. a draw), mark it .manual().`,
      );
      opts.onAutoExecute?.('start');
      void Promise.resolve(executeAction(action.name, {})).finally(() => opts.onAutoExecute?.('end'));
    }
  }

  // Actions churn across ticks during a turn transition, so auto-start runs once per flush after it settles, not on each tick.
  let autoStartScheduled = false;
  let pendingSkipNoSelections = true;

  function scheduleAutoStart(skipNoSelections: boolean): void {
    pendingSkipNoSelections = pendingSkipNoSelections && skipNoSelections;
    if (autoStartScheduled) return;
    autoStartScheduled = true;
    void nextTick(() => {
      autoStartScheduled = false;
      const skip = pendingSkipNoSelections;
      pendingSkipNoSelections = true;
      tryAutoStartSingleAction(skip);
    });
  }

  watch([() => isMyTurn.value, actionsWithMetadata], () => {
    if (!isMyTurn.value) autoEndArmed = false;
    scheduleAutoStart(false);
  }, { immediate: true });

  watch(() => availableActions.value, (actions, oldActions) => {
    let shouldClear = false;
    // An empty action list is a transient transition state; clearing on it killed a freshly auto-started move.
    if (currentAction.value && actions.length > 0 && !actions.includes(currentAction.value)) shouldClear = true;
    if (oldActions && oldActions.length > 0 && actions.length > 0) {
      if (!actions.some(a => oldActions.includes(a))) shouldClear = true;
    }
    if (shouldClear) {
      // A server-pending followUp is never in availableActions by design; clearing it kills live chains.
      const serverPending = controller.pendingOnServer?.value ?? false;
      if (!serverPending) {
        controller.cancel();
        board.clear();
      }
    }
    scheduleAutoStart(autoEndArmed ? false : true);
  });

  // An undo or new game can leave availableActions byte-identical and validElements frozen, so only the runner identity shows stale ids.
  let observedRunner: RunnerIdentity | undefined;
  watch(() => runnerIdentity?.value, (runner) => {
    if (!runner) return;
    const previous = observedRunner;
    observedRunner = runner;
    if (!previous) return;
    if (runner.gameInstanceId === previous.gameInstanceId && runner.restoreEpoch === previous.restoreEpoch) return;
    controller.cancel();
    board.clear();
    scheduleAutoStart(true);
  }, { immediate: true });

  watch(() => isViewingHistory.value, (browsing) => {
    if (!browsing) scheduleAutoStart(true);
  });
  watch(
    () => isViewingHistory.value && currentAction.value !== null && !controller.pendingOnServer.value,
    (unheldInHistory) => {
      if (!unheldInHistory) return;
      controller.cancel();
      board.clear();
    },
  );

  watch(isExecuting, (executing, wasExecuting) => {
    if (wasExecuting && !executing) scheduleAutoStart(false);
  });

  // A step-wise completion never toggles isExecuting, so arm the auto-end here for the endTurn broadcast that comes later.
  watch(() => controller.actionCompletedTick.value, () => {
    autoEndArmed = true;
    scheduleAutoStart(false);
  });

  // The final hop's tick pulses while pendingFollowUp is still true, so the armed auto-start bails; retry when it clears.
  watch(() => controller.pendingFollowUp.value, (pending, wasPending) => {
    if (wasPending && !pending) scheduleAutoStart(autoEndArmed ? false : true);
  });

  const shownAction = computed(() => (isViewingHistory.value ? null : currentAction.value));
  const shownPick = computed(() => (isViewingHistory.value ? null : currentPick.value));

  function feedStartCandidates(): void {
    board.setDraggableSelectedElement(null);
    const offered = new Map<number, { action: string; pick: string; element: EnrichedValidElement }>();
    for (const [action, { pick, elements }] of controller.startCandidates.value) {
      for (const element of elements) {
        const held = offered.get(element.id);
        if (!held || (held.element.disabled && !element.disabled)) offered.set(element.id, { action, pick, element });
      }
    }
    const targets = new Map([...offered.values()].map(({ element }) => [element.id, boardTarget(element)] as const));
    enableThings(targets);
    board.setValidElements([...targets.values()], (elementId: number) => {
      if (pressThing(elementId)) return;
      const start = offered.get(elementId);
      if (start) void startAction(start.action, { args: { [start.pick]: elementId } });
    });
  }

  function enableThings(targets: Map<number, ReturnType<typeof boardTarget>>): void {
    for (const entry of controller.subjects.value.things) {
      if (entry.element === undefined || usableVerbs(entry).length === 0) continue;
      const held = targets.get(entry.element);
      targets.set(entry.element, { id: entry.element, ref: held?.ref ?? { id: entry.element }, display: held?.display ?? entry.label });
    }
  }

  function pressThing(elementId: number): boolean {
    const entry = controller.subjects.value.things.find((thing) => thing.element === elementId);
    const verbs = entry ? usableVerbs(entry) : [];
    if (!entry || verbs.length === 0) return false;
    controller.select(entry);
    if (verbs.length === 1) void startAction(verbs[0]!, { subject: entry });
    return true;
  }

  watch([shownPick, offeredElements, offeredChoices, controller.startCandidates, controller.subjects, controller.multiSelectDraft], ([selection]) => {
    if (!selection) {
      feedStartCandidates();
      return;
    }

    if (currentAction.value && currentActionMeta.value) {
      const idx = currentActionMeta.value.selections.findIndex(s => s.name === selection.name);
      board.setCurrentPick(idx, selection.name);
    }

    let validElems: { id: number; ref: ElementRef; disabled?: string; display?: string }[] = [];
    let onSelect: ((id: number) => void) | null = null;

    const draft = controller.multiSelectDraft.value;
    const entries = draft?.selectionName === selection.name ? draft.values : [];
    const drafted = entries.length;
    const limitReason = (value: unknown, copy?: number): string | undefined => {
      if (currentOrderedList.value) return orderedListFullReason(currentOrderedList.value.max, drafted);
      if (!currentMultiSelect.value) return undefined;
      return multiSelectFullReason(currentMultiSelect.value.max, drafted, controller.isMultiSelectSelected(selection.name, value, copy));
    };

    if (selection.type === 'element' || selection.type === 'elements') {
      validElems = offeredElements.value.map(ve => {
        const target = boardTarget(ve);
        return { ...target, disabled: target.disabled || limitReason(ve.id) };
      });
      onSelect = (elementId: number) => {
        const multiSelect = currentMultiSelect.value;
        if (selection.type === 'elements' && multiSelect) {
          void toggleMultiSelectValue(selection.name, elementId);
        } else {
          void setSelectionValue(selection.name, elementId);
        }
      };
      board.setDraggableSelectedElement(null);
    } else if (selection.type === 'choice') {
      // selection.choices holds only static choices; dynamic ones come from offeredChoices.
      const choices = offeredChoices.value;
      const choicesWithRefs = choices.filter((c: ChoiceWithRefs) => (c.refs ?? []).length > 0);
      if (choicesWithRefs.length > 0) {
        const refToChoice = new Map<number, Omit<BoardTarget, 'id'> & { value: unknown; copy: number; display: string }>();
        const copies = choiceCopies(choices);
        const copyOf = new Map(choices.map((c, i) => [c, copies[i]!]));
        let syntheticKey = -1;
        for (const choice of choicesWithRefs) {
          const ref = choiceBoardTarget(choice);
          if (!ref) continue;
          if (ref.id !== undefined && refToChoice.has(ref.id)) continue;
          const key = ref.id ?? syntheticKey--;
          const copy = copyOf.get(choice)!;
          refToChoice.set(key, { value: choice.value, copy, ref, disabled: choice.disabled || limitReason(choice.value, copy) || (currentOrderedList.value && orderedChoiceFullReason(choice, entries)), display: choice.display });
        }
        validElems = Array.from(refToChoice.entries()).map(([id, { ref, disabled, display }]) => ({ id, ref, disabled, display }));
        onSelect = (elementId: number) => {
          const entry = refToChoice.get(elementId);
          if (entry === undefined || entry.disabled) return;
          if (currentOrderedList.value) {
            void appendListValue(selection.name, entry.value);
          } else if (currentMultiSelect.value) {
            void toggleMultiSelectValue(selection.name, entry.value, entry.copy);
          } else {
            void setSelectionValue(selection.name, entry.value);
          }
        };
      }

      if (selection.filterBy && currentActionMeta.value) {
        const firstSel = currentActionMeta.value.selections[0];
        if (firstSel?.type === 'element' && ownValue(currentArgs.value, firstSel.name) !== undefined) {
          const selectedPieceId = currentArgs.value[firstSel.name] as number;
          const firstValid = controller.getValidElements(firstSel).find(ve => ve.id === selectedPieceId);
          board.setDraggableSelectedElement(firstValid ? elementClickRef(firstValid) : { id: selectedPieceId });
        }
      }
    }

    if (validElems.length > 0 && onSelect) {
      board.setValidElements(validElems, onSelect);
    } else {
      board.setValidElements([], () => {});
    }
  }, { immediate: true });

  const answeredMark = computed(() => {
    const args = currentArgs.value;
    const marks = (currentActionMeta.value?.selections ?? [])
      .filter(s => s.type === 'choice' && s.name in args)
      .map(s => answerMark(args[s.name], controller.getChoices(s)))
      .filter(ref => ref !== undefined);
    return marks.at(-1) ?? null;
  });
  const answeredCount = () => Object.keys(currentArgs.value).length;
  const remarks = (wasMark: ElementRef | null, wasAnswered: number) => answeredMark.value !== wasMark || answeredCount() < wasAnswered;

  let hidden: { start: number; shown: ElementRef | null; mark: ElementRef | null; answered: number } | null = null;
  function hideMark(start: number): void {
    hidden = currentAction.value ? { start, shown: board.selectedElement, mark: answeredMark.value, answered: answeredCount() } : null;
  }
  function showHiddenMark(start: number): void {
    if (hidden?.start === start) board.selectElement(remarks(hidden.mark, hidden.answered) ? answeredMark.value : hidden.shown);
    hidden = null;
  }

  // Keyed on the start, not the name: a reply and auto-start can reopen the same action in one flush (#384).
  watch([shownAction, controller.actionStartTick], ([action, start]) => {
    if (action) {
      const pickName = currentPick.value?.name ?? null;
      const pickIndex = currentActionMeta.value?.selections.findIndex(s => s.name === pickName) ?? 0;
      board.setCurrentAction(action, pickIndex >= 0 ? pickIndex : 0, pickName);
      board.setChoiceSelectCallback((selectionName: string, value: unknown) => {
        if (currentPick.value?.name === selectionName) {
          void setSelectionValue(selectionName, value);
          return;
        }
        devWarn(
          'board-interaction-choice-pick-mismatch',
          `triggerChoiceSelect('${selectionName}', ...) was ignored because the active action's current selection is ` +
            `'${currentPick.value?.name ?? 'none'}', not '${selectionName}'. ` +
            `Fill selections in order, or trigger the choice once '${selectionName}' is the active selection.`,
        );
      });
      showHiddenMark(start);
    } else {
      hideMark(start);
      board.clear();
      feedStartCandidates();
    }
  }, { immediate: true });

  // Not while history is on screen: the board is cleared for a hidden pick, and a cancel would reach the live game (#584).
  watch(() => board.currentAction, (boardAction) => {
    if (boardAction !== null || currentAction.value === null || isViewingHistory.value) return;
    const actionAtClear = currentAction.value;
    void nextTick(() => {
      if (currentAction.value === actionAtClear && board.currentAction == null && !isViewingHistory.value) {
        controller.cancel();
      }
    });
  });

  watch(() => [answeredMark.value, answeredCount()] as const, (_, [wasMark, wasAnswered]) => {
    if (!isViewingHistory.value && remarks(wasMark, wasAnswered)) board.selectElement(answeredMark.value);
  });

  watch(() => board.selectedElement, (selected) => {
    if (!selected) return;

    if (currentPick.value && (currentPick.value.type === 'element' || currentPick.value.type === 'elements')) {
      if (board.onElementSelect) return;
      if (Object.values(currentArgs.value).includes(selected.id)) return;
      const validElem = offeredElements.value.find(e => isChoosableElement(e, selected));
      if (validElem) void setSelectionValue(currentPick.value.name, validElem.id);
      return;
    }

    if (!isMyTurn.value || isExecuting.value) return;

    if (selected.id !== undefined && pressThing(selected.id)) return;
    const start = findStartCandidate(controller, selected);
    if (start) void startAction(start.action, { args: { [start.pick]: start.element.id } });
  });
}
