import { ref, readonly, computed, watch, nextTick, getCurrentScope, onScopeDispose } from 'vue';
import { devWarn } from '../../utils/dev.js';
import { sameThing, useSharedSelection, type ThingRun } from './sharedSelection.js';
import { copyOfChoice, getDisplayFromValue, labelOfPick, actionNeedsWizardMode, multiSelectFullReason, orderedChoiceFullReason, orderedListFullReason, resolveMultiSelectConfig as resolveEffectiveMultiSelect, sendsOnLastTick, resolveOrderedListConfig as resolveEffectiveOrderedList, editorRuleRefusal, snapshotMetadata } from './actionControllerHelpers.js';
import { createEnrichment } from './useGameViewEnrichment.js';
import { findMatchingChoice, oneChoiceListRefusal, oneElementListRefusal, valuesEqual } from '../../engine/action/choice-matching.js';
import { ownValue } from '../../utils/own-key.js';

export type {
  ElementRef,
  ChoiceWithRefs,
  EnrichedValidElement,
  EnrichedPickMetadata,
  PickStepResponse,
  PickChoicesResult,
  PickSnapshot,
  CollectedPick,
  EnrichedActionMetadata,
  ControllerActionResult,
  ResolvedAction,
  PickValidationResult,
  ActionStateSnapshot,
  UseActionControllerOptions,
  UseActionControllerReturn,
  BoardActionController,
  StartCandidates,
  StartOptions,
  SubjectChoice,
  SubjectSelectionBinding,
} from './useActionControllerTypes.js';

import type {
  ElementRef,
  ChoiceWithRefs,
  EnrichedValidElement,
  EnrichedPickMetadata,
  PickStepResponse,
  ActionQuoteResult,
  PickSnapshot,
  CollectedPick,
  EnrichedActionMetadata,
  ControllerActionResult,
  ResolvedAction,
  PickValidationResult,
  ActionStateSnapshot,
  UseActionControllerOptions,
  UseActionControllerReturn,
  StartCandidates,
  StartOptions,
  AfterAutoExecuteListener,
  BeforeAutoExecuteHook,
  MultiSelectDraft,
} from './useActionControllerTypes.js';
import type { MultiSelectBounds, OrderedListBounds, PickSubject, SubjectRef } from '../../types/protocol.js';

const QUOTE_UNANSWERED = 'The world would not say what this costs.';

function elementChoice(el: { id: number; display?: string; disabled?: string }): { value: number; display: string; disabled?: string } {
  return { value: el.id, display: el.display || `Element ${el.id}`, ...(el.disabled && { disabled: el.disabled }) };
}

function quoteHeld(
  stamp: string,
  answer: ActionQuoteResult | unknown,
): { stamp: string; lines: readonly string[] | null; error: string | null } {
  if (answer instanceof Error) return { stamp, lines: null, error: answer.message };
  const result = answer as ActionQuoteResult;
  if (result?.success !== true) {
    return { stamp, lines: null, error: result?.error ?? QUOTE_UNANSWERED };
  }
  return { stamp, lines: result.lines ?? null, error: null };
}

