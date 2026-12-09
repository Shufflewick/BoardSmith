<script setup lang="ts">
import { ref, computed, watch, inject, nextTick, useId, onMounted, onBeforeUnmount } from 'vue';
import { tryUseBoardInteraction } from '../../composables/useBoardInteraction';
import { useAnimationEvents } from '../../composables/useAnimationEvents.js';
import { availableActionMetadata, choiceBoardTarget, choiceCopies as choiceCopiesOf, editorRuleRefusal, formatActionName, getDisplayFromValue, labelOfPick, multiSelectFullReason, orderedChoiceFullReason, orderedListFullReason, refsHighlight, resolvePickCounts, sendsOnLastTick, snapshotMetadata } from '../../composables/actionControllerHelpers.js';
import { createActionMutators } from '../../composables/actionMutators.js';
import { escapeRegExp } from '../../../utils/regexp.js';
import { handleEscape } from '../../utils/escape.js';
import { getFocusable } from '../../composables/useFocusTrap.js';
import type {
  UseActionControllerReturn,
  EnrichedPickMetadata,
  EnrichedActionMetadata,
  ChoiceWithRefs,
  EnrichedValidElement,
} from '../../composables/useActionController';
import DoneButton from './DoneButton.vue';
import SkipButton from './SkipButton.vue';
import {
  splitAnchoredChoices,
  shouldDeferElementPickToBoard,
  shouldDeferChoicePickToBoard,
  textLengthHint,
  numberRangeHint,
} from './action-panel-helpers.js';
import {
  actionCount,
  buildActionMenu,
  drawnAs,
  drawnLevelAt,
  levelHolding,
  levelShowing,
  menuLevelAt,
  resolveMenuPath,
  type ActionMenuGroup,
} from './action-menu.js';
import { ordinaryMenuItems, selectionMenuItems, type FoldedVerb, type PanelMenuItem } from './subject-menu.js';
import { sameThing, thingMark } from '../../composables/sharedSelection.js';
import type { SubjectEntry } from '../../../engine/action/subject-index.js';
import type { SubjectRef } from '../../../types/protocol.js';
import { choiceValueKey } from '../../../engine/action/choice-matching.js';
import ActionHelpPopover from '../helpers/ActionHelpPopover.vue';
import MenuGroupButton from './MenuGroupButton.vue';
import type { HistoryMessage } from '../GameHistory.vue';
import { vDisabledReason, isDisabled, type DisabledReason } from '../../directives/vDisabledReason.js';
import { isKeyboardModality, trackInputModality } from '../../composables/useDisabledReasonTooltip.js';
import { GAME_CONTEXT_KEYS } from '../../composables/useGameContext.js';

// Both shells publish the whole controller; the key's type is the board's, which lacks the execute a no-pick action needs.
const _actionController = inject(GAME_CONTEXT_KEYS.actionController, undefined) as UseActionControllerReturn | undefined;
if (!_actionController) {
  throw new Error('ActionPanel requires actionController to be provided via inject. Use inside GameShell.');
}
const actionController = _actionController;

const turnDeadline = inject(GAME_CONTEXT_KEYS.turnDeadline, undefined);
const turnDeadlineText = computed((): string | null => {
  const deadline = turnDeadline?.value;
  if (!deadline) return null;
  if (deadline.remainingMs === 0) return 'Time is up. Waiting for the server\u2026';
  if (deadline.watchRemainingMs > 0) {
    return `Watching: ${clockText(deadline.watchRemainingMs)}, then ${clockText(deadline.remainingMs - deadline.watchRemainingMs)} to act`;
  }
  if (props.formatTurnDeadline) return props.formatTurnDeadline(deadline.remainingMs);
  return `Time left: ${clockText(deadline.remainingMs)}`;
});

function clockText(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  const ss = String(seconds % 60).padStart(2, '0');
  if (seconds < 3600) return `${Math.floor(seconds / 60)}:${ss}`;
  return `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${ss}`;
}

/** A pick/choice the player must make */
export type Pick = EnrichedPickMetadata;
/** A seat the panel names in "waiting for ..." during a simultaneous step. */
export interface AwaitingPlayer { seat: number; name: string; color?: string }

const ACTIONS_PENDING_TEXT = 'Working out what you can do here\u2026';

const props = defineProps<{
  availableActions: string[];
  actionMetadata?: Record<string, EnrichedActionMetadata>;
  isMyTurn: boolean;
  /**
   * The viewer's own `completed` flag for the current simultaneous step
   * (`flowState.awaitingPlayers[playerSeat].completed`; false or undefined outside one).
   * Once true, the panel refuses to submit again, even if `isMyTurn` is stale.
   */
  completed?: boolean;
  canUndo?: boolean;
  /**
   * Game messages to display while waiting: each a bare string or a `{ text }` record, as the log
   * renders them.
   */
  messages?: HistoryMessage[];
  /** Name of the player whose turn it is */
  currentPlayerName?: string;
  /** Color of the player whose turn it is */
  currentPlayerColor?: string;
  /** Players currently awaiting action during simultaneous steps */
  awaitingPlayers?: AwaitingPlayer[];
  /** Whether the panel shows each action's help text (the player's "Show action help" preference). */
  isActionHelpVisible?: boolean;
  /** Per-action disabled reasons from PlayerGameState.disabledActions */
  disabledActions?: Record<string, string>;
  /**
   * Whether the offered set has not arrived yet.
   *
   * A table never sets this: its actions arrive with the state they are about, so an
   * empty list there means "you may do nothing". A resident world sends its verbs on a
   * later frame than the projection, so between the two an empty list means "not told yet".
   *
   * Absent and `false` both mean the list on screen is the whole answer.
   */
  actionsPending?: boolean;
  /**
   * True while the shell's BoardErrorBoundary shows its message in place of the
   * board: there is no board to choose on, so the panel hands no pick to it.
   * Optional because games mount the panel in their own tests; both shells always pass it.
   */
  boardFailed?: boolean;
  /**
   * Writes the countdown line from the time left on the host's clock. Absent, the panel writes
   * "Time left: M:SS", or "H:MM:SS" from an hour up. At zero the panel always says it is waiting
   * for the server, because the host closes the step, and while the turn opens on watch time it
   * writes how long the watching lasts and the time to act after it.
   */
  formatTurnDeadline?: (remainingMs: number) => string;
}>();

const emit = defineEmits<{
  (e: 'undo'): void;
}>();

const latestMessage = computed(() => {
  if (!props.messages?.length) return null;
  const last = props.messages[props.messages.length - 1];
  return typeof last === 'string' ? last : last.text;
});

const boardInteraction = tryUseBoardInteraction();

const animationEvents = useAnimationEvents();

const animationsPending = computed(() => actionController.animationsPending.value);
const showActionPanel = computed(() => actionController.showActionPanel.value);

const currentAction = actionController.currentAction;
// A pick step out to the server is a submission too, though it never sets isExecuting (#1595).
const isSubmitting = computed(() => actionController.isExecuting.value || actionController.stepOutstanding.value);
const isLoadingChoices = actionController.isLoadingChoices;

const multiSelectValues = computed<unknown[]>(
  () => actionController.multiSelectDraft.value?.values ?? []
);

const editorInputId = `bs-editor-${useId()}`;
// Separate ids, because some screen readers read an aria-describedby list naming a missing element as nothing at all.
const editorHintId = `${editorInputId}-hint`;
const editorCountId = `${editorInputId}-count`;
const editorErrorId = `${editorInputId}-error`;
const editorLabelId = `${editorInputId}-value-label`;

const currentArgs = computed(() => actionController.currentArgs.value);

// A pick the server holds stays open in the controller (cancelling it would reach the live game, #553), so only hide it here.
const isViewingHistory = inject(GAME_CONTEXT_KEYS.isViewingHistory, undefined);
const viewingHistory = computed(() => isViewingHistory?.value ?? false);
const shownAction = computed(() => (viewingHistory.value ? null : currentAction.value));

const heldFollowUp = computed(() => actionController.heldFollowUp.value);
const heldFollowUpButton = computed(() => {
  const offer = heldFollowUp.value;
  if (!offer || viewingHistory.value || props.availableActions.includes(offer.action)) return undefined;
  return { action: offer.action, prompt: offer.metadata?.prompt || formatActionName(offer.action) };
});

const actionsWithMetadata = computed(() => availableActionMetadata(props.availableActions, props.actionMetadata));

const disabledReasonOf = (name: string) => props.disabledActions?.[name];

const subjects = computed(() => actionController.subjects.value);
const menuAway = actionController.actionMenuAway;
const shownThing = computed(() => (menuAway.value ? null : actionController.selection.value));
const selectionMark = computed(() => (actionController.selection.value ? thingMark(actionController.selection.value) : undefined));
const metadataOf = (name: string) => actionsWithMetadata.value.find((a) => a.name === name);
const thingMenu = computed(() => shownThing.value
  ? selectionMenuItems(shownThing.value, subjects.value, metadataOf, disabledReasonOf)
  : { items: [], folded: [] });

const ordinaryMenu = computed(() => buildActionMenu(ordinaryMenuItems(actionsWithMetadata.value.filter((a) => !disabledReasonOf(a.name)), subjects.value, true)));
const selectionMenu = computed(() => buildActionMenu(thingMenu.value.items));
const actionMenu = computed(() => (shownThing.value ? selectionMenu.value : ordinaryMenu.value));
const offeredMenu = computed(() => (shownThing.value
  ? selectionMenu.value
  : buildActionMenu(ordinaryMenuItems(actionsWithMetadata.value, subjects.value, false))));
const shownMenuKey = computed(() => (shownThing.value ? `thing\u0000${shownThing.value.type}\u0000${shownThing.value.key}` : 'menu'));