export function useActionController(options: UseActionControllerOptions): UseActionControllerReturn {
  const {
    sendAction,
    availableActions,
    actionMetadata,
    isMyTurn,
    heldFollowUp,
    completed,
    disabledActions,
    gameView,
    playerSeat,
    autoFill: autoFillOption = true,
    autoExecute: autoExecuteOption = true,
    isViewingHistory,
  } = options;

  const isViewingHistoryValue = (): boolean => isViewingHistory?.value ?? false;

  const isDevBuild = import.meta.env.DEV;

  function resolveAction(action: string, seat: number, result: ControllerActionResult): void {
    // A fresh object every time, so a watcher fires even on two identical results.
    lastActionResult.value = { action, seat, result };

    if (!isDevBuild || typeof window === 'undefined') return;
    window.dispatchEvent(
      new CustomEvent<BoardsmithActionResolvedDetail>('boardsmith:action-resolved', {
        detail: {
          action,
          success: result.success,
          seat,
          ...(result.success ? {} : { error: result.error }),
        },
      }),
    );
  }

  const beforeAutoExecuteHooks = ref<BeforeAutoExecuteHook[]>([]);
  const afterAutoExecuteListeners = ref<AfterAutoExecuteListener[]>([]);
  let autoExecuteRuns = 0;

  const getAutoFill = (): boolean => {
    return typeof autoFillOption === 'boolean' ? autoFillOption : autoFillOption.value;
  };
  const autoExecutesFor = (meta: { quote?: boolean } | null | undefined): boolean =>
    meta?.quote !== true && (typeof autoExecuteOption === 'boolean' ? autoExecuteOption : autoExecuteOption.value);
  const getAutoExecute = (): boolean => {
    // An action that quotes waits for confirm(), so the player sees the price before buying (#248).
    return autoExecutesFor(currentActionMeta.value);
  };

  const isCommitted = (): boolean => !!completed?.value;

  // A disabled action stays in availableActions so the panel can explain it, so start() and execute() must refuse it here.
  const disabledReasonFor = (actionName: string): string | undefined =>
    disabledActions?.value?.[actionName];

  const currentAction = ref<string | null>(null);
  // Names one start of an action: stale awaits compare it so they never clear a newer one, and an action can restart in one flush (#384).
  const actionStartTick = ref(0);

  function actionMovedOn(seq: number): boolean {
    return actionStartTick.value !== seq || currentAction.value === null;
  }

  const stepSeq = ref<number | null>(null);
  const stepOutstanding = (): boolean => stepSeq.value !== null && !actionMovedOn(stepSeq.value);
  const STEP_OUTSTANDING = 'Still waiting for the server to answer your last pick.';
  const ANSWER_HELD = 'The server already holds this answer, so it cannot be cleared now. Cancel the action to start it again.';
  const NOT_A_PICK = 'This value was set by the game, not picked by you, so it cannot be cleared.';
  // Not set as lastError: the player moved on themselves, so there is nothing to report.
  const MOVED_ON: PickValidationResult = { valid: false, error: 'The action changed before the server answered this pick.' };

  function resolveStep(actionName: string, player: number, result: PickStepResponse): void {
    resolveAction(actionName, player, { success: true, data: result.data, message: result.message, followUp: result.followUp });
  }

  function lateStepReply(actionName: string, player: number, result: PickStepResponse): null {
    if (result.success && result.actionComplete) resolveStep(actionName, player, result);
    return null;
  }

  async function sendStep(
    stepFn: NonNullable<typeof options.pickStep>,
    selectionName: string,
    value: unknown,
  ): Promise<PickStepResponse | null> {
    const seq = actionStartTick.value;
    const actionName = currentAction.value as string;
    const player = playerSeat?.value ?? 0;
    stepSeq.value = seq;
    try {
      const result = await stepFn(player, selectionName, value, actionName, buildServerArgs());
      if (actionMovedOn(seq)) return lateStepReply(actionName, player, result);
      return result;
    } catch (err) {
      if (actionMovedOn(seq)) return null;
      throw err;
    } finally {
      if (stepSeq.value === seq) stepSeq.value = null;
    }
  }

  // The step path never toggles isExecuting, so this pulse lets the bridge auto-end the turn after a step-wise move like a multi-jump.
  const actionCompletedTick = ref(0);

  const lastActionResult = ref<ResolvedAction | null>(null);
  const exposedLastActionResult = computed(() => lastActionResult.value);

  const currentArgs = ref<Record<string, unknown>>({});
  const exposedCurrentArgs = readonly(currentArgs);
  const executingSeats = ref(new Map<number, string>());
  const executingAction = computed(() => executingSeats.value.get(playerSeat?.value ?? 0) ?? null);
  const isExecuting = computed(() => executingAction.value !== null);
  const lastError = ref<string | null>(null);

  // Refs fire only on change, so a repeated identical failure would not toast; the shell watches this tick instead.
  const errorTick = ref(0);
  function setError(msg: string): void {
    lastError.value = msg;
    errorTick.value++;
  }

  const pendingFollowUp = ref(false);

  const isLoadingChoices = ref(false);

  // Once a step is accepted every later pick must continue it: sending the whole action would repeat its picks (#325).
  const pendingOnServer = ref(false);

  const actionSnapshot = ref<ActionStateSnapshot | null>(null);


  const snapshotVersion = ref(0);

  // Separate from currentArgs, which stays undefined until confirm sends the complete array; a game composable relies on that.
  const multiSelectDraft = ref<MultiSelectDraft | null>(null);

  // Stored with its action and pick so typed text cannot leak into another pick (#229), and it survives the panel unmounting (#235).
  const pickDraft = ref<{ identity: string; value: string | number | null } | null>(null);

  // Stored with the draft it prices and hidden when the stamp no longer matches, so a stale price is never shown.
  const quoteAnswer = ref<{
    stamp: string;
    lines: readonly string[] | null;
    error: string | null;
  } | null>(null);
  let quoteInFlight: string | null = null;

  const actionMenuPath = ref<readonly string[]>([]);
  const actionMenuAway = ref(false);

  const sharedSelection = useSharedSelection({
    offered: computed(() => availableActions.value.flatMap((name) => actionMetadata.value?.[name] ?? [])),
    disabledActions,
  });
  const thingRun = ref<(ThingRun & { tick: number }) | null>(null);
  const thingRunFor = (pick: string, kind: 'within' | 'carry') => {
    const run = thingRun.value;
    return run && run.tick === actionStartTick.value && run.start.kind === kind && run.start.pick === pick ? run : null;
  };
  function narrowed<T extends { subject?: PickSubject }>(pick: string, rows: T[]): T[] {
    const run = thingRunFor(pick, 'within');
    return run ? rows.filter((row) => sameThing(row.subject, run.thing) || sameThing(row.subject?.within, run.thing)) : rows;
  }

  const { enrichElementsList, enrichValidElements } = createEnrichment(gameView);

  function clearArgs(): void {
    const args = currentArgs.value;
    for (const key of Object.keys(args)) {
      delete args[key];
    }
    multiSelectDraft.value = null;
    pickDraft.value = null;
  }

  function clearAdvancedState(): void {
    actionSnapshot.value = null;
    pendingOnServer.value = false;
    isLoadingChoices.value = false;
  }

  let lastFollowUpKey: string | undefined;
  function followUpKey(followUp: { action: string; args?: Record<string, unknown> }): string {
    return JSON.stringify([followUp.action, followUp.args ?? {}]);
  }

  const heldFollowUpOffer = computed(() => heldFollowUp?.value);

  function autoStartHeldFollowUp(): void {
    const offer = heldFollowUpOffer.value;
    if (!offer) {
      lastFollowUpKey = undefined;
      return;
    }
    if (followUpKey(offer) === lastFollowUpKey) return;
    if (currentAction.value || pendingFollowUp.value || isExecuting.value || isViewingHistoryValue()) return;
    queueFollowUp(offer);
  }

  let followUpFromHistory: NonNullable<ControllerActionResult['followUp']> | undefined;

  if (heldFollowUp) watch(heldFollowUpOffer, autoStartHeldFollowUp, { immediate: true });
  if (isViewingHistory) {
    watch(isViewingHistory, (browsing) => {
      if (browsing) return;
      settlePickOnReturn();
      if (heldFollowUp) {
        autoStartHeldFollowUp();
        return;
      }
      const kept = followUpFromHistory;
      followUpFromHistory = undefined;
      if (kept && !currentAction.value && !pendingFollowUp.value && !isExecuting.value) queueFollowUp(kept);
    });
  }

  function settlePickOnReturn(): void {
    const sel = currentPick.value;
    const snapshot = actionSnapshot.value;
    if (!sel || !snapshot?.pickSnapshots.has(sel.name) || snapshot.choiceFetches.has(sel.name)) return;
    if (stepOutstanding() || isExecuting.value || consumePrefill(sel) || !tryAutoFillSelection(sel)) return;
    if (pendingOnServer.value) void fillOnServer(sel, currentArgs.value[sel.name]);
  }

  async function resumeFollowUp(): Promise<void> {
    const offer = heldFollowUpOffer.value;
    if (!offer || currentAction.value || isExecuting.value || isViewingHistoryValue()) return;
    lastFollowUpKey = followUpKey(offer);
    await startFollowUp(offer.action, offer.args ?? {}, offer.metadata, offer.display);
  }

  function queueFollowUp(result: NonNullable<ControllerActionResult['followUp']>): void {
    if (isViewingHistoryValue()) {
      if (!heldFollowUp) followUpFromHistory = result;
      return;
    }
    lastFollowUpKey = followUpKey(result);
    pendingFollowUp.value = true;
    const { action: followUpAction, args: followUpArgs, metadata: followUpMetadata, display: followUpDisplay } = result;

    void (async () => {
      try {
        await nextTick();
        await startFollowUp(followUpAction, followUpArgs ?? {}, followUpMetadata, followUpDisplay);
      } finally {
        pendingFollowUp.value = false;
      }
    })();
  }

  function getActionMetadata(actionName: string): EnrichedActionMetadata | undefined {
    return actionMetadata.value?.[actionName];
  }

  function labelForPick(
    selection: EnrichedPickMetadata,
    value: unknown,
    choices: Array<{ value: unknown; display: string }> = getChoices(selection),
  ): string {
    return Array.isArray(value) && selectionTakesList(selection)
      ? value.map((entry) => labelOfPick(entry, choices)).join(', ')
      : labelOfPick(value, choices);
  }

  function prefillRefusal(selection: EnrichedPickMetadata, prefillValue: unknown, resolved: ResolvedPick): string | undefined {
    const label = selection.prompt || selection.name;
    const takesList = selectionTakesList(selection);
    if (takesList && !Array.isArray(prefillValue)) return `Cannot prefill "${label}": it takes a list, so pass an array.`;
    const entries = takesList ? (resolved.value as unknown[]) : undefined;
    return prefillChoiceRefusal(label, prefillValue, resolved, entries, getChoices(selection))
      ?? prefillRuleRefusal(selection, label, resolved, entries);
  }

  function matchedNothing(resolved: ResolvedPick, entries: unknown[] | undefined): boolean {
    return 'unmatched' in resolved || (!entries && !resolved.choice && !resolved.refusal);
  }

  function prefillChoiceRefusal(
    label: string,
    prefillValue: unknown,
    resolved: ResolvedPick,
    entries: unknown[] | undefined,
    choices: Array<{ value: unknown; display: string; disabled?: string }>,
  ): string | undefined {
    const shown = entries ? entries.map(v => labelOfPick(v, choices)).join(', ') : labelOfPick(prefillValue, choices);
    if (choices.length === 0) return `Cannot prefill "${label}" with "${shown}": it has no available choices.`;
    const disabledReason = (entries ?? [prefillValue]).map(v => findMatchingChoice(v, choices)?.disabled).find(Boolean);
    if (disabledReason) return `Cannot prefill "${label}" with "${shown}": ${disabledReason}.`;
    return matchedNothing(resolved, entries) ? describeUnmatchedPrefill(label, shown, entries && resolved.unmatched, choices) : undefined;
  }

  function prefillRuleRefusal(
    selection: EnrichedPickMetadata,
    label: string,
    resolved: ResolvedPick,
    entries: unknown[] | undefined,
  ): string | undefined {
    if (resolved.refusal) return `Cannot prefill "${label}": ${resolved.refusal}`;
    const list = entries && listBoundsRefusal(selection, entries);
    return list ? `Cannot prefill "${label}": ${list}` : undefined;
  }

  function describeUnmatchedPrefill(
    label: string,
    shown: string,
    unmatchedEntry: unknown,
    choices: Array<{ value: unknown; display: string; disabled?: string }>,
  ): string {
    const MAX_LISTED = 5;
    const displays = choices.map(c => c.display);
    const listed = displays.slice(0, MAX_LISTED).join(', ');
    const remainder = displays.length - MAX_LISTED;
    const suffix = remainder > 0 ? `, and ${remainder} more` : '';
    const entry = unmatchedEntry === undefined ? '.' : `: ${JSON.stringify(unmatchedEntry)} is not one of its choices.`;
    return `Cannot prefill "${label}" with "${shown}"${entry} Pick one of: ${listed}${suffix}.`;
  }

  function listBoundsRefusal(
    selection: EnrichedPickMetadata,
    entries: readonly unknown[],
    offered: Array<Pick<ChoiceWithRefs, 'value' | 'disabled' | 'maxOccurrences'>> = getChoices(selection),
  ): string | null {
    const ordered = resolveOrderedListConfig(selection);
    const bounds = ordered ?? resolveMultiSelectConfig(selection);
    if (!bounds) return null;
    const min = bounds.min ?? 1;
    if (entries.length < min) return `"${selection.name}" takes at least ${min}, got ${entries.length}.`;
    if (bounds.max !== undefined && entries.length > bounds.max) return `"${selection.name}" takes at most ${bounds.max}, got ${entries.length}.`;
    if (ordered) return orderedListOccurrenceRefusal(selection.name, entries, offered);
    const repeated = repeatedEntry(entries, offered);
    return repeated === undefined ? null : `"${selection.name}" names ${JSON.stringify(repeated.entry)} more than once; each may be chosen once.`;
  }

  function orderedListOccurrenceRefusal(
    name: string,
    entries: readonly unknown[],
    offered: ReadonlyArray<Pick<ChoiceWithRefs, 'value' | 'maxOccurrences'>>,
  ): string | null {
    for (const { value, maxOccurrences } of offered) {
      if (maxOccurrences === undefined) continue;
      const count = entries.filter(entry => valuesEqual(entry, value)).length;
      if (count > maxOccurrences) return `"${name}" allows at most ${maxOccurrences} occurrence(s) of this choice.`;
    }
    return null;
  }

  function repeatedEntry(entries: readonly unknown[], offered: Array<{ value: unknown; disabled?: string }>): { entry: unknown } | undefined {
    const counts = new Map<unknown, { given: number; offered: number }>();
    const keyOf = (value: unknown) => findMatchingChoice(value, offered) ?? value;
    for (const choice of offered) {
      if (choice.disabled) continue;
      const key = keyOf(choice.value);
      const count = counts.get(key) ?? { given: 0, offered: 0 };
      count.offered++;
      counts.set(key, count);
    }
    for (const entry of entries) {
      const key = keyOf(entry);
      const count = counts.get(key) ?? { given: 0, offered: 1 };
      count.given++;
      counts.set(key, count);
      if (count.given > Math.max(1, count.offered)) return { entry };
    }
    return undefined;
  }

  function describeUndescribablePick(selection: EnrichedPickMetadata): string {
    const label = selection.prompt || selection.name;
    return (
      `Could not find out what "${label}" may be, so nothing has been sent. ` +
      'Try the action again.'
    );
  }

  function getChoices(selection: EnrichedPickMetadata): ChoiceWithRefs[] {
    return choicesIn(actionSnapshot.value, currentArgs.value, selection);
  }

  function choicesIn(
    run: ActionStateSnapshot | null,
    args: Record<string, unknown>,
    selection: EnrichedPickMetadata,
  ): ChoiceWithRefs[] {
    let choices: ChoiceWithRefs[] = [];

    if (run) {
      const snapshot = run.pickSnapshots.get(selection.name);

      if (snapshot) {
        if (snapshot.choices) {
          choices = snapshot.choices;
        } else if (snapshot.validElements) {
          choices = snapshot.validElements.map(elementChoice);
        }
      }
    }

    if (choices.length === 0) {
      if (selection.choices) {
        choices = selection.choices;
      } else if (selection.validElements) {
        choices = selection.validElements.map(elementChoice);
      }
    }

    if (selection.filterBy && choices.length > 0) {
      const filterValue = ownValue(args, selection.filterBy.selectionName);
      if (filterValue !== undefined) {
        choices = choices.filter(choice => {
          const choiceValue = choice.value as Record<string, unknown>;
          return valuesEqual(ownValue(choiceValue, selection.filterBy!.key), filterValue);
        });
      }
    }

    return choices;
  }

  function getValidElements(selection: EnrichedPickMetadata): EnrichedValidElement[] {
    if (!actionSnapshot.value) return [];
    if (selection.type !== 'element' && selection.type !== 'elements') return [];

    const snapshot = actionSnapshot.value.pickSnapshots.get(selection.name);
    return snapshot?.validElements || [];
  }

  function selectionNeedsInput(selection: EnrichedPickMetadata): boolean {
    const value = currentArgs.value[selection.name];
    return value === undefined;
  }

  function hasValue(obj: unknown): obj is { value: unknown } {
    return typeof obj === 'object' && obj !== null && 'value' in obj;
  }

  interface ResolvedPick {
    value: unknown;
    choice?: ChoiceWithRefs;
    refusal?: string;
    unmatched?: unknown;
  }

  function resolvePick(
    selection: EnrichedPickMetadata,
    value: unknown,
    run: ActionStateSnapshot | null = actionSnapshot.value,
    args: Record<string, unknown> = currentArgs.value,
  ): ResolvedPick {
    const elementRefusal = selection.type === 'element' ? oneElementListRefusal(selection.name, value) : undefined;
    if (elementRefusal) return { value, refusal: elementRefusal };
    const choices = choicesIn(run, args, selection);
    if (choices.length === 0) return { value };
    const resolveOne = (v: unknown): ResolvedPick => {
      const choice = findMatchingChoice(v, choices);
      if (!choice) return { value: v, refusal: `Invalid selection for "${selection.name}"`, unmatched: v };
      return { value: choice.value, choice, refusal: choice.disabled && `Selection disabled: ${choice.disabled}` };
    };
    const takesItems = selectionTakesList(selection);
    if (Array.isArray(value) && takesItems) {
      const items = value.map(resolveOne);
      const refused = items.find(i => i.refusal);
      return {
        value: items.map(i => i.value),
        refusal: refused?.refusal,
        ...(refused && 'unmatched' in refused && { unmatched: refused.unmatched }),
      };
    }
    const listRefusal = selection.type === 'choice' && !takesItems
      ? oneChoiceListRefusal(selection.name, value, choices)
      : undefined;
    if (listRefusal) return { value, refusal: listRefusal };
    const resolved = resolveOne(value);
    if (!resolved.choice && hasValue(value) && findMatchingChoice(value.value, choices)) {
      return {
        value,
        refusal: `Invalid selection for "${selection.name}". Did you mean to pass choice.value (${JSON.stringify(value.value)}) instead of the choice object?`,
      };
    }
    return resolved;
  }

  function buildServerArgs(): Record<string, unknown> {
    const args: Record<string, unknown> = {};

    if (actionSnapshot.value) {
      const picks = actionSnapshot.value.metadata.selections.map((s) => s.name);
      for (const [name, collected] of actionSnapshot.value.collectedPicks) {
        if (collected.skipped || !picks.includes(name)) continue;
        args[name] = collected.value;
      }
    }

    return args;
  }

  function isTutorialSuppressingAutoFill(selectionName: string): boolean {
    const step = options.tutorialStep?.value;
    if (!step?.suppressAutoFill) return false;
    const scopedTo = step.suppressAutoFillFor;
    return !scopedTo || scopedTo === selectionName;
  }

  function consumePrefill(selection: EnrichedPickMetadata): boolean {
    const prefillValue = actionSnapshot.value?.prefills.get(selection.name);
    if (prefillValue === undefined) return false;

    const resolved = resolvePick(selection, prefillValue);
    const refusal = prefillRefusal(selection, prefillValue, resolved);
    if (refusal) {
      setError(refusal);
      return true;
    }
    actionSnapshot.value?.prefills.delete(selection.name);

    const { value } = resolved;
    currentArgs.value[selection.name] = value;
    actionSnapshot.value?.collectedPicks.set(selection.name, {
      value,
      display: labelForPick(selection, value),
      skipped: false,
    });
    return true;
  }

  function consumeCarriedThing(selection: EnrichedPickMetadata): boolean {
    const run = thingRunFor(selection.name, 'carry');
    if (!run) return false;
    thingRun.value = null;
    if (selection.type === 'text') {
      void fill(selection.name, run.thing.key);
      return true;
    }
    const rows: { value: unknown; subject?: PickSubject; disabled?: string }[] = selection.type === 'element'
      ? (actionSnapshot.value?.pickSnapshots.get(selection.name)?.validElements ?? []).map((element) => ({ ...element, value: element.id }))
      : getChoices(selection);
    const row = rows.find((candidate) => sameThing(candidate.subject, run.thing) && !candidate.disabled);
    if (!row) return false;
    void fill(selection.name, row.value);
    return true;
  }

  function tryAutoFillSelection(selection: EnrichedPickMetadata): boolean {
    if (autoFillHeldBack(selection)) return false;

    const answer = loneAnswer(selection, getChoices(selection), actionSnapshot.value);
    if (!answer) return false;
    currentArgs.value[selection.name] = answer.value;

    if (actionSnapshot.value) {
      actionSnapshot.value.collectedPicks.set(selection.name, { skipped: false, ...answer });
    }

    return true;
  }

  function loneAnswer(
    selection: EnrichedPickMetadata,
    choices: Array<{ value: unknown; display: string; disabled?: string }>,
    run: ActionStateSnapshot | null,
  ): { value: unknown; display: string; skipped?: true } | undefined {
    if (takesOnlyEmptyList(selection, run?.pickSnapshots.get(selection.name))) return { value: [], display: '' };
    if (skipIsOnlyAnswer(selection, run)) return { value: null, display: '', skipped: true };

    const enabledChoices = choices.filter(c => !c.disabled);
    if (enabledChoices.length !== 1) return undefined;
    const choice = enabledChoices[0];
    if (listBoundsRefusal(selection, [choice.value])) return undefined;
    return { value: asPickValue(selection, choice.value), display: choice.display };
  }

  function autoFillHeldBack(selection: EnrichedPickMetadata): boolean {
    if (!getAutoFill() || isExecuting.value || isViewingHistoryValue()) return true;
    if (actionSnapshot.value?.prefills.has(selection.name)) return true;
    // A follow-up is opened by the server, not the player's press, so a manual one fills nothing that would send it.
    if (pendingOnServer.value && currentActionMeta.value?.manual) return true;

    return pickHeldBack(selection, actionSnapshot.value);
  }

  function pickHeldBack(selection: EnrichedPickMetadata, run: ActionStateSnapshot | null): boolean {
    const onlyAnswer = takesOnlyEmptyList(selection, run?.pickSnapshots.get(selection.name)) || skipIsOnlyAnswer(selection, run);
    if (!onlyAnswer && (pickOptional(selection, run) || selection.autoFill === false)) return true;

    return isTutorialSuppressingAutoFill(selection.name);
  }

  // A snapshot fetched for answers since changed says nothing about this pick until its refetch lands.
  function currentSnapshot(selection: EnrichedPickMetadata, run: ActionStateSnapshot | null): PickSnapshot | undefined {
    const fetched = run?.pickSnapshots.get(selection.name);
    return fetched && sameAnswers(fetched.askedAgainst, answersBefore(selection.name)) ? fetched : undefined;
  }

  function pickOptional(selection: EnrichedPickMetadata, run: ActionStateSnapshot | null): boolean | string | undefined {
    return currentSnapshot(selection, run)?.optional ?? selection.optional;
  }

  // Only once fetched: the metadata's choices were not asked against the earlier picks.
  function skipIsOnlyAnswer(selection: EnrichedPickMetadata, run: ActionStateSnapshot | null): boolean {
    const fetched = currentSnapshot(selection, run);
    return picksFromChoices(selection) && fetched !== undefined && Boolean(pickOptional(selection, run))
      && (fetched.choices ?? fetched.validElements ?? []).length === 0;
  }

  // Bounds that follow earlier answers say max 0 only once fetched against them.
  function takesOnlyEmptyList(selection: EnrichedPickMetadata, pickSnapshot: PickSnapshot | undefined): boolean {
    if (!pickSnapshot && selection.boundsFollowAnswers) return false;
    return (resolveEffectiveOrderedList(selection, pickSnapshot) ?? resolveEffectiveMultiSelect(selection, pickSnapshot))?.max === 0;
  }

  function picksFromChoices(selection: EnrichedPickMetadata): boolean {
    return selection.type === 'choice' || selection.type === 'element' || selection.type === 'elements';
  }

  async function fetchAndAutoFill(selection: EnrichedPickMetadata): Promise<void> {
    if (!picksFromChoices(selection)) return;

    const seq = actionStartTick.value;
    const kept = await fetchChoicesForPick(selection.name);
    if (!kept || actionMovedOn(seq)) return;

    if (tryAutoFillSelection(selection)) {
      const nextSel = getNextSelection(selection.name);
      if (nextSel) {
        await fetchAndAutoFill(nextSel);
      }
    }
  }

  function fetchChoicesForPick(selectionName: string): Promise<boolean> {
    const fetches = actionSnapshot.value?.choiceFetches;
    const askedAgainst = answersBefore(selectionName);
    const inFlight = fetches?.get(selectionName);
    if (inFlight && sameAnswers(inFlight.askedAgainst, askedAgainst)) return inFlight.request;

    const request = requestChoicesForPick(selectionName, askedAgainst);
    if (!fetches) return request;

    const forget = () => {
      if (fetches.get(selectionName)?.request === request) fetches.delete(selectionName);
      if (!fetchInUse()) isLoadingChoices.value = false;
    };
    fetches.set(selectionName, { request, askedAgainst });
    void request.then(forget, forget);
    return request;
  }

  function answersBefore(selectionName: string): (CollectedPick | undefined)[] {
    const snapshot = actionSnapshot.value;
    const names = snapshot?.metadata.selections.map(s => s.name) ?? [];
    const index = names.indexOf(selectionName);
    if (!snapshot || index === -1) return [];
    return names.slice(0, index).map(name => snapshot.collectedPicks.get(name));
  }

  function sameAnswers(a: (CollectedPick | undefined)[], b: (CollectedPick | undefined)[]): boolean {
    return a.length === b.length && a.every((pick, i) => pick === b[i]);
  }

  function fetchInUse(): boolean {
    for (const [name, out] of actionSnapshot.value?.choiceFetches ?? []) {
      if (sameAnswers(out.askedAgainst, answersBefore(name))) return true;
    }
    return false;
  }

  function forgetPickSnapshot(selectionName: string): void {
    if (actionSnapshot.value?.pickSnapshots.delete(selectionName)) snapshotVersion.value++;
  }

  async function requestChoicesForPick(selectionName: string, askedAgainst: (CollectedPick | undefined)[]): Promise<boolean> {
    const fetchFn = options.fetchPickChoices;
    if (!fetchFn) {
      return true;
    }
    if (!currentAction.value) {
      return true;
    }

    let meta: EnrichedActionMetadata | undefined;
    if (actionSnapshot.value?.actionName === currentAction.value) {
      meta = actionSnapshot.value.metadata;
    } else {
      meta = getActionMetadata(currentAction.value);
    }

    const selection = meta?.selections.find(s => s.name === selectionName);
    if (!selection) {
      console.warn(`[ActionController] fetchChoicesForPick: pick "${selectionName}" not found in metadata`);
      return true;
    }

    const player = playerSeat?.value ?? 0;

    // Drop the reply, success or failure, once the action moved on or an earlier answer changed (#663, #1358).
    const seq = actionStartTick.value;
    const superseded = () => actionMovedOn(seq) || !sameAnswers(askedAgainst, answersBefore(selectionName));

    isLoadingChoices.value = true;
    const fetchStartTime = Date.now();
    try {

      const result = await fetchFn(
        currentAction.value,
        selectionName,
        player,
        buildServerArgs()
      );

      if (superseded()) return false;

      const fetchDuration = Date.now() - fetchStartTime;

      if (result.success && actionSnapshot.value) {
        actionSnapshot.value.pickSnapshots.set(selectionName, {
          choices: result.choices as PickSnapshot['choices'],
          validElements: result.validElements,
          multiSelect: result.multiSelect,
          orderedList: result.orderedList,
          prompt: result.prompt,
          optional: result.optional,
          askedAgainst,
        });
        snapshotVersion.value++;
      } else if (!result.success) {
        console.error(`[BoardSmith] Failed to fetch pick choices for '${selectionName}' after ${fetchDuration}ms:`, result.error);
        forgetPickSnapshot(selectionName);
        // Told to the player, not only the console (#227): a refused fetch would leave the metadata's fallback drawn as choices.
        setError(result.error ?? describeUndescribablePick(selection));
      }
    } catch (err) {
      if (superseded()) return false;
      const fetchDuration = Date.now() - fetchStartTime;
      console.error(
        `[BoardSmith] Error fetching pick choices for '${selectionName}' after ${fetchDuration}ms:`,
        err
      );
      forgetPickSnapshot(selectionName);
      setError(describeUndescribablePick(selection));
    }
    return true;
  }


  const currentActionMeta = computed((): EnrichedActionMetadata | undefined => {
    if (!currentAction.value) return undefined;
    return snapshotMetadata(currentAction.value, actionSnapshot.value) ?? getActionMetadata(currentAction.value);
  });

  const currentPick = computed((): EnrichedPickMetadata | null => {
    if (!currentActionMeta.value) return null;

    const next = currentActionMeta.value.selections.find(selectionNeedsInput);
    if (!next) return null;
    void snapshotVersion.value; // reactive dependency: the snapshot Maps are not reactive
    const prompt = actionSnapshot.value?.pickSnapshots.get(next.name)?.prompt;
    const optional = pickOptional(next, actionSnapshot.value);
    return enrichValidElements({ ...next, ...(prompt !== undefined && { prompt }), optional });
  });

  const isReady = computed((): boolean => {
    if (!currentActionMeta.value) return false;
    return currentPick.value === null;
  });

  function draftIdentityFor(selectionName: string): string {
    return `${currentAction.value ?? ''}/${selectionName}`;
  }

  function editorKindOf(pick: EnrichedPickMetadata | null): 'text' | 'number' | null {
    if (pick?.type === 'text') return 'text';
    if (pick?.type === 'number') return 'number';
    return null;
  }

  const currentPickDraft = computed((): string | number | null => {
    const pick = currentPick.value;
    if (!pick || editorKindOf(pick) === null) return null;
    const draft = pickDraft.value;
    if (draft && draft.identity === draftIdentityFor(pick.name)) return draft.value;
    return pick.type === 'number' ? pick.initial ?? null : null;
  });

  function draftRefusal(
    pick: EnrichedPickMetadata,
    value: string | number,
  ): { key: string; message: string } | null {
    const kind = editorKindOf(pick);
    if (kind === null) {
      return {
        key: `pickdraft-no-editor:${pick.name}`,
        message:
          `setPickDraft(${JSON.stringify(value)}) was ignored: '${pick.name}' is a ${pick.type} ` +
          `pick, which the player answers by choosing rather than by typing. Only a text or number ` +
          `pick has an editor to draft into.`,
      };
    }
    const wanted = kind === 'text' ? 'string' : 'number';
    if (typeof value !== wanted || Number.isNaN(value)) {
      return {
        key: `pickdraft-wrong-kind:${pick.name}`,
        message:
          `setPickDraft(${JSON.stringify(value)}) was ignored: '${pick.name}' is a ${kind} pick, ` +
          `so its draft must be a ${wanted} (or null to clear it).`,
      };
    }
    return null;
  }

  function setPickDraft(value: string | number | null): void {
    // An emptied field is recorded, not forgotten, so a pre-filled pick does not put its starting value back (#258).
    if (value === null) {
      const asked = currentPick.value;
      pickDraft.value =
        asked !== null && editorKindOf(asked) !== null
          ? { identity: draftIdentityFor(asked.name), value: null }
          : null;
      return;
    }
    const pick = currentPick.value;
    if (pick === null) {
      devWarn(
        'pickdraft-no-pick',
        `setPickDraft(${JSON.stringify(value)}) was ignored: no action is currently asking for a ` +
          `value. Start the action (and reach its text or number pick) before drafting into it.`
      );
      return;
    }
    const refusal = draftRefusal(pick, value);
    if (refusal !== null) {
      devWarn(refusal.key, refusal.message);
      return;
    }
    pickDraft.value = { identity: draftIdentityFor(pick.name), value };
  }

  const quotesItsDraft = computed((): boolean => currentActionMeta.value?.quote === true);

  const draftArgs = computed((): Record<string, unknown> => {
    const args = buildServerArgs();
    const pick = currentPick.value;
    const draft = currentPickDraft.value;
    if (pick !== null && draft !== null && draft !== '') args[pick.name] = draft;
    return args;
  });

  const quoteStamp = computed((): string | null => {
    if (!quotesItsDraft.value || currentAction.value === null) return null;
    const args = draftArgs.value;
    const ordered = Object.keys(args).sort().map((key) => [key, args[key]]);
    return JSON.stringify([currentAction.value, ordered]);
  });

  const liveQuote = computed(() => {
    const answer = quoteAnswer.value;
    if (answer === null || quoteStamp.value === null) return null;
    return answer.stamp === quoteStamp.value ? answer : null;
  });

  const actionQuote = computed((): readonly string[] | null => liveQuote.value?.lines ?? null);
  const quoteError = computed((): string | null => liveQuote.value?.error ?? null);
  const quotePending = computed((): boolean => quoteStamp.value !== null && liveQuote.value === null);

  const awaitingConfirmation = computed((): boolean =>
    quotesItsDraft.value
    && isReady.value
    && !isExecuting.value
    && !pendingOnServer.value
    && !isCommitted()
    && !isViewingHistoryValue(),
  );

  const confirmDisabledReason = computed((): string | null => {
    if (!quotesItsDraft.value) return null;
    const unanswered = currentPick.value;
    if (unanswered !== null) {
      return `Answer "${unanswered.prompt || unanswered.name}" first.`;
    }
    const answer = liveQuote.value;
    if (answer === null) {
      return 'Waiting for the price of this draft.';
    }
    if (answer.error !== null) return answer.error;
    return null;
  });

  function quoteWorthAsking(): string | null {
    if (options.fetchActionQuote === undefined || quoteInFlight !== null) return null;
    const stamp = quoteStamp.value;
    if (stamp === null || stamp === quoteAnswer.value?.stamp) return null;
    return stamp;
  }

  async function pursueQuote(): Promise<void> {
    const fetchFn = options.fetchActionQuote;
    const stamp = quoteWorthAsking();
    if (fetchFn === undefined || stamp === null) return;

    quoteInFlight = stamp;
    try {
      quoteAnswer.value = quoteHeld(
        stamp,
        await fetchFn(currentAction.value as string, draftArgs.value, playerSeat?.value ?? 0),
      );
    } catch (err) {
      quoteAnswer.value = quoteHeld(stamp, err);
    } finally {
      quoteInFlight = null;
    }
    if (quoteStamp.value !== stamp) void pursueQuote();
  }

  watch(quoteStamp, (stamp) => {
    if (stamp === null) {
      quoteAnswer.value = null;
      return;
    }
    void pursueQuote();
  }, { immediate: true });

  const currentChoices = computed((): ChoiceWithRefs[] => {
    const _version = snapshotVersion.value; // reactive dependency: the snapshot Maps are not reactive
    const pick = currentPick.value;
    if (!pick) return [];
    return narrowed(pick.name, getChoices(pick));
  });

  watch(currentChoices, (choices, previous) => {
    const draft = multiSelectDraft.value;
    const pick = currentPick.value;
    if (!draft || !pick || draft.selectionName !== pick.name) return;
    const ordered = resolveOrderedListConfig(pick) !== undefined;
    if (!ordered && !resolveMultiSelectConfig(pick)) return;
    const { next, gone, entries, changed } = judgeDraft(draft, choices, ordered);
    if (!changed) return;
    multiSelectDraft.value = next;
    if (gone.length) setError(takenOutMessage(gone.map((i) => draft.values[i]), gone.map((i) => entries[i]), previous ?? choices));
  }, { flush: 'sync' });

  function judgeDraft(draft: MultiSelectDraft, choices: ChoiceWithRefs[], ordered: boolean) {
    const offered = draft.values.map((value) => findMatchingChoice(value, choices)?.value ?? value);
    const entries = offered.map((value, i) => copyOfChoice(choices, value, ordered ? 0 : draft.copies[i]));
    const gone = entries.flatMap((entry, i) => entry && !entry.disabled ? [] : [i]);
    const values = offered.filter((_, i) => !gone.includes(i));
    const next = ordered
      ? listDraft(draft.selectionName, values)
      : { selectionName: draft.selectionName, values, copies: draft.copies.filter((_, i) => !gone.includes(i)) };
    return { next, gone, entries, changed: gone.length > 0 || offered.some((value, i) => value !== draft.values[i]) };
  }

  function takenOutMessage(values: unknown[], entries: (ChoiceWithRefs | undefined)[], heldAgainst: ChoiceWithRefs[]): string {
    const reasons = new Set(values.map((value, i) => {
      const label = labelOfPick(value, heldAgainst);
      const disabled = entries[i]?.disabled;
      return disabled ? `${label} can no longer be chosen (${disabled})` : `${label} is no longer on offer`;
    }));
    return `${[...reasons].join('; ')}, so ${values.length === 1 ? 'it was' : 'they were'} taken out of your selection.`;
  }

  const validElements = computed((): EnrichedValidElement[] => {
    const _version = snapshotVersion.value;

    const sel = currentPick.value;
    if (!sel) return [];
    if (sel.type !== 'element' && sel.type !== 'elements') return [];

    const snapshot = actionSnapshot.value?.pickSnapshots.get(sel.name);
    const elements = snapshot?.validElements || [];

    return narrowed(sel.name, enrichElementsList(elements));
  });

  const fetchedStartCandidates = ref<ReadonlyMap<string, EnrichedValidElement[]>>(new Map());
  let startCandidatesRequest = 0;

  function mayStartFromBoard(): boolean {
    return isMyTurn.value && !currentAction.value && !isExecuting.value && !pendingFollowUp.value && !isViewingHistoryValue();
  }

  function elementFirstPicks(): { action: string; pick: EnrichedPickMetadata }[] {
    return availableActions.value.flatMap((action) => {
      if (disabledActions?.value?.[action]) return [];
      const pick = getActionMetadata(action)?.selections[0];
      return pick?.type === 'element' ? [{ action, pick }] : [];
    });
  }

  async function refreshStartCandidates(): Promise<void> {
    const request = ++startCandidatesRequest;
    if (fetchedStartCandidates.value.size > 0) fetchedStartCandidates.value = new Map();
    const fetchFn = options.fetchPickChoices;
    if (!fetchFn || !mayStartFromBoard()) return;
    const unanswered = elementFirstPicks().filter(({ pick }) => !pick.validElements);
    const player = playerSeat?.value ?? 0;
    const answers = await Promise.all(unanswered.map(async ({ action, pick }) => {
      try {
        const result = await fetchFn(action, pick.name, player, {});
        if (result.success) return [action, result.validElements ?? []] as const;
        console.error(`[BoardSmith] Could not fetch what '${action}' can start with:`, result.error);
      } catch (err) {
        console.error(`[BoardSmith] Could not fetch what '${action}' can start with:`, err);
      }
      return null;
    }));
    if (request !== startCandidatesRequest) return;
    fetchedStartCandidates.value = new Map(answers.filter((a) => a !== null));
  }

  watch(
    [
      () => isMyTurn.value, currentAction, isExecuting, pendingFollowUp, () => playerSeat?.value,
      () => availableActions.value, () => actionMetadata.value, () => disabledActions?.value, () => gameView?.value,
      isViewingHistoryValue,
    ],
    () => void refreshStartCandidates(),
    { immediate: true },
  );

  const startCandidates = computed((): ReadonlyMap<string, StartCandidates> => {
    if (!mayStartFromBoard()) return new Map();
    return new Map(elementFirstPicks().flatMap(({ action, pick }) => {
      const elements = pick.validElements ?? fetchedStartCandidates.value.get(action);
      return elements ? [[action, { pick: pick.name, elements: enrichElementsList(elements) }] as const] : [];
    }));
  });

  watch(currentPick, openPick, { immediate: true });

  // A pick opened during a send was skipped by openPick, and its choices may predate the send, so it is asked again (#2009).
  watch([isExecuting, () => playerSeat?.value], ([executing, seat], [, previousSeat]) => {
    const sel = currentPick.value;
    if (executing || seat !== previousSeat || pendingFollowUp.value || !sel) return;
    forgetPickSnapshot(sel.name);
    void openPick(sel);
  });

  async function openPick(sel: EnrichedPickMetadata | null): Promise<void> {
    if (!sel || isExecuting.value) return;
    const seq = actionStartTick.value;

    // Never run against a half-loaded choice list (#226): join the fetch in flight, and ask again if one was dropped (#1358).
    while (actionSnapshot.value?.choiceFetches.has(sel.name) || !actionSnapshot.value?.pickSnapshots.has(sel.name)) {
      if (await fetchChoicesForPick(sel.name) || actionMovedOn(seq) || currentPick.value?.name !== sel.name) break;
    }

    if (isExecuting.value || actionMovedOn(seq) || currentPick.value?.name !== sel.name) return;

    if (isViewingHistoryValue()) return;

    if (consumePrefill(sel) || consumeCarriedThing(sel)) return;

    tryAutoFillSelection(sel);
  }

  watch(isReady, async (ready) => {
    if (ready && !pendingOnServer.value) await autoExecuteCurrentAction();
  });

  async function autoExecuteCurrentAction(): Promise<void> {
    if (!getAutoExecute() || !currentAction.value || isExecuting.value || isViewingHistoryValue()) return;
    const seq = actionStartTick.value;
    const run = ++autoExecuteRuns;
    await runBeforeAutoExecuteHooks(currentAction.value, buildServerArgs(), run, () => actionMovedOn(seq));
    const result: ControllerActionResult = actionMovedOn(seq)
      ? { success: false, error: 'Action was cancelled' }
      : await executeCurrentAction();
    notifyAfterAutoExecute(result, run);
  }

  function startArgs(meta: EnrichedActionMetadata, given: Record<string, unknown>, prefill: Record<string, unknown>, subject: SubjectRef | undefined) {
    const onThing = sharedSelection.argsOn(meta, given, subject);
    if (onThing.error !== undefined) return onThing;
    const refusal = startArgsRefusal(meta, onThing.args);
    if (refusal) return { error: refusal };
    sharedSelection.admit(meta, { ...prefill, ...onThing.args }, subject);
    return onThing;
  }

  function sendsAtOnce(meta: EnrichedActionMetadata, args: Record<string, unknown>): boolean {
    return autoExecutesFor(meta) && meta.selections.every((sel) => args[sel.name] !== undefined);
  }

  function sendAtOnce(actionName: string, args: Record<string, unknown>): Promise<ControllerActionResult> {
    const seq = actionStartTick.value;
    const run = ++autoExecuteRuns;
    const send = () => {
      const sending = execute(actionName, args);
      void sending.then((result) => notifyAfterAutoExecute(result, run));
      return sending;
    };
    if (beforeAutoExecuteHooks.value.length === 0) return send();
    return runBeforeAutoExecuteHooks(actionName, args, run, () => actionStartTick.value !== seq).then(send);
  }

  // Sequential, each isolated, over a snapshot: a throwing hook must not wedge the action, nor a self-removing one skip the next.
  async function runBeforeAutoExecuteHooks(
    actionName: string, args: Record<string, unknown>, run: number, movedOn: () => boolean,
  ): Promise<void> {
    for (const hook of [...beforeAutoExecuteHooks.value]) {
      if (movedOn()) return;
      try {
        await hook(actionName, { ...args }, run);
      } catch (err) {
        console.error('[ActionController] beforeAutoExecute hook failed:', err);
      }
    }
  }

  function notifyAfterAutoExecute(result: ControllerActionResult, run: number): void {
    for (const listener of [...afterAutoExecuteListeners.value]) {
      Promise.resolve()
        .then(() => listener(result, run))
        .catch((err) => console.error('[ActionController] afterAutoExecute listener failed:', err));
    }
  }

  // The tutorial state can arrive after a follow-up started under the old step's suppressAutoFill, so retry auto-fill when it lifts.
  if (options.tutorialStep) {
    watch(options.tutorialStep, async (newStep, oldStep) => {
      // A tutorial's setup may replace the board, so an action started on the old position is cancelled to restart fresh.
      const tutorialJustStarted = !oldStep && !!newStep;
      if (tutorialJustStarted) {
        if (currentAction.value && !pendingOnServer.value) cancel();
        return;
      }

      if (!(oldStep?.suppressAutoFill) || newStep?.suppressAutoFill) return;

      if (!currentAction.value || !pendingOnServer.value || isExecuting.value) return;
      const sel = currentPick.value;
      if (!sel) return;

      if (tryAutoFillSelection(sel)) {
        if (isReady.value && getAutoExecute() && !isExecuting.value && options.pickStep) {
          const autoFilledValue = currentArgs.value[sel.name];
          if (autoFilledValue !== undefined) {
            await fillOnServer(sel, autoFilledValue);
          }
        }
      }
    });
  }

  function onBeforeAutoExecute(hook: BeforeAutoExecuteHook): () => void {
    return addScoped(beforeAutoExecuteHooks.value, hook);
  }

  function onAfterAutoExecute(listener: AfterAutoExecuteListener): () => void {
    return addScoped(afterAutoExecuteListeners.value, listener);
  }

  function addScoped<T>(list: T[], item: T): () => void {
    list.push(item);
    const unregister = (): void => {
      const idx = list.indexOf(item);
      if (idx !== -1) {
        list.splice(idx, 1);
      }
    };
    if (getCurrentScope()) {
      onScopeDispose(unregister);
    }
    return unregister;
  }

  async function confirm(): Promise<ControllerActionResult> {
    const refusal = confirmDisabledReason.value;
    if (refusal !== null) {
      setError(refusal);
      return { success: false, error: refusal };
    }
    return executeCurrentAction();
  }

  async function executeCurrentAction(): Promise<ControllerActionResult> {
    if (!currentAction.value) {
      return { success: false, error: 'No action in progress' };
    }

    if (isExecuting.value) {
      return { success: false, error: 'Action already executing' };
    }

    if (isCommitted()) {
      return { success: false, error: 'You have already submitted your action for this step' };
    }

    if (isViewingHistoryValue()) {
      const error = 'Cannot execute an action while viewing historical state.';
      setError(error);
      return { success: false, error };
    }

    const actionName = currentAction.value;
    return sendAndResolve(actionName, buildServerArgs(), actionStartTick.value);
  }

  // Published like a server refusal, so a board reading the last result never keeps a stale one.
  function refuseLocally(actionName: string, error: string): ControllerActionResult {
    setError(error);
    const result = { success: false as const, error };
    resolveAction(actionName, playerSeat?.value ?? 0, result);
    return result;
  }

  async function sendAndResolve(actionName: string, args: Record<string, unknown>, seq: number): Promise<ControllerActionResult> {
    const seat = playerSeat?.value ?? 0;
    executingSeats.value.set(seat, actionName);
    lastError.value = null;
    const sameSeat = (): boolean => (playerSeat?.value ?? 0) === seat;

    try {
      let result: ControllerActionResult;
      try {
        result = await sendAction(actionName, args);
      } catch (err) {
        // A send that throws is settled like a refusal, or the open action stays ready with nothing to send it again (#860).
        result = { success: false, error: err instanceof Error ? err.message : 'Action failed' };
      }
      if (!result.success && sameSeat()) {
        setError(result.error || 'Action failed');
      }
      resolveAction(actionName, seat, result);

      if (!actionMovedOn(seq)) {
        currentAction.value = null;
        clearArgs();
        clearAdvancedState();
      }

      if (result.success && result.followUp && sameSeat()) {
        queueFollowUp(result.followUp);
      }

      return result;
    } finally {
      executingSeats.value.delete(seat);
    }
  }

  function executeRefusal(actionName: string): string | undefined {
    if (isViewingHistoryValue()) return 'Cannot execute an action while viewing historical state.';
    if (!isMyTurn.value) return 'Not your turn';
    if (isCommitted()) return 'You have already submitted your action for this step';
    const disabledReason = disabledReasonFor(actionName);
    if (disabledReason) return disabledReason;
    if (!availableActions.value.includes(actionName)) return `Action "${actionName}" is not available`;
    return undefined;
  }

  async function execute(actionName: string, args: Record<string, unknown> = {}): Promise<ControllerActionResult> {
    // A double-click lands here while the first send is out: not the player's mistake, so no toast (#1348).
    if (isExecuting.value) return { success: false, error: 'Action already executing' };
    const refused = executeRefusal(actionName);
    if (refused) {
      setError(refused);
      return { success: false, error: refused };
    }

    const seq = actionStartTick.value;

    const meta = getActionMetadata(actionName);

    if (meta) {
      const wizardCheck = actionNeedsWizardMode(meta, args);
      if (wizardCheck.needed) {
        devWarn(
          `execute-needs-wizard:${actionName}`,
          `Action "${actionName}" called with execute() but may need wizard mode.\n` +
            `  Reason: ${wizardCheck.reason}\n` +
            `  Consider using actionController.start('${actionName}') instead, which:\n` +
            `  - Fetches valid choices from the server\n` +
            `  - Enables element selection on the game board\n` +
            `  - Handles dependent selections automatically\n` +
            `  If you have all values, pass them: execute('${actionName}', { ${wizardCheck.selectionName}: value })`
        );
      }
    }

    if (!meta) {
      return sendAndResolve(actionName, args, seq);
    }

    const finalArgs = { ...args };
    const run = actionSnapshot.value?.actionName === actionName ? actionSnapshot.value : null;

    for (const selection of meta.selections) {
      if (finalArgs[selection.name] === undefined) {
        const fetchedFor = run && runAnswered(run, finalArgs) ? run : null;
        const answer = getAutoFill() && !pickHeldBack(selection, fetchedFor) ? loneAnswer(selection, choicesIn(fetchedFor, finalArgs, selection), fetchedFor) : undefined;
        if (answer) {
          finalArgs[selection.name] = answer.value;
          continue;
        }

        const unknownHere = selection.optionalFollowsAnswers && !currentSnapshot(selection, fetchedFor);
        if (!unknownHere && !pickOptional(selection, fetchedFor)) return refuseLocally(actionName, `Missing required selection: "${selection.name}"`);
      } else {
        if (selection.filterBy || selection.dependsOn) {
          continue;
        }

        const { value, refusal } = resolvePick(selection, finalArgs[selection.name], run, finalArgs);
        if (refusal) return refuseLocally(actionName, refusal);
        finalArgs[selection.name] = value;
      }
    }

    return sendAndResolve(actionName, finalArgs, seq);
  }

  // A run's pick snapshots were fetched for its own answers, so they describe a call only when its answers agree.
  function runAnswered(run: ActionStateSnapshot, args: Record<string, unknown>): boolean {
    return [...run.collectedPicks].every(([name, pick]) => ownValue(args, name) === undefined || valuesEqual(ownValue(args, name), pick.value));
  }

  function openAction(
    opened: Pick<ActionStateSnapshot, 'actionName' | 'metadata' | 'collectedPicks' | 'prefills'>,
    args: Record<string, unknown>,
    serverPending: boolean,
  ): void {
    currentAction.value = opened.actionName;
    actionStartTick.value++;
    clearArgs();
    clearAdvancedState();
    pendingOnServer.value = serverPending;
    Object.assign(currentArgs.value, args);
    lastError.value = null;
    actionSnapshot.value = {
      ...opened,
      metadata: JSON.parse(JSON.stringify(opened.metadata)),
      pickSnapshots: new Map(),
      choiceFetches: new Map(),
    };
  }

  async function startFollowUp(
    actionName: string,
    initialArgs: Record<string, unknown> = {},
    providedMetadata?: EnrichedActionMetadata,
    displayOverrides?: Record<string, string>
  ): Promise<void> {
    const meta = providedMetadata ?? getActionMetadata(actionName);

    if (!meta) {
      console.warn(`[ActionController] No metadata for followUp action "${actionName}" - action may not have selections`);
    }

    const collectedPicks = new Map<string, CollectedPick>();
    for (const [name, value] of Object.entries(initialArgs)) {
      if (typeof value === 'number' && !displayOverrides?.[name]) {
        devWarn(
          `followUp-plain-number:${actionName}:${name}`,
          `followUp arg "${name}" is a plain number (${value}).\n` +
          `  This displays as "${value}" in the action panel, which may not be user-friendly.\n` +
          `  Consider using the display option:\n` +
          `    followUp: {\n` +
          `      action: '${actionName}',\n` +
          `      args: { ${name}: ${value} },\n` +
          `      display: { ${name}: 'Human-readable name' },\n` +
          `    }\n` +
          `  Or pass an object with a name property:\n` +
          `    args: { ${name}: { id: ${value}, name: 'Human-readable name' } }`
        );
      }

      collectedPicks.set(name, {
        value,
        display: displayOverrides?.[name] ?? getDisplayFromValue(value),
        skipped: false,
      });
    }

    openAction(
      { actionName, metadata: meta ?? { name: actionName, selections: [] }, collectedPicks, prefills: new Map() },
      initialArgs,
      true,
    );

    const selectionToFetch = meta?.selections.find(sel => initialArgs[sel.name] === undefined);
    if (!selectionToFetch) {
      await autoExecuteCurrentAction();
      return;
    }
    const seq = actionStartTick.value;
    await fetchAndAutoFill(selectionToFetch);
    if (actionMovedOn(seq)) return;

    // pendingOnServer blocks the auto-execute watcher, so a fully auto-filled follow-up must be sent through fillOnServer.
    const autoFilledValue = currentArgs.value[selectionToFetch.name];
    if (isReady.value && getAutoExecute() && !isExecuting.value && options.pickStep && autoFilledValue !== undefined) {
      await fillOnServer(selectionToFetch, autoFilledValue);
    }
  }

  function startArgsRefusal(meta: EnrichedActionMetadata, initialArgs: Record<string, unknown>): string | undefined {
    for (const [name, value] of Object.entries(initialArgs)) {
      const selection = meta.selections.find((s) => s.name === name);
      const refusal = selection?.type === 'element' ? oneElementListRefusal(name, value) : undefined;
      if (refusal) return refusal;
    }
    return undefined;
  }

  function startArgLabel(
    meta: EnrichedActionMetadata,
    initialArgs: Record<string, unknown>,
    opening: StartCandidates | undefined,
    name: string,
    value: unknown,
  ): string {
    const selection = meta.selections.find((s) => s.name === name);
    if (!selection) return getDisplayFromValue(value);
    const choices = opening?.pick === name
      ? opening.elements.map(elementChoice)
      : choicesIn(null, initialArgs, selection);
    return labelForPick(selection, value, choices);
  }

  async function start(actionName: string, startOptions?: StartOptions): Promise<ControllerActionResult> {
    const givenArgs = startOptions?.args ?? {};
    const prefillArgs = startOptions?.prefill ?? {};
    const opening = startCandidates.value.get(actionName);

    if (isViewingHistoryValue()) {
      const error = 'Cannot start an action while viewing historical state.';
      setError(error);
      return { success: false, error };
    }

    const startDisabledReason = disabledReasonFor(actionName);
    if (startDisabledReason) {
      setError(startDisabledReason);
      return { success: false, error: startDisabledReason };
    }

    if (!availableActions.value.includes(actionName)) {
      const error = `Action "${actionName}" is not available`;
      setError(error);
      devWarn(
        `start-unavailable-action:${actionName}`,
        `start('${actionName}') was ignored: '${actionName}' is not in the current player's available actions. ` +
          `Check availableActions before calling start(), or wait for the action to become available.`
      );
      return { success: false, error };
    }

    const meta = getActionMetadata(actionName);
    if (!meta) {
      const error = `Action "${actionName}" is not ready to start yet`;
      devWarn(
        `start-missing-metadata:${actionName}`,
        `start('${actionName}') was ignored: no action metadata is available for it yet. ` +
          `This resolves itself on the next state broadcast; the board remains interactive.`
      );
      return { success: false, error };
    }

    const picks = meta.selections.map((s) => s.name);
    const undeclared = Object.keys(givenArgs).filter((key) => !picks.includes(key));
    if (undeclared.length > 0) {
      const sent = undeclared.map((key) => `'${key}'`).join(', ');
      devWarn(
        `start-undeclared-args:${actionName}`,
        `start('${actionName}') was given ${sent}, which ${undeclared.length === 1 ? 'is not one of its picks' : 'are not among its picks'} ` +
          `(${picks.join(', ') || 'it has none'}), so ${undeclared.length === 1 ? 'it is' : 'they are'} not sent to the server. ` +
          `Pass only the action's picks; an arg the rules need besides those belongs in the followUp that starts the action.`
      );
    }

    const onThing = startArgs(meta, givenArgs, prefillArgs, startOptions?.subject);
    if (onThing.error !== undefined) {
      setError(onThing.error);
      return { success: false, error: onThing.error };
    }
    const initialArgs = onThing.args;
    if (sendsAtOnce(meta, initialArgs)) return sendAtOnce(actionName, initialArgs);

    const collectedPicks = new Map<string, CollectedPick>();
    for (const [name, value] of Object.entries(initialArgs)) {
      collectedPicks.set(name, { value, display: startArgLabel(meta, initialArgs, opening, name, value), skipped: false });
    }
    openAction({ actionName, metadata: meta, collectedPicks, prefills: new Map(Object.entries(prefillArgs)) }, initialArgs, false);
    thingRun.value = onThing.run ? { tick: actionStartTick.value, ...onThing.run } : null;

    if (meta.selections.length > 0) {
      let selectionToFetch: EnrichedPickMetadata | undefined;
      for (const sel of meta.selections) {
        if (initialArgs[sel.name] === undefined) {
          selectionToFetch = sel;
          break;
        }
      }

      if (selectionToFetch) {
        await fetchAndAutoFill(selectionToFetch);
      }
    }

    return { success: true };
  }

  function uncheckablePickRefusal(selection: EnrichedPickMetadata): string | null {
    const run = actionSnapshot.value;
    if (!options.fetchPickChoices || !run || !picksFromChoices(selection)) return null;
    const snapshot = run.pickSnapshots.get(selection.name);
    const checkable = snapshot
      ? sameAnswers(snapshot.askedAgainst, answersBefore(selection.name))
      : choicesIn(null, currentArgs.value, selection).length > 0;
    if (checkable) return null;
    return run.choiceFetches.has(selection.name)
      ? `Still loading the choices for "${selection.prompt || selection.name}". Try again once they appear.`
      : describeUndescribablePick(selection);
  }

  function fillValueRefusal(selection: EnrichedPickMetadata, value: unknown): string | null {
    const selectionName = selection.name;
    const multiSelectCfg = resolveMultiSelectConfig(selection);
    if (multiSelectCfg && !Array.isArray(value)) {
      return (
        `fill('${selectionName}', ...) rejected: '${selectionName}' is a multiSelect selection ` +
        `(min ${multiSelectCfg.min}, max ${multiSelectCfg.max ?? 'unlimited'}) and requires an array. ` +
        `Use toggleMultiSelect()/confirmMultiSelect(), or pass an array directly to fill().`
      );
    }

    const orderedListCfg = resolveOrderedListConfig(selection);
    if (orderedListCfg && !Array.isArray(value)) {
      return (
        `fill('${selectionName}', ...) rejected: '${selectionName}' is an ordered list ` +
        `(min ${orderedListCfg.min}, max ${orderedListCfg.max ?? 'unlimited'}) and requires an array. ` +
        `Use appendListEntry()/confirmMultiSelect(), or pass the whole array to fill().`
      );
    }

    return editorRuleRefusal(selection, value);
  }

  function listFillRefusal(selection: EnrichedPickMetadata, value: unknown): string | null {
    const list = Array.isArray(value) && selectionTakesList(selection) ? listBoundsRefusal(selection, value) : null;
    return list && `fill('${selection.name}', ...) rejected: ${list}`;
  }

  async function fill(selectionName: string, value: unknown): Promise<PickValidationResult> {
    // Every fill failure must setError: a state broadcast can clear currentAction between render and click.
    if (!currentActionMeta.value) {
      const error = 'No action in progress';
      setError(error);
      return { valid: false, error };
    }

    if (isViewingHistoryValue()) {
      const error = 'Cannot select while viewing historical state.';
      setError(error);
      return { valid: false, error };
    }

    if (stepOutstanding()) {
      setError(STEP_OUTSTANDING);
      return { valid: false, error: STEP_OUTSTANDING };
    }

    const selection = currentActionMeta.value.selections.find(s => s.name === selectionName);
    if (!selection) {
      const error = `Unknown selection: "${selectionName}"`;
      setError(error);
      return { valid: false, error };
    }

    const shapeRefusal = fillValueRefusal(selection, value);
    if (shapeRefusal !== null) {
      setError(shapeRefusal);
      return { valid: false, error: shapeRefusal };
    }

    const { value: offered, refusal } = resolvePick(selection, value);
    const listRefusal = listFillRefusal(selection, offered);
    if (listRefusal) {
      setError(listRefusal);
      return { valid: false, error: listRefusal };
    }

    if (pendingOnServer.value) {
      return await fillOnServer(selection, offered);
    }

    const refused = uncheckablePickRefusal(selection) ?? refusal;
    if (!refused) {
      currentArgs.value[selectionName] = offered;

      if (actionSnapshot.value) {
        const display = labelForPick(selection, offered);
        actionSnapshot.value.collectedPicks.set(selectionName, {
          value: offered,
          display,
          skipped: false,
        });
      }

      const fetching = fetchNextPick(selectionName);
      const nextSel = fetching && await fetching;
      if (nextSel === false) return MOVED_ON;
      if (nextSel) tryAutoFillSelection(nextSel);
      return { valid: true };
    }
    setError(refused);
    return { valid: false, error: refused };
  }

  async function fillOnServer(selection: EnrichedPickMetadata, value: unknown): Promise<PickValidationResult> {
    const stepFn = options.pickStep;
    if (!stepFn || !currentAction.value) {
      const error = 'pickStep function not provided for a pick the server takes step by step';
      setError(error);
      return { valid: false, error };
    }

    const player = playerSeat?.value ?? 0;

    try {
      const result = await sendStep(stepFn, selection.name, value);
      if (!result) return MOVED_ON;
      if (!result.success) {
        const error = result.error || 'Selection step failed';
        setError(error);
        return { valid: false, error };
      }

      if (result.actionComplete) {
        const completedActionName = currentAction.value;

        currentAction.value = null;
        clearArgs();
        clearAdvancedState();

        resolveStep(completedActionName ?? '', player, result);

        if (result.followUp) {
          queueFollowUp(result.followUp);
        } else {
          actionCompletedTick.value++;
        }

        return { valid: true };
      }

      currentArgs.value[selection.name] = value;

      if (actionSnapshot.value) {
        const skipped = value === null;
        actionSnapshot.value.collectedPicks.set(selection.name, {
          value,
          display: skipped ? '' : labelForPick(selection, value),
          skipped,
        });
      }

      const fetching = fetchNextPick(selection.name);
      const nextSel = fetching && await fetching;
      if (nextSel === false) return MOVED_ON;
      if (nextSel && tryAutoFillSelection(nextSel)) {
        const autoFilledValue = currentArgs.value[nextSel.name];
        if (autoFilledValue !== undefined) {
          return await fillOnServer(nextSel, autoFilledValue);
        }
      }

      return { valid: true };
    } catch (err) {
      const error = err instanceof Error ? err.message : 'Selection step failed';
      setError(error);
      return { valid: false, error };
    }
  }

  function fetchNextPick(afterName: string): Promise<EnrichedPickMetadata | false> | null {
    const nextSel = getNextSelection(afterName);
    if (!nextSel) return null;
    const seq = actionStartTick.value;
    return fetchChoicesForPick(nextSel.name).then(kept => (kept && !actionMovedOn(seq) && nextSel));
  }

  function getNextSelection(afterSelectionName: string): EnrichedPickMetadata | null {
    if (!currentActionMeta.value) return null;

    const selections = currentActionMeta.value.selections;
    const currentIndex = selections.findIndex(s => s.name === afterSelectionName);
    if (currentIndex === -1 || currentIndex >= selections.length - 1) return null;

    for (let i = currentIndex + 1; i < selections.length; i++) {
      const sel = selections[i];
      if (selectionNeedsInput(sel)) {
        return sel;
      }
    }
    return null;
  }

  function skip(selectionName: string): void {
    if (!currentActionMeta.value) return;

    const selection = currentActionMeta.value.selections.find(s => s.name === selectionName);
    if (!selection || !pickOptional(selection, actionSnapshot.value)) return;

    if (stepOutstanding()) {
      setError(STEP_OUTSTANDING);
      return;
    }

    // Server-pending disables the auto-execute watch, so a skip must submit: a null step with pickStep, else the whole action.
    if (pendingOnServer.value) {
      if (options.pickStep) {
        void fillOnServer(selection, null);
        return;
      }
      currentArgs.value[selectionName] = null;
      if (actionSnapshot.value) {
        actionSnapshot.value.collectedPicks.set(selectionName, {
          value: null,
          display: '',
          skipped: true,
        });
      }
      void executeCurrentAction();
      return;
    }

    currentArgs.value[selectionName] = null;

    if (actionSnapshot.value) {
      actionSnapshot.value.collectedPicks.set(selectionName, {
        value: null,
        display: '',
        skipped: true,
      });
    }
  }

  function forgetAnswer(name: string): void {
    delete currentArgs.value[name];
    actionSnapshot.value?.collectedPicks.delete(name);
    if (multiSelectDraft.value?.selectionName === name) multiSelectDraft.value = null;
    if (pickDraft.value?.identity === draftIdentityFor(name)) pickDraft.value = null;
  }

  function serverHoldsAnswer(picks: EnrichedPickMetadata[]): boolean {
    return pendingOnServer.value && picks.some(s => s.name in currentArgs.value);
  }

  function clearRefusal(selectionName: string): string | undefined {
    // The step's reply would write its pick back, answered against the value cleared here (#1364).
    if (stepOutstanding()) return STEP_OUTSTANDING;
    const selections = currentActionMeta.value?.selections ?? [];
    const index = selections.findIndex(s => s.name === selectionName);
    if (index === -1) return NOT_A_PICK;
    if (serverHoldsAnswer(selections.slice(index))) return ANSWER_HELD;
    return undefined;
  }

  function canClear(selectionName: string): boolean {
    return clearRefusal(selectionName) === undefined;
  }

  function clear(selectionName: string): boolean {
    const refusal = clearRefusal(selectionName);
    if (refusal) {
      setError(refusal);
      return false;
    }
    const selections = currentActionMeta.value!.selections;
    const index = selections.findIndex(s => s.name === selectionName);
    forgetAnswer(selectionName);
    for (const later of selections.slice(index + 1)) {
      forgetAnswer(later.name);
      forgetPickSnapshot(later.name);
    }
    return true;
  }

  function abandonDraft(): void {
    currentAction.value = null;
    clearArgs();
    clearAdvancedState();
    lastError.value = null;
  }

  function cancel(): void {
    if (pendingOnServer.value && options.cancelPendingAction) {
      const player = playerSeat?.value ?? 0;
      options.cancelPendingAction(player).catch(err => {
        console.error('[ActionController] Failed to cancel pending action on server:', err);
      });
    }

    abandonDraft();
  }

  const holdNotice = ref<{ reason: string } | null>(null);
  // A held draft would wait at a pick the board will not answer, so it is dropped; the reason is a notice, not an error (#1461).
  watch(
    () => (currentAction.value && !isExecuting.value ? options.heldActions?.value[currentAction.value] : undefined),
    (reason) => {
      if (!reason) return;
      cancel();
      holdNotice.value = { reason };
    },
  );

  // A draft is the starting seat's private state (#272): drop it on a seat change, with no cancel, which could only name the new seat.
  if (playerSeat) {
    watch(playerSeat, (seat, previous) => {
      if (seat === previous) return;
      abandonDraft();
      lastFollowUpKey = undefined;
      followUpFromHistory = undefined;
      autoStartHeldFollowUp();
    });
  }

  function resolveMultiSelectConfig(
    selection: EnrichedPickMetadata
  ): MultiSelectBounds | undefined {
    const pickSnapshot = actionSnapshot.value?.pickSnapshots.get(selection.name);
    return resolveEffectiveMultiSelect(selection, pickSnapshot);
  }

  function resolveOrderedListConfig(
    selection: EnrichedPickMetadata
  ): OrderedListBounds | undefined {
    const pickSnapshot = actionSnapshot.value?.pickSnapshots.get(selection.name);
    return resolveEffectiveOrderedList(selection, pickSnapshot);
  }

  function selectionTakesList(selection: EnrichedPickMetadata): boolean {
    return selection.type === 'elements'
      || resolveMultiSelectConfig(selection) !== undefined
      || resolveOrderedListConfig(selection) !== undefined;
  }

  function asPickValue(selection: EnrichedPickMetadata, choiceValue: unknown): unknown {
    return selectionTakesList(selection) ? [choiceValue] : choiceValue;
  }

  function selectionForDraft(selectionName: string, verb: string): EnrichedPickMetadata | undefined {
    const selection = currentActionMeta.value?.selections.find(s => s.name === selectionName);
    if (selection) return selection;
    devWarn(
      `draft-no-selection:${verb}:${selectionName}`,
      `${verb}('${selectionName}', ...) was ignored: no active action exposes a selection named ` +
        `'${selectionName}'. Start the action (and reach this selection) before writing its draft.`
    );
    return undefined;
  }

  async function appendListEntry(selectionName: string, value: unknown): Promise<void> {
    const selection = selectionForDraft(selectionName, 'appendListEntry');
    if (!selection || draftHeld()) return;

    const cfg = resolveOrderedListConfig(selection);
    if (!cfg) {
      devWarn(
        `ordered-list-not-list:${selectionName}`,
        `appendListEntry('${selectionName}', ...) was ignored: '${selectionName}' is not an ` +
          `orderedList selection. Use toggleMultiSelect() for a multiSelect set, or ` +
          `fill('${selectionName}', value) for a single-value selection.`
      );
      return;
    }

    const current =
      multiSelectDraft.value && multiSelectDraft.value.selectionName === selectionName
        ? multiSelectDraft.value.values
        : [];

    const { value: offered, refusal, choice } = resolvePick(selection, value);
    if (refusal) {
      setError(refusal);
      return;
    }
    const full = orderedListFullReason(cfg.max, current.length) ?? orderedChoiceFullReason(choice, current);
    if (full) {
      setError(full);
      return;
    }

    multiSelectDraft.value = listDraft(selectionName, [...current, offered]);
  }

  function draftHeld(): boolean {
    if (stepOutstanding()) setError(STEP_OUTSTANDING);
    return stepOutstanding();
  }

  function listDraft(selectionName: string, values: unknown[]): MultiSelectDraft {
    const copies = values.map((value, i) => values.slice(0, i).filter(v => valuesEqual(v, value)).length);
    return { selectionName, values, copies };
  }

  function removeListEntry(selectionName: string, index: number): void {
    const draft = multiSelectDraft.value;
    if (!draft || draft.selectionName !== selectionName || draftHeld()) return;
    if (index < 0 || index >= draft.values.length) {
      devWarn(
        `ordered-list-bad-index:${selectionName}`,
        `removeListEntry('${selectionName}', ${index}) was ignored: the list has ` +
          `${draft.values.length} entr${draft.values.length === 1 ? 'y' : 'ies'}.`
      );
      return;
    }
    multiSelectDraft.value = listDraft(selectionName, draft.values.filter((_, i) => i !== index));
  }

  async function toggleMultiSelect(selectionName: string, value: unknown, copy?: number): Promise<void> {
    const selection = currentActionMeta.value?.selections.find(s => s.name === selectionName);
    if (!selection) {
      devWarn(
        `multiselect-no-selection:${selectionName}`,
        `toggleMultiSelect('${selectionName}', ...) was ignored: no active action exposes a selection named '${selectionName}'. ` +
          `Start the action (and reach this selection) before toggling its values.`
      );
      return;
    }

    const cfg = resolveMultiSelectConfig(selection);
    if (!cfg) {
      devWarn(
        `multiselect-not-multi:${selectionName}`,
        `toggleMultiSelect('${selectionName}', ...) was ignored: '${selectionName}' is not a multiSelect selection. ` +
          `Use fill('${selectionName}', value) for single-value selections.`
      );
      return;
    }

    if (draftHeld()) return;

    const draft = multiSelectDraft.value?.selectionName === selectionName ? multiSelectDraft.value : null;
    const current = draft?.values ?? [];
    const currentCopies = draft?.copies ?? [];

    const { value: offered, refusal } = resolvePick(selection, value);
    const index = current.findIndex((v, i) => valuesEqual(v, offered) && (copy === undefined || currentCopies[i] === copy));
    let newValues: unknown[];
    let newCopies: number[];
    if (index >= 0) {
      newValues = current.filter((_, i) => i !== index);
      newCopies = currentCopies.filter((_, i) => i !== index);
    } else {
      if (refusal) {
        setError(refusal);
        return;
      }
      const taken = copy ?? 0;
      const choices = choicesIn(actionSnapshot.value, currentArgs.value, selection);
      const entry = copyOfChoice(choices, offered, taken);
      if (entry?.disabled) {
        setError(`Selection disabled: ${entry.disabled}`);
        return;
      }
      if (!entry && taken > 0) {
        const offeredTimes = choices.filter(c => valuesEqual(c.value, offered)).length;
        devWarn(
          `multiselect-no-copy:${selectionName}`,
          `toggleMultiSelect('${selectionName}', ..., ${taken}) was ignored: '${selectionName}' offers that value ` +
            `${offeredTimes} time${offeredTimes === 1 ? '' : 's'}, and copies count from 0.`
        );
        return;
      }
      const full = multiSelectFullReason(cfg.max, current.length, false);
      if (full) {
        setError(full);
        return;
      }
      newValues = [...current, offered];
      newCopies = [...currentCopies, taken];
    }

    const next = { selectionName, values: newValues, copies: newCopies };
    if (sendsOnLastTick(cfg) && newValues.length === cfg.max) return sendLastTick(next, { selectionName, values: current, copies: currentCopies });
    multiSelectDraft.value = next;
  }

  async function sendLastTick(filled: MultiSelectDraft, before: MultiSelectDraft): Promise<void> {
    multiSelectDraft.value = filled;
    const result = await confirmMultiSelect(filled.selectionName);
    if (result?.valid === false && multiSelectDraft.value?.selectionName === filled.selectionName) multiSelectDraft.value = before;
  }

  async function confirmMultiSelect(selectionName: string): Promise<PickValidationResult | void> {
    const draft = multiSelectDraft.value;
    if (draft?.selectionName === selectionName) return sendDraft(draft);
    const pick = currentPick.value;
    if (pick?.name !== selectionName) return;
    if (!resolveMultiSelectConfig(pick) && !resolveOrderedListConfig(pick)) return;
    return await fill(selectionName, []);
  }

  async function sendDraft(draft: MultiSelectDraft): Promise<PickValidationResult> {
    const { selectionName } = draft;
    const result = await fill(selectionName, [...draft.values]);
    const keep = !result.valid && currentPick.value?.name === selectionName;
    if (!keep && multiSelectDraft.value?.selectionName === selectionName) multiSelectDraft.value = null;
    return result;
  }

  function isMultiSelectSelected(selectionName: string, value: unknown, copy?: number): boolean {
    const draft = multiSelectDraft.value;
    if (!draft || draft.selectionName !== selectionName) return false;
    const held = (v: unknown) =>
      draft.values.some((d, i) => valuesEqual(d, v) && (copy === undefined || draft.copies[i] === copy));
    if (held(value)) return true;
    const selection = currentActionMeta.value?.selections.find(s => s.name === selectionName);
    if (!selection) return false;
    return held(resolvePick(selection, value).value);
  }

  function getCollectedPick(name: string): CollectedPick | undefined {
    return actionSnapshot.value?.collectedPicks.get(name);
  }

  const animationsPending = computed((): boolean => {
    return options.animationEvents?.isAnimating.value ?? false;
  });

  const showActionPanel = computed((): boolean => {
    return isMyTurn.value && !animationsPending.value && !pendingFollowUp.value;
  });

  return {
    currentAction,
    currentArgs: exposedCurrentArgs,
    currentActionMeta,
    currentPick,
    validElements,
    isReady,
    isExecuting,
    executingAction,
    actionCompletedTick: readonly(actionCompletedTick),
    actionStartTick: readonly(actionStartTick),
    lastActionResult: exposedLastActionResult,
    lastError,
    errorTick: readonly(errorTick),
    holdNotice: readonly(holdNotice),
    isLoadingChoices,
    pendingFollowUp,
    // A server-pending follow-up is never in availableActions, so its absence there must not cancel it.
    pendingOnServer: readonly(pendingOnServer),
    stepOutstanding: computed(stepOutstanding),
    heldFollowUp: heldFollowUpOffer,
    resumeFollowUp,
    currentChoices,
    startCandidates,

    execute,
    start,
    fill,
    skip,
    clear,
    canClear,
    cancel,

    currentPickDraft,
    setPickDraft,
    actionQuote,
    quotePending,
    quoteError,
    awaitingConfirmation,
    confirmDisabledReason,
    confirm,
    actionMenuPath,
    actionMenuAway,
    subjects: sharedSelection.subjects,
    selection: sharedSelection.selection,
    select: sharedSelection.select,
    bindSubjectSelection: sharedSelection.bindSubjectSelection,

    multiSelectDraft,
    toggleMultiSelect,
    confirmMultiSelect,
    isMultiSelectSelected,

    appendListEntry,
    removeListEntry,

    getChoices,
    getValidElements,
    getActionMetadata,

    actionSnapshot,
    getCollectedPick,

    onBeforeAutoExecute,
    onAfterAutoExecute,

    animationsPending,
    showActionPanel,
  };
}