// The controller's ref, not local: a collapse unmounts the panel and lost the player's place in the menu (#235).
const openPath = actionController.actionMenuPath;

const promotable = (action: PanelMenuItem) => !action.destructive;

const menuLevel = computed(() => drawnLevelAt(actionMenu.value, openPath.value, promotable));
const menuNodes = computed(() => menuLevel.value.nodes.map((node) => drawnAs(node, promotable)));
const backPath = computed(() => {
  const path = menuLevel.value.group?.path ?? [];
  return path.length === 0 ? path : levelShowing(actionMenu.value, path.slice(0, -1), [], promotable);
});

const menuBreadcrumb = computed(() => [
  ...(shownThing.value ? [shownThing.value.type, shownThing.value.label] : []),
  ...(menuLevel.value.group?.path ?? []),
].join(' / '));

function backLabelFor(path: readonly string[], top: string): string {
  return path.length > 1 ? `Back to ${path[path.length - 2]}` : `Back to ${top}`;
}

const backLabel = computed(() => {
  const thing = shownThing.value;
  if (thing && !menuLevel.value.group) return `Back to ${thing.within ? thingLabel(thing.within) : thing.type}`;
  return `Back to ${drawnLevelAt(actionMenu.value, backPath.value, promotable).group?.label ?? (thing?.label ?? 'all actions')}`;
});

const thingLabel = (ref: SubjectRef) => subjects.value.things.find((thing) => sameThing(thing, ref))?.label ?? ref.key;

const foldedActions = computed<FoldedVerb[]>(() => {
  const standing = menuLevel.value.group?.path ?? [];
  const here = levelShowing(actionMenu.value, standing, standing, promotable).join('\u0000');
  const atHere = (group: readonly string[] | undefined) => levelShowing(actionMenu.value, group ?? [], standing, promotable).join('\u0000') === here;
  if (shownThing.value) return thingMenu.value.folded.filter((verb) => atHere(verb.group));
  return actionsWithMetadata.value.flatMap((a) => {
    const reason = disabledReasonOf(a.name);
    return reason && atHere(a.group) ? [{ ...a, reason }] : [];
  });
});
const foldOpen = ref(false);
const foldListId = `bs-unavailable-${useId()}`;
watch(menuBreadcrumb, () => { foldOpen.value = false; });

const menuAnnouncement = ref('');

function groupContents(group: ActionMenuGroup<PanelMenuItem>): string {
  const count = actionCount(group);
  return `submenu, ${count} ${count === 1 ? 'action' : 'actions'}`;
}

const MENU_BUTTONS = '[data-bs-action], [data-bs-action-group], [data-bs-thing], [data-bs-unavailable-toggle]';

function groupButton(root: HTMLElement, label: string, attribute: string): HTMLElement | null {
  for (const candidate of root.querySelectorAll<HTMLElement>(`[${attribute}]`)) {
    if (candidate.getAttribute(attribute) === label) return candidate;
  }
  return null;
}

function enterGroup(group: ActionMenuGroup<PanelMenuItem>): void {
  menuAnnouncement.value = '';
  openPath.value = group.path;
  void focusIntoLevel();
}

function leaveGroup(): void {
  const path = menuLevel.value.group?.path;
  if (!path || path.length === 0) {
    leaveThing();
    return;
  }
  const target = backPath.value;
  const way = menuLevelAt(actionMenu.value, target).nodes.find((node) => node.kind === 'group' && node.label === path[target.length])!;
  const drawn = drawnAs(way, promotable);
  menuAnnouncement.value = '';
  openPath.value = target;
  void (drawn.kind === 'group' ? restoreFocusToGroup(drawn.path.join(' / '), 'data-bs-group-path') : restoreFocusToGroup(drawn.item.name, 'data-bs-action'));
}

async function focusIntoLevel(buttons = MENU_BUTTONS): Promise<void> {
  await nextTick();
  const root = panelRoot.value;
  if (!root?.isConnected) return;
  placeFocus(firstOperableOf(root.querySelectorAll<HTMLElement>(buttons)));
}

async function restoreFocusToGroup(label: string, attribute = 'data-bs-action-group', buttons = MENU_BUTTONS): Promise<void> {
  await nextTick();
  const root = panelRoot.value;
  if (!root?.isConnected) return;
  const button = groupButton(root, label, attribute)
    ?? firstOperableOf(root.querySelectorAll<HTMLElement>(buttons));
  placeFocus(button);
}

function onPanelKeydown(event: KeyboardEvent): void {
  if (currentAction.value) return;
  if (!menuLevel.value.group && !shownThing.value) return;
  handleEscape(event, leaveGroup);
}

const levelOf = (thing: SubjectEntry) => [thing.type, ...(thing.category ?? [])];

function pressThing(thing: SubjectEntry): void {
  menuAnnouncement.value = '';
  actionController.select(thing);
  menuAway.value = false;
  void focusIntoLevel();
}

function leaveThing(): void {
  const leaving = shownThing.value;
  if (!leaving) return;
  menuAnnouncement.value = '';
  actionController.select(leaving.within ?? null);
  if (sameThing(actionController.selection.value, leaving)) {
    menuAway.value = true;
    openPath.value = levelOf(leaving);
  }
  void focusIntoLevel();
}

watch(() => actionController.selection.value, (now, was) => {
  if (sameThing(now, was)) return;
  menuAway.value = false;
  openPath.value = now || !was ? [] : levelOf(was);
});

watch(() => actionController.actionStartTick.value, () => {
  const name = currentAction.value;
  if (!name || menuNodes.value.some((node) => node.kind === 'item' && node.item.name === name)) return;
  const isIt = (item: PanelMenuItem) => item.name === name;
  const onThing = actionController.selection.value ? levelHolding(selectionMenu.value, isIt) : undefined;
  if (onThing) {
    menuAway.value = false;
    openPath.value = levelShowing(selectionMenu.value, onThing, [], promotable);
    return;
  }
  const elsewhere = levelHolding(ordinaryMenu.value, isIt);
  if (!elsewhere) return;
  menuAway.value = actionController.selection.value !== null;
  openPath.value = levelShowing(ordinaryMenu.value, elsewhere, [], promotable);
});

// An empty offer is not a group going away: offers arrive a frame after state, so truncating then lost the level (#253).
watch([actionMenu, shownMenuKey], (_, [, wasKey]) => {
  if (actionsWithMetadata.value.length === 0 || shownMenuKey.value !== wasKey) return;
  const kept = resolveMenuPath(offeredMenu.value, openPath.value);
  const shown = resolveMenuPath(actionMenu.value, kept);
  if (shown.length === openPath.value.length) return;
  const lost = openPath.value[shown.length];
  openPath.value = kept;
  const showing = shown.length === 0 ? 'all actions' : shown[shown.length - 1];
  menuAnnouncement.value = kept.length > shown.length
    ? `${lost} has nothing available yet. Showing ${showing}.`
    : `${lost} is no longer available. Showing ${showing}.`;
});

// A followUp action may not be in availableActions, so the controller's snapshot is checked first.
const currentActionMeta = computed(() => {
  if (!currentAction.value) return null;
  return snapshotMetadata(currentAction.value, actionController.actionSnapshot?.value)
    ?? actionsWithMetadata.value.find(a => a.name === currentAction.value) ?? null;
});

const currentPick = computed(() => actionController.currentPick.value);

// In the controller because a collapse unmounts this panel and lost what the player typed (#235).
const numberInputValue = computed<number | null>({
  get: () => {
    const draft = actionController.currentPickDraft.value;
    return typeof draft === 'number' ? draft : null;
  },
  // An emptied number field gives back '' and a half-typed one NaN; neither is a number the player entered.
  set: (value) => actionController.setPickDraft(
    typeof value === 'number' && !Number.isNaN(value) ? value : null,
  ),
});
const textInputValue = computed<string>({
  get: () => {
    const draft = actionController.currentPickDraft.value;
    return typeof draft === 'string' ? draft : '';
  },
  set: (value) => actionController.setPickDraft(value === '' ? null : value),
});
const quotesDraft = computed(() => currentActionMeta.value?.quote === true);
const quoteLines = computed(() => actionController.actionQuote.value);
const quoteError = computed(() => actionController.quoteError.value);
const awaitingConfirmation = computed(() => actionController.awaitingConfirmation.value);
const confirmDisabledReason = computed(() => actionController.confirmDisabledReason.value);

function confirmDraft(): void {
  void actionController.confirm();
}

const editorInputError = ref<string | null>(null);
const editorErrorEl = ref<HTMLElement | null>(null);

watch(() => actionController.currentPickDraft.value, () => {
  editorInputError.value = null;
});

watch(
  () => `${currentAction.value ?? ''}/${currentPick.value?.name ?? ''}`,
  () => {
    editorInputError.value = null;
  },
);

const editorHint = computed(() => {
  const pick = currentPick.value;
  if (!pick) return undefined;
  if (pick.type === 'number') return numberRangeHint(pick);
  if (pick.type !== 'text') return undefined;
  return pick.multiline
    ? textLengthHint({ minLength: pick.minLength })
    : textLengthHint(pick);
});

const numberValueLabel = computed((): string | undefined => {
  const pick = currentPick.value;
  if (pick?.type !== 'number' || !pick.valueLabels) return undefined;
  const value = numberInputValue.value;
  if (value === null) return undefined;
  return pick.valueLabels[String(value)];
});

const textCharCount = computed(() => {
  const max = currentPick.value?.maxLength;
  const written = textInputValue.value.length;
  return max === undefined
    ? `${written} characters`
    : `${written} of ${max} characters`;
});

const textLimitAnnouncement = computed(() => {
  const max = currentPick.value?.maxLength;
  if (max === undefined || textInputValue.value.length < max) return '';
  return `You have reached the ${max} character limit.`;
});

const editorDescribedBy = computed(() => {
  const pick = currentPick.value;
  const ids: string[] = [];
  if (editorHint.value) ids.push(editorHintId);
  if (pick?.type === 'text' && pick.multiline) ids.push(editorCountId);
  if (numberValueLabel.value) ids.push(editorLabelId);
  if (editorInputError.value) ids.push(editorErrorId);
  return ids.length ? ids.join(' ') : undefined;
});

const editorWrapperClass = computed(() => {
  if (currentPick.value?.type !== 'text') return 'number-input';
  return editorGrowth.value === 'box' ? ['text-input', 'text-input-multiline'] : 'text-input';
});

const editorGrowth = computed(() => {
  const pick = currentPick.value;
  return pick?.type === 'text' && pick.multiline ? 'box' : 'field';
});

const editorFieldAttrs = computed(() => ({
  id: editorInputId,
  'aria-describedby': editorDescribedBy.value,
  'aria-invalid': editorInputError.value ? ('true' as const) : undefined,
}));

const panelRoot = ref<HTMLElement | null>(null);

const stepIdentity = computed(() => {
  const action = currentAction.value ?? '(idle)';
  const pick = currentPick.value?.name ?? '(none)';
  return `${action}/${pick}`;
});

function focusIsStranded(): boolean {
  const active = document.activeElement;
  return !active || active === document.body || !active.isConnected;
}

function firstOperableOf(candidates: Iterable<HTMLElement>): HTMLElement | null {
  for (const candidate of candidates) {
    if (candidate.hasAttribute('disabled')) continue;
    if (candidate.getAttribute('aria-disabled') === 'true') continue;
    return candidate;
  }
  for (const candidate of candidates) {
    if (!candidate.hasAttribute('disabled')) return candidate;
  }
  return null;
}

function focusTargetFor(root: HTMLElement): HTMLElement | null {
  const selection = root.querySelector<HTMLElement>('.selection-input');
  if (selection) return firstOperableOf(getFocusable(selection)) ?? firstOperableOf(getFocusable(root));
  const menu = firstOperableOf(root.querySelectorAll<HTMLElement>(MENU_BUTTONS));
  return menu ?? firstOperableOf(getFocusable(root));
}

watch([stepIdentity, () => props.availableActions.join(','), actionMenu, isLoadingChoices, showActionPanel], async () => {
  await nextTick();
  repairStrandedFocus();
});

// An iframe without focus has it on its body by definition, so the repair waits for window focus rather than steal it (#649).
let repairPutOff = false;

function repairStrandedFocus(): void {
  if (!focusIsStranded() || isLoadingChoices.value) return;
  if (!document.hasFocus()) {
    repairPutOff = true;
    return;
  }
  const root = panelRoot.value;
  if (!root || !root.isConnected) return;
  const target = focusTargetFor(root);
  placeFocus(target);
}

function repairPutOffFocus(): void {
  if (!repairPutOff) return;
  repairPutOff = false;
  repairStrandedFocus();
}

// A press places focus itself; repairing under it scrolled the bar away from the pressed button (#1473).
function dropPutOffRepair(): void {
  repairPutOff = false;
}

onMounted(() => {
  trackInputModality(document);
  document.addEventListener('pointerdown', onDocumentPointerdown, true);
  window.addEventListener('focus', repairPutOffFocus);
  window.addEventListener('pointerdown', dropPutOffRepair, true);
});
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerdown, true);
  window.removeEventListener('focus', repairPutOffFocus);
  window.removeEventListener('pointerdown', dropPutOffRepair, true);
});


const currentPickCounts = computed(() =>
  resolvePickCounts(
    currentPick.value,
    actionController.actionSnapshot.value?.pickSnapshots,
  )
);

const currentMultiSelect = computed(() => currentPickCounts.value.multiSelect);

const currentOrderedList = computed(() => currentPickCounts.value.orderedList);

const orderedListEntries = computed<unknown[]>(() =>
  currentOrderedList.value ? multiSelectValues.value : []
);

const orderedEntriesList = ref<HTMLElement | null>(null);

const orderedChoiceRow = ref<HTMLElement | null>(null);

const displayableArgs = computed(() => {
  const result: Record<string, unknown> = {};
  const currentSelName = currentPick.value?.name;
  const isMultiSelectActive = currentMultiSelect.value !== undefined;

  for (const [key, value] of Object.entries(currentArgs.value)) {
    if (isMultiSelectActive && key === currentSelName) continue;

    if (Array.isArray(value) && value.length === 0) continue;

    if (value === null) continue;

    result[key] = value;
  }
  return result;
});

const offeredChoices = actionController.currentChoices;
const offeredElements = actionController.validElements;

const _splitChoices = computed(() =>
  ((currentMultiSelect.value || currentOrderedList.value) && !deferPickToBoard.value) || pickCategories.value
    ? { primary: offeredChoices.value, anchored: [] }
    : splitAnchoredChoices(offeredChoices.value, currentPick.value?.type));

const filteredChoices = computed(() => _splitChoices.value.primary);
const choiceCopies = computed(() => choiceCopiesOf(filteredChoices.value));
const isDependentChoicePick = computed(() =>
  !!(currentPick.value?.filterBy || currentPick.value?.dependsOn));

const anchoredChoices = computed(() => _splitChoices.value.anchored);

const deferPickToBoard = computed(() => {
  if (props.boardFailed || !boardInteraction) return false;
  if (pickCategories.value) return false;
  const pick = currentPick.value;
  if (!pick) return false;
  const offered = boardInteraction.isPickSurface(pick.name) ? () => true : boardInteraction.isOffered;
  if (pick.type === 'choice') return shouldDeferChoicePickToBoard(offeredChoices.value, offered);
  return shouldDeferElementPickToBoard(pick.type, offeredElements.value, offered);
});

const choicePath = ref<readonly string[]>([]);
watch([currentAction, () => currentPick.value?.name], () => {
  choicePath.value = [];
  armedKey.value = null;
});

const choiceLevel = computed(() => menuLevelAt(buildActionMenu(filteredChoices.value), choicePath.value));
const elementLevel = computed(() => menuLevelAt(buildActionMenu(offeredElements.value), choicePath.value));

const pickCategories = computed(() => {
  const type = currentPick.value?.type;
  if (type === 'element') return offeredElements.value.some((element) => element.group);
  return type === 'choice' && offeredChoices.value.some((choice) => choice.group);
});

const openCategory = computed(() =>
  (currentPick.value?.type === 'element' ? elementLevel : choiceLevel).value.group);

const categoryBackLabel = computed(() => backLabelFor(openCategory.value?.path ?? [], 'all options'));

function enterCategory(group: { path: readonly string[] }): void {
  choicePath.value = group.path;
  void focusIntoLevel('.selection-input .choice-btn');
}

function leaveCategory(): void {
  const path = openCategory.value?.path;
  if (!path) return;
  choicePath.value = path.slice(0, -1);
  void restoreFocusToGroup(path[path.length - 1]!, 'data-bs-choice-group', '.selection-input .choice-btn');
}

function categoryButton(group: { label: string; children: readonly unknown[] }) {
  const count = group.children.length;
  return {
    class: 'choice-btn choice-group-btn',
    level: { kind: 'category' } as const,
    label: group.label,
    contents: `category, ${count} ${count === 1 ? 'option' : 'options'}`,
  };
}

const choiceListGrowth = computed(() => {
  const candidates = currentPick.value?.type === 'choice' ? offeredChoices.value : offeredElements.value;
  const drawn = candidates.some((candidate) => (candidate.refs ?? []).some(({ ref }) => boardInteraction?.isDrawn(ref)));
  return drawn ? undefined : 'choices';
});

const boardCandidateCount = computed(() =>
  currentPick.value?.type === 'choice' ? offeredChoices.value.length : offeredElements.value.length,
);

const boardHandoffLabel = computed(() =>
  `Choose on the board — ${boardCandidateCount.value} options. Use the arrow keys to move between them and Enter to choose.`,
);

const skipLabel = computed((): string | null => {
  const optional = currentPick.value?.optional;
  if (!optional) return null;
  return typeof optional === 'string' ? optional : 'Skip';
});

function skipOptionalSelection() {
  if (!currentPick.value || !currentPick.value.optional) return;
  actionController.skip(currentPick.value.name);
}

// A game's validate is not checked here: it closes over game state that never reaches a client, so the server decides.
function editorValueRefusal(): string | null {
  const pick = currentPick.value;
  if (!pick) return null;
  const value = pick.type === 'number' ? numberInputValue.value : textInputValue.value;
  return value === null ? null : editorRuleRefusal(pick, value);
}

function submitEditorValue() {
  const pick = currentPick.value;
  if (!pick) return;

  const refusal = editorValueRefusal();
  if (refusal !== null) {
    editorInputError.value = refusal;
    void nextTick(() => editorErrorEl.value?.scrollIntoView({ block: 'nearest' }));
    return;
  }

  if (pick.type === 'number') {
    const val = numberInputValue.value;
    if (val === null) return;
    editorInputError.value = null;
    numberInputValue.value = null;
    setSelectionValue(pick.name, val);
    return;
  }

  if (pick.type === 'text') {
    const val = textInputValue.value;
    editorInputError.value = null;
    textInputValue.value = '';
    setSelectionValue(pick.name, val);
  }
}

function selectElement(elementId: number) {
  if (!currentPick.value || (currentPick.value.type !== 'element' && currentPick.value.type !== 'elements')) return;

  const selectionName = currentPick.value.name;

  const validElem = currentPick.value.validElements?.find((e: EnrichedValidElement) => e.id === elementId);
  const display = validElem?.display || String(elementId);

  setSelectionValue(selectionName, elementId, display);

  // Not boardInteraction.selectElement: its watch would fill the next selection with the same element.
}

function executeChoice(selectionName: string, choice: ChoiceWithRefs) {
  if (!currentAction.value) return;

  handleChoiceHover(choice);

  setSelectionValue(selectionName, choice.value, choice.display);
}

function handleElementHover(element: EnrichedValidElement): boolean {
  const highlightRef = (element.refs ?? []).find(r => r.role === 'highlight')?.ref;
  if (!boardInteraction || !highlightRef) return false;
  boardInteraction.setHoveredChoice({
    value: element.id,
    display: element.display || String(element.id),
    sourceRefs: [highlightRef],
    targetRefs: [],
  });
  return true;
}

function handleElementLeave() {
  if (boardInteraction) {
    boardInteraction.setHoveredChoice(null);
  }
}

function getSelectionDisplay(selectionName: string, value: unknown): string {
  const collected = actionController.getCollectedPick(selectionName);
  if (collected && !collected.skipped) {
    const sameValue = JSON.stringify(collected.value) === JSON.stringify(value);
    if (sameValue && collected.display) {
      return collected.display;
    }
  }

  return getDisplayFromValue(value);
}

function isMultiSelectValueSelected(value: unknown, copy?: number): boolean {
  return actionController.isMultiSelectSelected(currentPick.value?.name ?? '', value, copy);
}

async function dropListEntry(selectionName: string, index: number) {
  actionController.removeListEntry(selectionName, index);
  mutators.updateMultiSelectBoardHighlights();
  await nextTick();
  restoreFocusAfterRemoval(index);
}

function restoreFocusAfterRemoval(index: number): void {
  if (!focusIsStranded()) return;
  const removes = orderedEntriesList.value?.querySelectorAll<HTMLElement>('.ordered-list-remove');
  if (removes && removes.length > 0) {
    placeFocus(removes[Math.min(index, removes.length - 1)]);
    return;
  }
  placeFocus(firstOperableOf(
    orderedChoiceRow.value?.querySelectorAll<HTMLElement>('.ordered-list-add') ?? [],
  ));
}

function choiceSpokenName(choice: ChoiceWithRefs): string {
  // The square the board picks, not the source every destination of one piece shares (#1084).
  const notation = choiceBoardTarget(choice)?.notation;
  if (!notation) return choice.display;
  // A leading '-' is part of a coordinate, so "1,2" is not named by "-1,2".
  const named = new RegExp(`(?<![\\w-])${escapeRegExp(notation)}(?!\\w)`).test(choice.display);
  return named ? choice.display : `${choice.display} (${notation})`;
}

function orderedEntryDisplay(value: unknown): string {
  return labelOfPick(value, offeredChoices.value);
}

function countText(word: string, count: number, max: number | undefined): string {
  return max === undefined ? `${word}: ${count}` : `${word}: ${count}/${max}`;
}

function doneDisabledReason(verb: string, count: number, min = 0): DisabledReason {
  if (isSubmitting.value) return submissionInFlightReason.value;
  const short = min - count;
  return short > 0 ? `${verb} ${short} more to continue (at least ${min} required).` : false;
}

const orderedListCountDisplay = computed(() =>
  currentOrderedList.value ? countText('Added', orderedListEntries.value.length, currentOrderedList.value.max) : '',
);

function orderedListAddDisabledReason(choice: ChoiceWithRefs): DisabledReason {
  if (isDisabled(choice.disabled)) return choice.disabled;
  if (isSubmitting.value) return submissionInFlightReason.value;
  return orderedListFullReason(currentOrderedList.value?.max, orderedListEntries.value.length)
    ?? orderedChoiceFullReason(choice, orderedListEntries.value);
}

const orderedListDoneDisabledReason = computed<DisabledReason>(() =>
  currentOrderedList.value ? doneDisabledReason('Add', orderedListEntries.value.length, currentOrderedList.value.min) : false,
);

async function confirmMultiSelect(selectionName: string) {
  await actionController.confirmMultiSelect(selectionName);
  boardInteraction?.setHoveredChoice(null);
}

const showMultiSelectDoneButton = computed(() => !!currentMultiSelect.value && !sendsOnLastTick(currentMultiSelect.value));

const multiSelectCountDisplay = computed(() =>
  currentMultiSelect.value ? countText('Selected', multiSelectValues.value.length, currentMultiSelect.value.max) : '',
);

const mutators = createActionMutators(actionController, boardInteraction, {
  isViewingHistory: () => viewingHistory.value,
  isMyTurn: () => props.isMyTurn,
  isCompleted: () => !!props.completed,
  disabledReason: (name) => props.disabledActions?.[name],
  actionMetadata: (name) => actionsWithMetadata.value.find(a => a.name === name),
});

function cancelAction() {
  actionController.cancel();

  boardInteraction?.clear();
}

async function setSelectionValue(name: string, value: unknown, display?: string) {
  if (!(await mutators.setSelectionValue(name, value))) return;

  if (boardInteraction && display) {
    boardInteraction.setHoveredChoice({ value, display });
  }
}

function handleChoiceHover(choice: ChoiceWithRefs): boolean {
  boardInteraction?.setHoveredChoice({
    value: choice.value,
    display: choice.display,
    ...refsHighlight(choice.refs ?? []),
  });
  return !!boardInteraction && !!choice.refs?.length;
}

// A tap fires its mouse events in the same gesture as its click, so a first tap previews and a second commits (#1606).
let lastPointerType = '';
const armedKey = ref<string | null>(null);
let previewedByFocus = false;
let placingFocus = false;

function onDocumentPointerdown(event: PointerEvent): void {
  lastPointerType = event.pointerType;
  if (!(event.target as Element).closest?.('[data-bs-armed]')) armedKey.value = null;
}

function placeFocus(el: HTMLElement | null | undefined): void {
  placingFocus = true;
  try {
    el?.focus();
  } finally {
    placingFocus = false;
  }
}

function previewsInsteadOfCommitting(event: MouseEvent, key: string, preview: () => boolean): boolean {
  const firstTap = event.detail > 0 && lastPointerType === 'touch' && armedKey.value !== key;
  armedKey.value = firstTap && preview() ? key : null;
  return armedKey.value !== null;
}

// Only focus the player moved by keyboard: the panel puts focus back into itself after every redraw (#261).
function previewOnFocus(preview: () => boolean): void {
  if (!placingFocus && isKeyboardModality()) previewedByFocus = preview();
}

function clearOnBlur(clear: () => void): void {
  if (previewedByFocus) clear();
  previewedByFocus = false;
}

function handleChoiceLeave() {
  if (multiSelectValues.value.length > 0) {
    mutators.updateMultiSelectBoardHighlights();
    return;
  }
  boardInteraction?.setHoveredChoice(null);
}

const submissionInFlightReason = computed<DisabledReason>(() =>
  isSubmitting.value ? 'Finishing your last move — one moment.' : false
);

function multiSelectDisabledReason(own: DisabledReason, value: unknown, copy?: number): DisabledReason {
  if (isDisabled(own)) return own;
  if (isSubmitting.value) return submissionInFlightReason.value;
  return multiSelectFullReason(currentMultiSelect.value?.max, multiSelectValues.value.length, isMultiSelectValueSelected(value, copy));
}

const multiSelectDoneDisabledReason = computed<DisabledReason>(() =>
  currentMultiSelect.value ? doneDisabledReason('Pick', multiSelectValues.value.length, currentMultiSelect.value.min) : false,
);


</script>

<template>
  <!-- data-testid and the data-bs-* marks are read by scripts outside this repo (the smoke walk, #474, #1642). -->
  <div class="action-panel-root" data-testid="bs-action-panel" :data-bs-submitting="isSubmitting || undefined" :data-bs-selection="selectionMark">
  <div
    v-if="turnDeadlineText"
    class="turn-deadline"
    role="timer"
    data-testid="bs-turn-deadline"
  >{{ turnDeadlineText }}</div>

  <div v-if="animationsPending" class="action-panel-pending">
    <span class="pending-text">Playing animations...</span>
    <button class="skip-btn" @click="animationEvents?.skipAll()">Skip</button>
  </div>

  <div
    ref="panelRoot"
    class="action-panel"
    data-bs-panel
    v-else-if="showActionPanel"
    @keydown="onPanelKeydown"
  >
    <!-- Outside the keyed list on purpose: a live region created in the same tick as its text is not reliably announced. -->
    <span
      class="sr-only"
      role="status"
      aria-live="polite"
      data-bs-menu-announcement
    >{{ menuAnnouncement }}</span>

    <div
      v-if="!shownAction && actionsPending"
      class="action-panel-arriving"
      data-testid="bs-actions-pending"
      role="status"
    >{{ ACTIONS_PENDING_TEXT }}</div>

    <div v-else-if="!shownAction" class="action-buttons" data-bs-menu-level>
      <div v-if="heldFollowUpButton" class="action-btn-group">
        <button
          class="action-btn"
          data-bs-follow-up
          :data-bs-action="heldFollowUpButton.action"
          @click="mutators.startAction(heldFollowUpButton.action)"
        >
          {{ heldFollowUpButton.prompt }}
        </button>
      </div>
      <div v-if="menuLevel.group || shownThing" class="action-menu-header" :data-bs-thing-level="shownThing ? thingMark(shownThing) : undefined">
        <button
          class="action-btn menu-back-btn"
          data-bs-menu-back
          :aria-label="backLabel"
          @click="leaveGroup"
        >
          <span aria-hidden="true">&lsaquo;</span> Back
        </button>
        <span class="action-menu-label">{{ menuBreadcrumb }}</span>
      </div>
      <span class="menu-level-break" aria-hidden="true"></span>
      <div v-if="shownThing && menuNodes.length === 0" class="action-menu-label" role="status" data-bs-thing-empty>
        Nothing can be done with {{ shownThing.label }} right now.
      </div>
      <div
        v-for="node in menuNodes"
        :key="node.kind === 'group' ? `group:${node.path.join(' / ')}` : node.item.name"
        class="action-btn-group"
      >
        <MenuGroupButton
          v-if="node.kind === 'group'"
          class="action-btn action-group-btn"
          :level="{ kind: 'group', path: node.path }"
          :label="node.label"
          :contents="groupContents(node)"
          @click="enterGroup(node)"
        />
        <button
          v-else-if="node.item.thing"
          class="action-btn action-group-btn"
          :data-bs-thing="thingMark(node.item.thing)"
          @click="pressThing(node.item.thing)"
        >
          {{ node.item.thing.label }} <span aria-hidden="true">&rsaquo;</span>
        </button>
        <template v-else>
          <button
            class="action-btn"
            :class="{ destructive: node.item.destructive, 'with-help': isActionHelpVisible && node.item.help }"
            :data-bs-action="node.item.name"
            :data-bs-answers="node.item.answers"
            :data-bs-answers-type="node.item.selections.find((pick) => pick.name === node.item.answers)?.type"
            v-disabled-reason="submissionInFlightReason"
            @click="mutators.startAction(node.item.name, node.item.verbOf && { subject: node.item.verbOf })"
          >
            <span v-if="node.item.destructive" class="sr-only">Destructive action.</span>
            <span v-if="node.item.destructive" aria-hidden="true" class="action-destructive-mark">&#9888;</span>
            {{ node.item.prompt || formatActionName(node.item.name) }}
          </button>
          <ActionHelpPopover
            v-if="isActionHelpVisible && node.item.help"
            :action-name="node.item.name"
            :help-text="node.item.help"
            :trigger-label="node.item.prompt || formatActionName(node.item.name)"
          />
        </template>
      </div>
      <button
        v-if="canUndo"
        class="action-btn undo-btn"
        v-disabled-reason="submissionInFlightReason"
        @click="emit('undo')"
      >
        Undo
      </button>
      <template v-if="foldedActions.length > 0">
        <div class="action-btn-group">
          <button
            class="action-btn action-fold-btn"
            data-bs-unavailable-toggle
            :aria-expanded="foldOpen"
            :aria-controls="foldListId"
            @click="foldOpen = !foldOpen"
          >
            {{ foldedActions.length }} not available yet <span aria-hidden="true">{{ foldOpen ? '&#9652;' : '&#9662;' }}</span>
          </button>
        </div>
        <div v-show="foldOpen" :id="foldListId" class="action-fold-list" data-bs-unavailable-list role="group" aria-label="Not available yet">
          <div v-for="action in foldedActions" :key="action.name" class="action-btn-group">
            <button
              class="action-btn"
              :class="{ 'with-help': isActionHelpVisible && action.help }"
              :data-bs-action="action.name"
              data-bs-unavailable
              v-disabled-reason="action.reason"
            >
              {{ action.prompt || formatActionName(action.name) }}
              <span class="action-fold-reason" aria-hidden="true">{{ action.reason }}</span>
            </button>
            <ActionHelpPopover
              v-if="isActionHelpVisible && action.help"
              :action-name="action.name"
              :help-text="action.help"
              :trigger-label="action.prompt || formatActionName(action.name)"
            />
          </div>
        </div>
      </template>
    </div>

    <div v-else class="action-config" :data-bs-open-action="shownAction">
      <div class="config-context">
        <div class="config-header">
          <span class="config-title">{{ currentActionMeta?.prompt || formatActionName(shownAction) }}</span>
          <ActionHelpPopover
            v-if="isActionHelpVisible && currentActionMeta?.help"
            :action-name="shownAction"
            :help-text="currentActionMeta.help"
            :trigger-label="currentActionMeta.prompt || formatActionName(shownAction)"
          />
          <button class="cancel-btn" @click="cancelAction" aria-label="Cancel action">
            <span aria-hidden="true">✕</span>
          </button>
        </div>

        <div v-if="Object.keys(displayableArgs).length > 0" class="selected-values">
          <template v-for="(value, key) in displayableArgs" :key="key">
            <div class="selected-value from-board">
              <span class="value-display">{{ getSelectionDisplay(key as string, value) }}</span>
              <button
                v-if="actionController.canClear(key as string)"
                class="clear-selection-btn"
                @click="actionController.clear(key as string)"
                :aria-label="`Clear ${(key as string).replace(/([A-Z])/g, ' $1').trim().toLowerCase()}`"
              >
                <span aria-hidden="true">✕</span>
              </button>
            </div>
          </template>
        </div>
      </div>

      <div
        v-if="quotesDraft"
        class="action-quote"
        data-bs-quote
        role="status"
        aria-live="polite"
      >
        <template v-if="quoteLines">
          <span v-for="(line, i) in quoteLines" :key="i" class="quote-line">{{ line }}</span>
        </template>
        <span v-else-if="quoteError" class="quote-refusal">{{ quoteError }}</span>
        <span v-else class="quote-pending">Working out the price…</span>
      </div>

      <div v-if="currentPick" class="selection-input">
        <div v-if="openCategory" class="action-menu-header">
          <button class="action-btn menu-back-btn" data-bs-choice-back :aria-label="categoryBackLabel" @click="leaveCategory">
            <span aria-hidden="true">&lsaquo;</span> Back
          </button>
          <span class="action-menu-label">{{ openCategory.path.join(' / ') }}</span>
        </div>
        <template v-if="deferPickToBoard && !currentOrderedList">
          <div class="selection-prompt">
            {{ currentPick.prompt || `Select ${currentPick.elementClassName || currentPick.name}` }}
            <span v-if="currentMultiSelect" class="multi-select-count">{{ multiSelectCountDisplay }}</span>
            <span v-else-if="currentPick.optional" class="optional-label">(optional)</span>
          </div>
          <div class="choice-buttons board-handoff">
            <button
              class="choice-btn board-handoff-btn"
              :aria-label="boardHandoffLabel"
              @click="boardInteraction?.requestBoardFocus()"
            >
              Choose on the board ({{ boardCandidateCount }})
            </button>
            <DoneButton
              v-if="showMultiSelectDoneButton"
              :disabled-reason="multiSelectDoneDisabledReason"
              @click="confirmMultiSelect(currentPick.name)"
            />
            <SkipButton v-if="skipLabel" :label="skipLabel" @click="skipOptionalSelection" />
          </div>
        </template>

        <template v-else-if="(currentPick.type === 'element' || (currentPick.type === 'elements' && !currentMultiSelect)) && offeredElements.length">
          <div class="selection-prompt">
            {{ currentPick.prompt || (currentPick.type === 'element' ? `Select ${currentPick.elementClassName || 'element'}` : `Select ${currentPick.name}`) }}
            <span v-if="currentPick.optional" class="optional-label">(optional)</span>
          </div>
          <div class="choice-buttons element-selection" :data-bs-grows-panel="choiceListGrowth">
            <template v-for="node in elementLevel.nodes" :key="node.kind === 'group' ? `group:${node.label}` : node.item.id">
              <MenuGroupButton v-if="node.kind === 'group'" v-bind="categoryButton(node)" @click="enterCategory(node)" />
              <button
                v-else
                class="choice-btn element-btn"
                v-disabled-reason="node.item.disabled"
                :data-bs-armed="armedKey === String(node.item.id) || undefined"
                @click="previewsInsteadOfCommitting($event, String(node.item.id), () => handleElementHover(node.item)) || selectElement(node.item.id)"
                @mouseenter="handleElementHover(node.item)"
                @mouseleave="handleElementLeave"
                @focus="previewOnFocus(() => handleElementHover(node.item))"
                @blur="clearOnBlur(handleElementLeave)"
              >
                {{ node.item.display || node.item.id }}
              </button>
            </template>
            <SkipButton v-if="skipLabel" :label="skipLabel" @click="skipOptionalSelection" />
          </div>
        </template>

        <template v-else-if="currentPick.type === 'elements' && currentMultiSelect && (offeredElements.length || !isLoadingChoices)">
          <div class="selection-prompt">
            {{ currentPick.prompt || `Select ${currentPick.name}` }}
            <span class="multi-select-count">{{ multiSelectCountDisplay }}</span>
            <span v-if="currentPick.optional" class="optional-label">(optional)</span>
          </div>
          <div class="choice-buttons multi-select-choices" :data-bs-grows-panel="choiceListGrowth">
            <label
              v-for="element in offeredElements"
              :key="element.id"
              class="multi-select-choice"
              :class="{ selected: isMultiSelectValueSelected(element.id) }"
              v-disabled-reason="multiSelectDisabledReason(element.disabled, element.id)"
              @mouseenter="handleElementHover(element)"
              @mouseleave="handleElementLeave"
              @focusin="previewOnFocus(() => handleElementHover(element))"
              @focusout="clearOnBlur(handleElementLeave)"
            >
              <input
                type="checkbox"
                :checked="isMultiSelectValueSelected(element.id)"
                :aria-disabled="isDisabled(multiSelectDisabledReason(element.disabled, element.id)) || undefined"
                @click="mutators.toggleMultiSelectValue(currentPick.name, element.id)"
              />
              <span class="checkbox-label">{{ element.display || element.id }}</span>
            </label>
            <span v-if="offeredElements.length === 0" class="no-choices">
              No options available
            </span>
            <DoneButton
              v-if="showMultiSelectDoneButton"
              :disabled-reason="multiSelectDoneDisabledReason"
              @click="confirmMultiSelect(currentPick.name)"
            />
            <SkipButton v-if="skipLabel" :label="skipLabel" @click="skipOptionalSelection" />
          </div>
        </template>

        <template v-else-if="currentPick.type === 'choice' && currentOrderedList">
          <div class="selection-prompt">
            {{ currentPick.prompt || `Select ${currentPick.name}` }}
            <span class="multi-select-count ordered-list-count" aria-live="polite">
              {{ orderedListCountDisplay }}
            </span>
          </div>
          <ol
            v-if="orderedListEntries.length"
            ref="orderedEntriesList"
            class="ordered-list-entries"
            aria-label="Entries added so far, in order"
          >
            <li
              v-for="(entry, index) in orderedListEntries"
              :key="`${index}-${String(entry)}`"
              class="ordered-list-entry"
            >
              <span class="ordered-list-position">{{ index + 1 }}.</span>
              <span class="ordered-list-label">{{ orderedEntryDisplay(entry) }}</span>
              <button
                class="ordered-list-remove"
                :aria-label="`Remove entry ${index + 1}, ${orderedEntryDisplay(entry)}`"
                @click="dropListEntry(currentPick.name, index)"
              >
                <span aria-hidden="true">✕</span>
              </button>
            </li>
          </ol>
          <div ref="orderedChoiceRow" class="choice-buttons ordered-list-choices" :data-bs-grows-panel="choiceListGrowth">
            <button
              v-if="deferPickToBoard"
              class="choice-btn board-handoff-btn"
              :aria-label="boardHandoffLabel"
              @click="boardInteraction?.requestBoardFocus()"
            >
              Choose on the board ({{ boardCandidateCount }})
            </button>
            <template v-else>
              <button
                v-for="choice in filteredChoices"
                :key="choiceValueKey(choice.value)"
                class="choice-btn ordered-list-add"
                :aria-label="`Add ${choiceSpokenName(choice)}`"
                v-disabled-reason="orderedListAddDisabledReason(choice)"
                :aria-disabled="isDisabled(orderedListAddDisabledReason(choice)) || undefined"
                @click="mutators.appendListValue(currentPick.name, choice.value)"
                @mouseenter="handleChoiceHover(choice)"
                @mouseleave="handleChoiceLeave"
                @focus="previewOnFocus(() => handleChoiceHover(choice))"
                @blur="clearOnBlur(handleChoiceLeave)"
              >
                {{ choice.display }}
              </button>
            </template>
            <DoneButton
              :disabled-reason="orderedListDoneDisabledReason"
              @click="confirmMultiSelect(currentPick.name)"
            />
            <SkipButton v-if="skipLabel" :label="skipLabel" @click="skipOptionalSelection" />
          </div>
        </template>

        <template v-else-if="currentPick.type === 'choice' && currentMultiSelect">
          <div class="selection-prompt">
            {{ currentPick.prompt || `Select ${currentPick.name}` }}
            <span class="multi-select-count">{{ multiSelectCountDisplay }}</span>
            <span v-if="currentPick.optional" class="optional-label">(optional)</span>
          </div>
          <div class="choice-buttons multi-select-choices" :data-bs-grows-panel="choiceListGrowth">
            <label
              v-for="(choice, i) in filteredChoices"
              :key="`${choiceValueKey(choice.value)}#${choiceCopies[i]}`"
              class="multi-select-choice"
              :class="{ selected: isMultiSelectValueSelected(choice.value, choiceCopies[i]) }"
              v-disabled-reason="multiSelectDisabledReason(choice.disabled, choice.value, choiceCopies[i])"
              @mouseenter="handleChoiceHover(choice)"
              @mouseleave="handleChoiceLeave"
              @focusin="previewOnFocus(() => handleChoiceHover(choice))"
              @focusout="clearOnBlur(handleChoiceLeave)"
            >
              <input
                type="checkbox"
                :checked="isMultiSelectValueSelected(choice.value, choiceCopies[i])"
                :aria-label="choiceSpokenName(choice)"
                :aria-disabled="isDisabled(multiSelectDisabledReason(choice.disabled, choice.value, choiceCopies[i])) || undefined"
                @click="mutators.toggleMultiSelectValue(currentPick.name, choice.value, choiceCopies[i])"
              />
              <span class="checkbox-label">{{ choice.display }}</span>
            </label>
            <div v-if="filteredChoices.length === 0 && isLoadingChoices" class="loading-choices">
              Loading choices...
            </div>
            <span v-else-if="filteredChoices.length === 0" class="no-choices">
              No options available
            </span>
            <DoneButton
              v-if="showMultiSelectDoneButton"
              :disabled-reason="multiSelectDoneDisabledReason"
              @click="confirmMultiSelect(currentPick.name)"
            />
            <SkipButton v-if="skipLabel" :label="skipLabel" @click="skipOptionalSelection" />
          </div>
        </template>

        <template v-else-if="currentPick.type === 'choice'">
          <div class="selection-prompt">
            {{ currentPick.prompt || `Select ${currentPick.name}` }}
            <span v-if="currentPick.optional" class="optional-label">(optional)</span>
          </div>
          <div class="choice-buttons" :data-bs-pick="currentPick.name" :data-bs-grows-panel="choiceListGrowth">
            <template v-for="node in choiceLevel.nodes" :key="node.kind === 'group' ? `group:${node.label}` : choiceValueKey(node.item.value)">
              <MenuGroupButton v-if="node.kind === 'group'" v-bind="categoryButton(node)" @click="enterCategory(node)" />
              <button
                v-else
                class="choice-btn"
                :class="{ 'filtered-choice-btn': isDependentChoicePick }"
                v-disabled-reason="node.item.disabled"
                :data-bs-armed="armedKey === choiceValueKey(node.item.value) || undefined"
                @click="previewsInsteadOfCommitting($event, choiceValueKey(node.item.value), () => handleChoiceHover(node.item)) || (isDependentChoicePick ? executeChoice(currentPick.name, node.item) : setSelectionValue(currentPick.name, node.item.value, node.item.display))"
                @mouseenter="handleChoiceHover(node.item)"
                @mouseleave="handleChoiceLeave"
                @focus="previewOnFocus(() => handleChoiceHover(node.item))"
                @blur="clearOnBlur(handleChoiceLeave)"
              >
                {{ node.item.display }}
              </button>
            </template>
            <div v-if="filteredChoices.length === 0 && anchoredChoices.length === 0 && isLoadingChoices" class="loading-choices">
              Loading choices...
            </div>
            <span v-else-if="filteredChoices.length === 0 && anchoredChoices.length === 0 && !currentPick.optional" class="no-choices">
              No options available
            </span>
            <SkipButton v-if="skipLabel" :label="skipLabel" @click="skipOptionalSelection" />
          </div>
        </template>

        <div v-else-if="(currentPick.type === 'element' || currentPick.type === 'elements') && isLoadingChoices" class="loading-choices">
          Loading choices...
        </div>

        <div v-else-if="currentPick.type === 'element' || currentPick.type === 'elements'" class="element-instruction" :data-bs-grows-panel="choiceListGrowth">
          <span class="instruction-text">
            Click on a {{ currentPick.elementClassName || 'element' }} to select it
          </span>
          <span v-if="currentPick.optional" class="optional-label">(optional)</span>
          <SkipButton v-if="skipLabel" :label="skipLabel" @click="skipOptionalSelection" />
        </div>

        <div
          v-else-if="currentPick.type === 'number' || currentPick.type === 'text'"
          :class="editorWrapperClass"
          :data-bs-pick="currentPick.name"
          :data-bs-grows-panel="editorGrowth"
        >
          <label class="selection-prompt" :for="editorInputId">
            {{ currentPick.prompt || `Enter ${currentPick.name}` }}
            <span v-if="currentPick.optional" class="optional-label">(optional)</span>
          </label>
          <span v-if="editorHint" :id="editorHintId" class="input-hint">({{ editorHint }})</span>
          <div class="input-row">
            <input
              v-if="currentPick.type === 'number'"
              v-bind="editorFieldAttrs"
              type="number"
              v-model.number="numberInputValue"
              :min="currentPick.min"
              :max="currentPick.max"
              :step="currentPick.integer ? 1 : 'any'"
              @keyup.enter="submitEditorValue"
            />
            <!-- No Enter handler: in a box Enter starts a new line and the submit button is the only way out. -->
            <textarea
              v-else-if="currentPick.multiline"
              v-bind="editorFieldAttrs"
              v-model="textInputValue"
              :minlength="currentPick.minLength"
              :maxlength="currentPick.maxLength"
              rows="6"
            ></textarea>
            <!-- No HTML pattern: the browser compiles it under the v flag alone, so it can refuse what the server accepts (#890). -->
            <input
              v-else
              v-bind="editorFieldAttrs"
              type="text"
              v-model="textInputValue"
              :minlength="currentPick.minLength"
              :maxlength="currentPick.maxLength"
              @keyup.enter="submitEditorValue"
            />
            <span v-if="currentPick.multiline" :id="editorCountId" class="char-count">
              {{ textCharCount }}
            </span>
            <DoneButton @click="submitEditorValue" />
            <SkipButton v-if="skipLabel" :label="skipLabel" editor @click="skipOptionalSelection" />
          </div>
          <span v-if="numberValueLabel" :id="editorLabelId" class="value-label" role="status">
            {{ numberValueLabel }}
          </span>
          <span v-if="currentPick.multiline" class="sr-only" role="status">
            {{ textLimitAnnouncement }}
          </span>
          <p
            v-if="editorInputError"
            :id="editorErrorId"
            ref="editorErrorEl"
            class="selection-error"
            role="alert"
          >
            {{ editorInputError }}
          </p>
        </div>

        <!-- Never via triggerElementSelect: a destination's first notation ref is its source square, shared by every destination. -->
        <template v-if="anchoredChoices.length && !deferPickToBoard">
          <button
            v-for="choice in anchoredChoices"
            :key="choiceValueKey(choice.value)"
            class="choice-btn anchored-choice-btn"
            v-disabled-reason="choice.disabled"
            :aria-label="choiceSpokenName(choice)"
            :data-bs-armed="armedKey === choiceValueKey(choice.value) || undefined"
            @click="previewsInsteadOfCommitting($event, choiceValueKey(choice.value), () => handleChoiceHover(choice)) || executeChoice(currentPick.name, choice)"
            @mouseenter="handleChoiceHover(choice)"
            @mouseleave="handleChoiceLeave"
            @focus="previewOnFocus(() => handleChoiceHover(choice))"
            @blur="clearOnBlur(handleChoiceLeave)"
          >
            {{ choice.display }}
          </button>
        </template>
      </div>

      <div v-else-if="awaitingConfirmation" class="action-review">
        <button
          class="choice-btn confirm-btn"
          data-bs-confirm
          v-disabled-reason="confirmDisabledReason ?? undefined"
          @click="confirmDraft"
        >
          Confirm
        </button>
      </div>
    </div>
  </div>

  <div v-else class="waiting-message">
    <template v-if="awaitingPlayers?.length">
      <template v-for="(p, i) in awaitingPlayers" :key="p.seat">
        <span class="awaiting-seat" :style="p.color ? { color: p.color } : undefined">{{ p.name }}</span><template v-if="i < awaitingPlayers.length - 1">, </template>
      </template><template v-if="latestMessage">: {{ latestMessage }}</template>
      <template v-else>: Waiting...</template>
    </template>
    <template v-else-if="latestMessage">
      <span v-if="currentPlayerName" class="player-name-prefix" :style="currentPlayerColor ? { color: currentPlayerColor } : undefined">{{ currentPlayerName }}:</span>
      {{ latestMessage }}
    </template>
    <template v-else>
      It is <span v-if="currentPlayerName" :style="currentPlayerColor ? { color: currentPlayerColor } : undefined">{{ currentPlayerName }}</span><span v-else>the other player</span>'s turn
    </template>
    <button
      v-if="canUndo"
      class="action-btn undo-btn"
      v-disabled-reason="submissionInFlightReason"
      @click="emit('undo')"
    >
      Undo
    </button>
  </div>
  </div>
</template>

<style scoped src="../sr-only.css"></style>

<style scoped>
/* Browsers do not let a button inherit the page's font, so it would draw in the user agent's (#1511). */
button {
  font-family: inherit;
}

.action-panel {
  display: contents;
}

.action-buttons {
  display: contents;
}

.action-btn-group {
  display: inline-flex;
  align-items: stretch;
  position: relative;
}

/* A button cannot hold a button, so the "?" is a sibling drawn inside its action's outline (#1898). */
.action-btn-group > :deep(.action-help-btn) {
  position: absolute;
  top: 50%;
  inset-inline-end: 6px;
  transform: translateY(-50%);
  border-radius: var(--bsg-r-sm);
}

/* Inset, so the focus ring stays inside the outline too. */
.action-btn-group > :deep(.action-help-btn:focus-visible) {
  box-shadow: inset 0 0 0 2px currentColor;
}

.action-btn-group > :deep(.action-help-btn[aria-expanded='true']) {
  background: color-mix(in srgb, currentColor 20%, transparent);
}

@media (hover: hover) {
  .action-btn-group > :deep(.action-help-btn:hover) {
    background: color-mix(in srgb, currentColor 20%, transparent);
  }
}

/* In its action's ink, outranking the popover's own hover and open colours, which vanish on the plate. */
.action-btn-group > .action-btn ~ :deep(.action-help-btn) {
  color: var(--bsg-accent-ink);
}

.action-btn-group > .action-btn.destructive ~ :deep(.action-help-btn) {
  color: var(--bsg-destructive-ink);
}

.action-btn-group > .action-btn[aria-disabled='true'] ~ :deep(.action-help-btn) {
  color: var(--bsg-disabled-ink);
}

.action-btn {
  min-height: var(--bsg-panel-row);
  padding: 10px 20px;
  background: var(--bsg-accent);
  color: var(--bsg-accent-ink);
  border: none;
  border-radius: 8px;
  font-size: 0.95rem;
  font-weight: bold;
  cursor: pointer;
  box-shadow: var(--bsg-shadow-sm);
  transition: all 0.2s;
}

@media (hover: hover) {
  .action-btn:hover:not([aria-disabled='true']) {
    transform: translateY(-1px);
    box-shadow: var(--bsg-shadow);
  }
}

.action-btn.destructive {
  background: var(--bsg-destructive-surface);
  color: var(--bsg-destructive-ink);
  outline: 2px solid var(--bsg-destructive-ink);
  outline-offset: -5px;
}

.action-destructive-mark {
  margin-right: 6px;
  font-size: 1.05em;
  line-height: 1;
}

.action-btn[aria-disabled='true'] {
  background: var(--bsg-disabled-surface);
  color: var(--bsg-disabled-ink);
  box-shadow: none;
  cursor: not-allowed;
}

.undo-btn {
  background: var(--bsg-surface-2);
  border: 1px solid var(--bsg-line-2);
  color: var(--bsg-ink);
  box-shadow: none;
}

@media (hover: hover) {
  .undo-btn:hover:not([aria-disabled='true']) {
    background: var(--bsg-surface-3);
    box-shadow: var(--bsg-shadow-sm);
  }
}

.action-menu-header {
  display: contents;
}

.action-menu-label {
  font-weight: bold;
  font-size: 1rem;
  color: var(--bsg-ink-2);
  align-self: center;
  white-space: nowrap;
}

[data-bs-thing-empty] {
  white-space: normal;
}

.menu-back-btn,
.action-fold-btn {
  background: var(--bsg-surface-2);
  border: 1px solid var(--bsg-line-2);
  color: var(--bsg-ink);
  box-shadow: none;
}

@media (hover: hover) {
  .menu-back-btn:hover:not([aria-disabled='true']),
  .action-fold-btn:hover {
    background: var(--bsg-surface-3);
    box-shadow: var(--bsg-shadow-sm);
  }
}

.action-fold-list {
  display: contents;
}

.action-fold-reason {
  display: block;
  font-size: 0.8em;
  font-weight: normal;
}

.action-config {
  display: contents;
}
.config-context {
  display: contents;
}
.config-header {
  display: contents;
}

.config-title {
  font-weight: bold;
  font-size: 1rem;
  white-space: nowrap;
}

.cancel-btn {
  background: transparent;
  border: none;
  color: var(--bsg-ink-3);
  font-size: 1rem;
  cursor: pointer;
  padding: 2px 6px;
  line-height: 1;
  min-height: 24px;
  min-width: 24px;
}
@media (pointer: coarse) {
  .cancel-btn {
    min-height: var(--bsg-panel-row);
    min-width: var(--bsg-panel-row);
  }
}

@media (hover: hover) {
  .cancel-btn:hover {
    color: var(--bsg-ink);
  }
}

.selected-values {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.selected-value {
  background: var(--bsg-surface-2);
  padding: 4px 10px;
  border-radius: 6px;
  font-size: 0.85rem;
}

@keyframes pulse {
  0%, 100% { opacity: 0.5; }
  50% { opacity: 1; }
}

.value-display {
  color: var(--bsg-accent);
}

.selected-value.from-board {
  background: var(--bsg-selectable);
  border: 1px solid var(--bsg-line-2);
  display: flex;
  align-items: center;
  gap: 6px;
}

.selected-value.from-board .value-display {
  color: var(--bsg-accent);
  font-weight: bold;
}

.clear-selection-btn {
  background: transparent;
  border: none;
  color: var(--bsg-ink-3);
  font-size: 0.85rem;
  cursor: pointer;
  padding: 0 4px;
  line-height: 1;
  min-height: 24px;
  min-width: 24px;
}
@media (pointer: coarse) {
  .clear-selection-btn {
    min-height: var(--bsg-panel-row);
    min-width: var(--bsg-panel-row);
  }
}

@media (hover: hover) {
  .clear-selection-btn:hover {
    color: var(--bsg-ink);
  }
}

.selection-input {
  display: contents;
}

.selection-prompt {
  font-size: 0.9rem;
  color: var(--bsg-ink-2);
  white-space: nowrap;
}

.choice-buttons {
  display: contents;
}

.choice-btn {
  min-height: var(--bsg-panel-row);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 8px 14px;
  background: var(--bsg-surface-2);
  border: 1px solid var(--bsg-line);
  border-radius: 6px;
  color: var(--bsg-ink);
  font-size: 0.9rem;
  cursor: pointer;
  transition: all 0.2s;
}

.choice-btn[aria-disabled='true'] {
  background: var(--bsg-disabled-surface);
  color: var(--bsg-disabled-ink);
  border-color: var(--bsg-line);
  cursor: not-allowed;
}

.choice-btn[data-bs-armed] {
  outline: 3px solid var(--bsg-accent-2);
  outline-offset: -3px;
  background: var(--bsg-droptarget-hover);
}

@media (hover: hover) {
  .choice-btn:hover:not([aria-disabled='true']) {
    border-color: var(--bsg-accent);
    background: var(--bsg-selectable);
  }
}

.element-btn {
  font-weight: bold;
}

.optional-label {
  color: var(--bsg-ink-3);
  font-style: italic;
  font-size: 0.85em;
  margin-left: 6px;
}

.filtered-choice-btn {
  border-color: var(--bsg-line-2);
}

.anchored-choice-btn {
  border-color: var(--bsg-accent);
}

.board-handoff-btn {
  border-color: var(--bsg-accent);
}

@media (hover: hover) {
  .board-handoff-btn:hover {
    background: var(--bsg-selectable);
  }
}

.no-choices {
  color: var(--bsg-ink-2);
  font-style: italic;
  font-size: 0.85rem;
}

.element-instruction {
  padding: 10px 16px;
  background: var(--bsg-field);
  border-radius: 6px;
  text-align: center;
}

.instruction-text {
  color: var(--bsg-ink-2);
  font-size: 0.9rem;
}

/* The gap clears the focus ring, a box-shadow painted outside the border box that no sibling margin makes room for. */
.number-input,
.text-input {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: flex-start;
}

.number-input .selection-prompt,
.text-input .selection-prompt {
  white-space: normal;
}

.number-input input,
.text-input input {
  padding: 8px 12px;
  background: var(--bsg-field);
  border: 1px solid var(--bsg-line);
  border-radius: 6px;
  color: var(--bsg-ink);
  font-size: 0.9rem;
  width: 120px;
}

.number-input input:focus,
.text-input input:focus,
.text-input textarea:focus {
  border-color: var(--bsg-accent);
}

.text-input-multiline {
  flex: 1 1 100%;
}

.text-input-multiline .input-row {
  flex-wrap: wrap;
  align-items: center;
  align-self: stretch;
}

.text-input textarea {
  flex: 1 1 100%;
  width: 100%;
  height: var(--bsg-editor-text-rest);
  min-height: min(5.5rem, calc(var(--bsg-panel-editor-max) - var(--bsg-editor-chrome)));
  max-height: calc(var(--bsg-panel-editor-max) - var(--bsg-editor-chrome));
  resize: vertical;
  padding: 8px 12px;
  background: var(--bsg-field);
  border: 1px solid var(--bsg-line);
  border-radius: 6px;
  color: var(--bsg-ink);
  /* A textarea does not inherit the page's font. */
  font-family: inherit;
  font-size: 0.9rem;
  line-height: 1.4;
}

.char-count {
  color: var(--bsg-ink-2);
  font-size: 0.8rem;
  font-variant-numeric: tabular-nums;
}

.selection-error {
  margin: 0;
  color: var(--bsg-danger);
  font-size: 0.85rem;
  white-space: normal;
}

.input-hint {
  color: var(--bsg-ink-2);
  font-size: 0.8rem;
}

.value-label {
  color: var(--bsg-ink);
  font-size: 0.85rem;
}

.input-row {
  display: flex;
  gap: 8px;
  align-items: center;
}

.action-panel-root {
  display: contents;
}

.turn-deadline {
  flex: 0 0 auto;
  padding: 10px 14px;
  background: var(--bsg-surface-2);
  border-radius: 8px;
  color: var(--bsg-ink);
  font-size: 0.9rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.waiting-message {
  flex: 1 1 0;
  min-width: 0;
  overflow-wrap: anywhere;
  padding: 10px 20px;
  background: var(--bsg-surface-2);
  border-radius: 8px;
  text-align: left;
  color: var(--bsg-ink-2);
  font-size: 0.9rem;
}

.waiting-message .undo-btn {
  margin-left: 12px;
}

.player-name-prefix {
  font-weight: 600;
}

.awaiting-seat {
  font-weight: 700;
  font-size: 0.95rem;
}

.ordered-list-entries {
  list-style: none;
  margin: 6px 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ordered-list-entry {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 0.9rem;
}

.ordered-list-position {
  color: var(--bsg-accent);
  font-weight: bold;
  min-width: 1.5em;
  text-align: right;
}

.ordered-list-label {
  flex: 1;
}

.ordered-list-remove {
  background: none;
  border: none;
  color: inherit;
  cursor: pointer;
  font-size: 0.85rem;
  line-height: 1;
  padding: 2px 4px;
}

.ordered-list-choices {
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.multi-select-count {
  color: var(--bsg-accent);
  font-weight: bold;
  margin-left: 8px;
}

.multi-select-choices {
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.multi-select-choice {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  background: var(--bsg-surface-2);
  border: 1px solid var(--bsg-line);
  border-radius: 6px;
  color: var(--bsg-ink);
  font-size: 0.9rem;
  cursor: pointer;
  transition: all 0.2s;
}

.multi-select-choice[aria-disabled='true'] {
  background: var(--bsg-disabled-surface);
  color: var(--bsg-disabled-ink);
  border-color: var(--bsg-line);
  cursor: not-allowed;
}

@media (hover: hover) {
  .multi-select-choice:hover:not([aria-disabled='true']) {
    border-color: var(--bsg-accent);
    background: var(--bsg-selectable);
  }
}

.multi-select-choice.selected {
  border-color: var(--bsg-accent);
  background: var(--bsg-selectable);
}

.multi-select-choice input[type="checkbox"] {
  appearance: none;
  -webkit-appearance: none;
  width: 18px;
  height: 18px;
  border: 2px solid var(--bsg-line-2);
  border-radius: 4px;
  background: transparent;
  cursor: pointer;
  position: relative;
  flex-shrink: 0;
}

.multi-select-choice input[type="checkbox"]:checked {
  border-color: var(--bsg-accent);
  background: var(--bsg-accent);
}

.multi-select-choice input[type="checkbox"]:checked::after {
  content: '✓';
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  color: var(--bsg-accent-ink);
  font-size: 12px;
  font-weight: bold;
}

.multi-select-choice input[type="checkbox"][aria-disabled='true'] {
  background: var(--bsg-disabled-surface);
  border-color: var(--bsg-line-2);
  cursor: not-allowed;
}

.multi-select-choice input[type="checkbox"][aria-disabled='true']:checked::after {
  color: var(--bsg-disabled-ink);
}

.checkbox-label {
  flex: 1;
}

.loading-choices {
  color: var(--bsg-ink-2);
  font-style: italic;
  font-size: 0.9rem;
  animation: pulse 1.5s infinite;
}

.action-panel-arriving {
  display: flex;
  align-items: center;
  padding: 0.25rem 0.5rem;
  color: var(--bsg-ink-2);
  font-style: italic;
}

.action-panel-pending {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 1rem;
  padding: 1rem;
  background: var(--bsg-surface-2);
  border-radius: 0.5rem;
}

.pending-text {
  color: var(--bsg-ink-2);
  font-style: italic;
}

.skip-btn {
  padding: 0.25rem 0.75rem;
  border: 1px solid var(--bsg-line);
  border-radius: 0.25rem;
  background: var(--bsg-surface);
  color: var(--bsg-ink-2);
  cursor: pointer;
  font-size: 0.875rem;
}
@media (pointer: coarse) {
  .action-panel-pending .skip-btn {
    min-height: var(--bsg-panel-row);
    min-width: var(--bsg-panel-row);
  }
}

@media (hover: hover) {
  .skip-btn:hover {
    background: var(--bsg-surface-3);
  }
}

.action-quote {
  display: contents;
}

/* min-width 0 lets the item shrink, and overflow-wrap anywhere breaks a long token where break-word would not (#279). */
.quote-line {
  font-size: 0.9rem;
  font-weight: 600;
  color: var(--bsg-ink);
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
}

.quote-pending {
  font-size: 0.9rem;
  color: var(--bsg-ink-2);
  font-style: italic;
}

.quote-refusal {
  font-size: 0.9rem;
  color: var(--bsg-danger);
}

.action-review {
  display: contents;
}

.confirm-btn {
  font-weight: 600;
  border-color: var(--bsg-accent);
}

@media (width < 640px), (orientation: landscape) and (max-height: 600px) {
  .config-context {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    justify-content: center;
    gap: 2px;
    min-width: 0;
    max-width: 100%;
  }

  .config-header {
    display: flex;
    align-items: center;
    gap: 4px;
    max-width: 100%;
  }

  .config-title {
    font-size: 0.9rem;
    line-height: 18px;
    min-width: 0;
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .cancel-btn,
  .config-header :deep(.action-help-btn) {
    margin-block: -3px;
  }

  .selected-values {
    gap: 4px;
  }

  .selected-value {
    padding: 0 2px 0 8px;
    font-size: 0.8rem;
    line-height: 22px;
  }

  .clear-selection-btn {
    margin-block: -1px;
  }

  .selection-input > .selection-prompt {
    white-space: normal;
    flex: 1 1 9rem;
    font-size: 0.85rem;
    line-height: 1.2;
  }

  .action-btn {
    padding: 10px 14px;
    font-size: 0.9rem;
  }

  .board-handoff-btn {
    white-space: normal;
    max-width: 9rem;
    padding: 4px 10px;
    line-height: 1.15;
    text-align: center;
  }
}

.menu-level-break {
  display: none;
}

@media (width < 640px) and (orientation: portrait) {
  .menu-level-break {
    display: block;
    flex-basis: 100%;
    height: 0;
  }

  [data-bs-menu-level] > .action-btn-group,
  [data-bs-menu-level] > .undo-btn {
    flex: 0 0 calc((100% - 16px) / 3);
    min-width: 0;
  }

  [data-bs-menu-level]:not(:has(> :is(.action-btn-group, .undo-btn) ~ :is(.action-btn-group, .undo-btn) ~ :is(.action-btn-group, .undo-btn))) > :is(.action-btn-group, .undo-btn) {
    flex-grow: 1;
  }

  [data-bs-menu-level] > .action-btn-group > .action-btn {
    width: 100%;
    min-width: 0;
    padding: 4px 6px;
    font-size: 0.8rem;
    line-height: 15px;
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .action-menu-header .action-menu-label {
    flex: 1 1 2rem;
    min-width: 0;
    font-size: 0.8rem;
    overflow: hidden;
    text-overflow: ellipsis;
  }
}

@media (orientation: landscape) and (max-height: 600px) {
  [data-bs-menu-level] > .action-btn-group > .action-btn {
    max-width: 15rem;
    padding: 4px 12px;
    line-height: 16px;
    white-space: normal;
  }

  .number-input,
  .text-input:not(.text-input-multiline) {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
  }
}

/* Last, so the room for the "?" outlasts the narrow layouts' padding. */
.action-btn-group > .action-btn.with-help {
  padding-inline-end: 32px;
}

@media (pointer: coarse) {
  .action-btn-group > .action-btn.with-help {
    padding-inline-end: 52px;
  }
}
</style>
