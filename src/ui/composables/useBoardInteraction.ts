import { computed, reactive, provide, inject, shallowRef, type InjectionKey, type ShallowRef } from 'vue';
import { devWarn } from '../../utils/dev.js';

import type { ElementRef } from '../../types/protocol.js';
export type { ElementRef };

type BoardRefKind = 'id' | 'notation' | 'name';

interface BoardRefKey {
  kind: BoardRefKind;
  key: string;
}

export function boardRefKey(ref: ElementRef): BoardRefKey | undefined {
  if (ref.id !== undefined) return { kind: 'id', key: `id:${ref.id}` };
  if (ref.notation !== undefined) return { kind: 'notation', key: `notation:${ref.notation}` };
  if (ref.name !== undefined) return { kind: 'name', key: `name:${ref.name}` };
  return undefined;
}

function elementKeys(element: { id?: number; name?: string; notation?: string }): string[] {
  return [{ id: element.id }, { notation: element.notation }, { name: element.name }]
    .map(boardRefKey)
    .filter((k): k is BoardRefKey => k !== undefined)
    .map(k => k.key);
}

export function matchesRef(element: { id?: number; name?: string; notation?: string }, ref: ElementRef): boolean {
  const key = boardRefKey(ref);
  return key !== undefined && elementKeys(element).includes(key.key);
}

/**
 * A choice that can be highlighted on the board
 */
export interface HighlightableChoice {
  value: unknown;
  display: string;
  /** Elements to highlight as source when this choice is hovered */
  sourceRefs?: ElementRef[];
  /** Elements to highlight as target when this choice is hovered */
  targetRefs?: ElementRef[];
}

/**
 * A board element the player can click right now: a highlight target or a drop
 * target.
 *
 * Not the same thing as an `EnrichedValidElement`, a choice the action controller
 * offers (`{ id, refs: RefWithRole[], ... }`). useBoardActionBridge converts each
 * such choice into one of these, collapsing its role-tagged refs to the single ref
 * the board clicks.
 */
export interface BoardTarget {
  id: number;
  ref: ElementRef;
  /** Disabled reason string, present only when element is disabled */
  disabled?: string;
  /**
   * The text the action panel would have shown for this candidate ("Holding 1"),
   * as opposed to the element's internal name the board writes ("holding-1").
   * When the panel hands an element pick to the board, the board is the only
   * surface the candidate appears on, so the player-facing wording travels with it.
   */
  display?: string;
}

/**
 * Board interaction state
 */
export interface BoardInteractionState {
  /** Currently hovered choice in ActionPanel */
  hoveredChoice: HighlightableChoice | null;

  /** Currently selected element on the board */
  selectedElement: ElementRef | null;

  /** Valid elements that can be clicked to complete the current selection */
  validElements: BoardTarget[];

  /** Callback to invoke when a valid element is clicked */
  onElementSelect: ((elementId: number) => void) | null;

  /** Callback to invoke when a choice value is selected (for non-element choices like suit selection) */
  onChoiceSelect: ((selectionName: string, value: unknown) => void) | null;

  /** Currently dragged element (for drag-and-drop actions) */
  draggedElement: ElementRef | null;

  /** Valid drop targets for the dragged element */
  dropTargets: BoardTarget[];

  /** Whether drag mode is active */
  isDragging: boolean;

  /** Element that is selected and can be dragged (for auto-select scenarios) */
  draggableSelectedElement: ElementRef | null;

  /** Last dropped element ID (persists briefly after drop for animation skipping) */
  lastDroppedElementId: number | null;

  /** Currently hovered drop target (for per-zone hover effects) */
  hoveredDropTarget: ElementRef | null;

  /** Currently active action name (null if no action is in progress) */
  currentAction: string | null;

  /** Index of the current pick step (0-based) */
  currentPickIndex: number;

  /** Name of the current pick being filled */
  currentPickName: string | null;

  /**
   * Monotonic counter, bumped by {@link BoardInteractionActions.requestBoardFocus}.
   *
   * A board watches it and puts keyboard focus on its first candidate when the panel
   * hands a pick to the board. It is a counter and not a boolean so a second handoff
   * for the same pick still fires, and it never rewinds.
   */
  boardFocusRequest: number;
}

/**
 * Board interaction actions
 */
export interface BoardInteractionActions {
  /** Set the hovered choice. */
  setHoveredChoice: (choice: HighlightableChoice | null) => void;

  /** Set the selected element. */
  selectElement: (ref: ElementRef | null) => void;

  /** Set valid elements for the current selection. */
  setValidElements: (elements: BoardTarget[], onSelect: (elementId: number) => void) => void;

  /** Clear all interaction state */
  clear: () => void;

  /** Check if an element should be highlighted (source or target) */
  isHighlighted: (element: { id?: number; name?: string; notation?: string }) => boolean;

  /** Check if an element is the selected source */
  isSelected: (element: { id?: number; name?: string; notation?: string }) => boolean;

  /** Check if an element is a valid target */
  isValidTarget: (element: { id?: number; name?: string; notation?: string }) => boolean;

  /** Check if an element is selectable for the current action */
  isSelectableElement: (element: { id?: number; name?: string; notation?: string }) => boolean;

  /** Check if a board element is disabled for the current action selection. Returns reason string or false. */
  isDisabledElement: (element: { id?: number; name?: string; notation?: string }) => string | false;

  /**
   * The player-facing text for this element as a candidate of the pick in
   * progress, or null when it is not one.
   *
   * Feeds {@link candidateAttrs}, so every board renderer stamps the same hook
   * from one place rather than each deciding for itself what a candidate is.
   */
  candidateLabel: (element: { id?: number; name?: string; notation?: string }) => string | null;

  /** Trigger element selection. Call it when the player clicks a valid element on the board. */
  triggerElementSelect: (element: { id?: number; name?: string; notation?: string }) => void;

  /**
   * Whether a drag may begin from this element: a disabled candidate chooses
   * nothing, so it drags for nothing, unless it is the auto-filled source of
   * the pick in progress.
   */
  canStartDrag: (element: ElementRef) => boolean;

  /**
   * Start dragging an element. Returns false, starting nothing, when {@link canStartDrag} refuses
   * it.
   */
  startDrag: (element: ElementRef) => boolean;

  /** End drag operation (called when drag ends or is cancelled) */
  endDrag: () => void;

  /** Set valid drop targets for current drag operation */
  setDropTargets: (targets: BoardTarget[], onDrop: (elementId: number) => void) => void;

  /** Check if an element is a valid drop target */
  isDropTarget: (element: { id?: number; name?: string; notation?: string }) => boolean;

  /** Check if an element is the currently dragged element */
  isDraggedElement: (element: { id?: number; name?: string; notation?: string }) => boolean;

  /** Drop the dragged element on `target` when it is a valid drop target. */
  triggerDrop: (target: { id?: number; name?: string; notation?: string }) => void;

  /** Set the element that is selected and can be dragged (for auto-select) */
  setDraggableSelectedElement: (element: ElementRef | null) => void;

  /** Check if an element is the draggable selected element */
  isDraggableSelectedElement: (element: { id?: number; name?: string; notation?: string }) => boolean;

  /** Set the hovered drop target. */
  setHoveredDropTarget: (element: ElementRef | null) => void;

  /** Check if an element is the currently hovered drop target */
  isHoveredDropTarget: (element: { id?: number; name?: string; notation?: string }) => boolean;

  /** Set the current action, and its pick step (default 0, no pick name). */
  setCurrentAction: (actionName: string | null, pickIndex?: number, pickName?: string | null) => void;

  /** Update the current pick step */
  setCurrentPick: (pickIndex: number, pickName: string | null) => void;

  /** Set the callback for choice selection. */
  setChoiceSelectCallback: (callback: ((selectionName: string, value: unknown) => void) | null) => void;

  /** Trigger choice selection (called by custom UI for non-element choices like suit selection) */
  triggerChoiceSelect: (selectionName: string, value: unknown) => void;

  /** Read and clear the most recent dropped element ID (for animation suppression) */
  consumeLastDroppedElementId: () => number | null;

  /** Ask the board to take keyboard focus, on its first valid target for the current pick. */
  requestBoardFocus: () => void;

  /**
   * Report every element the board draws, by the identities its
   * `data-bs-el-*` anchors carry. The shell calls it whenever the board's
   * DOM changes, so a board that spreads {@link anchorAttrs} reports itself.
   */
  setDrawnElements: (elements: ElementRef[]) => void;

  /** Whether the board draws the element `ref` names, as last reported by {@link BoardInteractionActions.setDrawnElements}. */
  isDrawn: (ref: ElementRef) => boolean;

  /**
   * Report every element the board offers as a candidate of the open pick: those it
   * marks with {@link candidateAttrs} as well as {@link anchorAttrs}. A board
   * may show only state, so drawing an element is not offering it.
   */
  setOfferedCandidates: (elements: ElementRef[]) => void;

  /** Whether the board offers the element `ref` names, as last reported by {@link BoardInteractionActions.setOfferedCandidates}. */
  isOffered: (ref: ElementRef) => boolean;

  /**
   * Report every pick a surface of the board takes whole, by the names its
   * {@link pickSurfaceAttrs} carry: a board that offers a pick's candidates on one
   * surface (a cursor over a field) rather than one node each.
   */
  setPickSurfaces: (pickNames: string[]) => void;

  /** Whether a surface of the board takes the pick `pickName` whole, as last reported by {@link BoardInteractionActions.setPickSurfaces}. */
  isPickSurface: (pickName: string) => boolean;
}

export type BoardInteraction = BoardInteractionState & BoardInteractionActions;

/**
 * The injection key `<GameShell>` provides board interaction under.
 *
 * Exported so a test harness can stand in for the shell and provide a real
 * interaction of its own: a board that calls {@link useBoardInteraction} outside
 * a shell throws in `setup()`. A component in the app never needs this: it calls
 * `useBoardInteraction()`.
 */
export const BOARD_INTERACTION_KEY: InjectionKey<BoardInteraction> = Symbol('boardInteraction');

/** Create board interaction state. */
export function createBoardInteraction(): BoardInteraction {
  const state = reactive<BoardInteractionState>({
    hoveredChoice: null,
    selectedElement: null,
    validElements: [],
    onElementSelect: null,
    onChoiceSelect: null,
    draggedElement: null,
    dropTargets: [],
    isDragging: false,
    draggableSelectedElement: null,
    lastDroppedElementId: null,
    hoveredDropTarget: null,
    currentAction: null,
    currentPickIndex: 0,
    currentPickName: null,
    boardFocusRequest: 0,
  });

  const drawnKeys = shallowRef<ReadonlySet<string>>(new Set());
  const offeredKeys = shallowRef<ReadonlySet<string>>(new Set());
  const pickSurfaces = shallowRef<ReadonlySet<string>>(new Set());

  function report(keys: ShallowRef<ReadonlySet<string>>, reported: string[]): void {
    const next = new Set(reported);
    if (next.size !== keys.value.size || [...next].some((key) => !keys.value.has(key))) keys.value = next;
  }

  function holds(keys: ShallowRef<ReadonlySet<string>>, ref: ElementRef): boolean {
    const key = boardRefKey(ref);
    return key !== undefined && keys.value.has(key.key);
  }

  let onDropCallback: ((elementId: number) => void) | null = null;

  function matchesAnyRef(element: { id?: number; name?: string; notation?: string }, refs: ElementRef[]): boolean {
    return refs.some(ref => matchesRef(element, ref));
  }

  // Indexed once per change: scanning per element was quadratic, tens of seconds per render on a 3,720-space pick (#313, #858).
  function indexByRef(list: BoardTarget[]): { list: BoardTarget[]; byKey: Map<string, number> } {
    const byKey = new Map<string, number>();
    list.forEach((target, position) => {
      const key = boardRefKey(target.ref);
      if (key !== undefined && !byKey.has(key.key)) byKey.set(key.key, position);
    });
    return { list, byKey };
  }

  function findIndexed(
    { list, byKey }: ReturnType<typeof indexByRef>,
    element: { id?: number; name?: string; notation?: string },
  ): BoardTarget | undefined {
    const positions = elementKeys(element)
      .map(key => byKey.get(key))
      .filter((p): p is number => p !== undefined);
    return positions.length === 0 ? undefined : list[Math.min(...positions)];
  }

  const candidateIndex = computed(() => indexByRef(state.validElements));
  const dropTargetIndex = computed(() => indexByRef(state.dropTargets));

  function findCandidate(element: { id?: number; name?: string; notation?: string }): BoardTarget | undefined {
    return findIndexed(candidateIndex.value, element);
  }

  function isDraggableSelected(element: { id?: number; name?: string; notation?: string }): boolean {
    return state.draggableSelectedElement !== null && matchesRef(element, state.draggableSelectedElement);
  }

  function canStartDrag(element: ElementRef): boolean {
    return isDraggableSelected(element) || !findCandidate(element)?.disabled;
  }

  const actions: BoardInteractionActions = {
    setHoveredChoice(choice) {
      state.hoveredChoice = choice;
    },

    selectElement(ref) {
      state.hoveredChoice = null;
      state.selectedElement = ref;
    },

    setValidElements(elements, onSelect) {
      state.validElements = elements;
      state.onElementSelect = onSelect;
    },

    clear() {
      state.hoveredChoice = null;
      state.selectedElement = null;
      state.validElements = [];
      state.onElementSelect = null;
      state.onChoiceSelect = null;
      state.draggedElement = null;
      state.dropTargets = [];
      state.isDragging = false;
      state.draggableSelectedElement = null;
      state.lastDroppedElementId = null;
      state.hoveredDropTarget = null;
      state.currentAction = null;
      state.currentPickIndex = 0;
      state.currentPickName = null;
      onDropCallback = null;
    },

    isHighlighted(element) {
      if (!state.hoveredChoice) return false;
      const { sourceRefs = [], targetRefs = [] } = state.hoveredChoice;
      return matchesAnyRef(element, [...sourceRefs, ...targetRefs]);
    },

    isSelected(element) {
      if (!state.selectedElement) return false;
      return matchesRef(element, state.selectedElement);
    },

    isValidTarget(element) {
      if (!state.hoveredChoice?.targetRefs) return false;
      return matchesAnyRef(element, state.hoveredChoice.targetRefs);
    },

    isSelectableElement(element) {
      return findCandidate(element) !== undefined;
    },

    isDisabledElement(element) {
      const validElem = findCandidate(element);
      if (!validElem) return false;
      return validElem.disabled || false;
    },

    candidateLabel(element) {
      const validElem = findCandidate(element);
      if (!validElem) return null;
      return validElem.display ?? String(validElem.id);
    },

    triggerElementSelect(element) {
      const validElem = findCandidate(element);
      if (validElem && !validElem.disabled && state.onElementSelect) {
        state.onElementSelect(validElem.id);
      }
    },

    canStartDrag,

    startDrag(element) {
      if (!canStartDrag(element)) return false;
      state.draggedElement = element;
      state.isDragging = true;
      state.hoveredChoice = null;
      return true;
    },

    endDrag() {
      state.draggedElement = null;
      state.isDragging = false;
      state.dropTargets = [];
      state.hoveredDropTarget = null;
      onDropCallback = null;
    },

    setDropTargets(targets, onDrop) {
      state.dropTargets = targets;
      onDropCallback = onDrop;
    },

    isDropTarget(element) {
      if (!state.isDragging) return false;
      return findIndexed(dropTargetIndex.value, element) !== undefined;
    },

    isDraggedElement(element) {
      if (!state.draggedElement) return false;
      return matchesRef(element, state.draggedElement);
    },

    triggerDrop(target) {
      const dropTarget = findIndexed(dropTargetIndex.value, target);
      if (dropTarget && onDropCallback) {
        const draggedId = state.draggedElement?.id;
        if (draggedId !== undefined) {
          state.lastDroppedElementId = draggedId;
        }
        onDropCallback(dropTarget.id);
        this.endDrag();
      }
    },

    setDraggableSelectedElement(element) {
      state.draggableSelectedElement = element;
    },

    isDraggableSelectedElement: isDraggableSelected,

    setHoveredDropTarget(element) {
      state.hoveredDropTarget = element;
    },

    isHoveredDropTarget(element) {
      if (!state.hoveredDropTarget) return false;
      return matchesRef(element, state.hoveredDropTarget);
    },

    setCurrentAction(actionName, pickIndex = 0, pickName = null) {
      state.currentAction = actionName;
      state.currentPickIndex = pickIndex;
      state.currentPickName = pickName;
    },

    setCurrentPick(pickIndex, pickName) {
      state.currentPickIndex = pickIndex;
      state.currentPickName = pickName;
    },

    setChoiceSelectCallback(callback) {
      state.onChoiceSelect = callback;
    },

    triggerChoiceSelect(selectionName, value) {
      if (!state.onChoiceSelect) {
        devWarn(
          'board-interaction-no-choice-callback',
          `triggerChoiceSelect('${selectionName}', ...) was ignored because no action is active to receive it. ` +
            `Choice selection only works while an action exposing a '${selectionName}' selection is in progress. ` +
            `Start the action first (via the ActionPanel or by selecting the relevant board element) before triggering a choice.`,
        );
        return;
      }
      state.onChoiceSelect(selectionName, value);
    },

    requestBoardFocus() {
      state.boardFocusRequest++;
    },

    setDrawnElements(elements) {
      report(drawnKeys, elements.flatMap(elementKeys));
    },

    isDrawn(ref) {
      return holds(drawnKeys, ref);
    },

    setOfferedCandidates(elements) {
      report(offeredKeys, elements.flatMap(elementKeys));
    },

    isOffered(ref) {
      return holds(offeredKeys, ref);
    },

    setPickSurfaces(pickNames) {
      report(pickSurfaces, pickNames);
    },

    isPickSurface(pickName) {
      return pickSurfaces.value.has(pickName);
    },

    consumeLastDroppedElementId() {
      const id = state.lastDroppedElementId;
      state.lastDroppedElementId = null;
      return id;
    },
  };

  // Object.assign keeps the reactive state object; spreading would copy values and break reactivity.
  return Object.assign(state, actions) as unknown as BoardInteraction;
}

/**
 * Map an ElementRef to its stable `data-bs-el-*` anchor attributes.
 *
 * Emits only the keys present on the ref, each String()-coerced so it is safe to
 * bind as an HTML attribute. This is the single source of the anchor attribute
 * names (`data-bs-el-id`, `data-bs-el-notation`, `data-bs-el-name` and the
 * `data-element-id` animation alias); no other file may write them as string literals.
 *
 * @param type - Your element kind (e.g. `'card'`, `'piece'`, `'grid-cell'`), the
 *   dedup key of the dev warning fired when the ref has no id, notation or name.
 *   Pass it so each kind of renderer missing anchors warns once, instead of all
 *   sharing one bucket. Defaults to `'unknown'`.
 */
export function anchorAttrs(ref: ElementRef, type: string = 'unknown'): Record<string, string> {
  const attrs: Record<string, string> = {};
  if (ref.id !== undefined) {
    attrs['data-bs-el-id'] = String(ref.id);
    attrs['data-element-id'] = String(ref.id);
  }
  if (ref.notation !== undefined) attrs['data-bs-el-notation'] = String(ref.notation);
  if (ref.name !== undefined) attrs['data-bs-el-name'] = String(ref.name);
  if (Object.keys(attrs).length === 0) {
    devWarn(
      `anchorattrs-missing-${type}`,
      `anchorAttrs() produced no data-bs-el-* attributes for a selectable/renderable element (type: '${type}'). ` +
        `Custom boards must spread anchorAttrs(ref) (or v-bind="attrs" from useSelectable) onto each element's root ` +
        `so FLIP/flying-element animations and drag-drop can find it. Without an anchor, animations silently no-op ` +
        `and traces cannot identify the element. Pass at least one of { id, notation, name } on the ElementRef.`,
    );
  }
  return attrs;
}

export const ANCHOR_ATTRIBUTES = ['data-bs-el-id', 'data-bs-el-notation', 'data-bs-el-name'];

export const ANCHOR_SELECTOR = ANCHOR_ATTRIBUTES.map((name) => `[${name}]`).join(', ');

export function anchoredRef(node: Element): ElementRef {
  const [id, notation, name] = ANCHOR_ATTRIBUTES.map((attribute) => node.getAttribute(attribute) ?? undefined);
  return { id: id === undefined ? undefined : Number(id), notation, name };
}

export function anchoredRefsIn(container: ParentNode): ElementRef[] {
  return Array.from(container.querySelectorAll(ANCHOR_SELECTOR), anchoredRef);
}

export const CANDIDATE_ATTRIBUTE = 'data-bs-candidate';

export function offeredRefsIn(container: ParentNode): ElementRef[] {
  return Array.from(container.querySelectorAll(`[${CANDIDATE_ATTRIBUTE}]`), anchoredRef);
}

export const PICK_SURFACE_ATTRIBUTE = 'data-bs-pick-surface';

/**
 * Mark the node that offers every candidate of the pick `pickName` on its own, as
 * one surface (a cursor over a field) rather than one node per candidate.
 *
 * The Action Panel hands a pick too large to list to the board only when the
 * board offers every candidate: each marked with {@link candidateAttrs}, or the
 * whole pick marked with this. Pass the pick's name while the surface takes it
 * (`board.currentPickName`) and `null` otherwise.
 */
export function pickSurfaceAttrs(pickName: string | null): Record<string, string> {
  return pickName === null ? {} : { [PICK_SURFACE_ATTRIBUTE]: pickName };
}

export function pickSurfacesIn(container: ParentNode): string[] {
  return Array.from(container.querySelectorAll(`[${PICK_SURFACE_ATTRIBUTE}]`), (node) => node.getAttribute(PICK_SURFACE_ATTRIBUTE)!);
}

/**
 * Map a candidate label to its stable `data-bs-candidate` attribute.
 *
 * Present only while the element is a candidate of the pick in progress, and
 * valued with the text the action panel would have shown for it, so a candidate
 * can be found by what a player reads (`[data-bs-candidate="Holding 1"]`).
 * This is the single source of the attribute name; no other file may write
 * `data-bs-candidate` as a string literal.
 *
 * @param label - Candidate display text from {@link BoardInteractionActions.candidateLabel},
 *   or null when the element is not a candidate right now.
 */
export function candidateAttrs(label: string | null): Record<string, string> {
  return label === null ? {} : { [CANDIDATE_ATTRIBUTE]: label };
}

/** Provide board interaction to the components below. Call it in `setup`. */
export function provideBoardInteraction(interaction: BoardInteraction): void {
  provide(BOARD_INTERACTION_KEY, interaction);
}

/**
 * Use board interaction from a component inside a `<GameShell>`.
 *
 * Throws outside one. If board interaction is optional for a component, use
 * {@link tryUseBoardInteraction} instead.
 */
export function useBoardInteraction(): BoardInteraction {
  const interaction = inject(BOARD_INTERACTION_KEY);
  if (!interaction) {
    throw new Error(
      'useBoardInteraction() must be called inside a <GameShell>. ' +
        'Render this component within <GameShell>, or use tryUseBoardInteraction() ' +
        'if board interaction is optional here.'
    );
  }
  return interaction;
}

/**
 * Try to use board interaction without requiring a `<GameShell>` provider.
 *
 * Returns `undefined` instead of throwing when there is no provider. Use this
 * for components/composables that must degrade gracefully when board
 * interaction is unavailable. Prefer {@link useBoardInteraction} when the
 * component is always rendered inside `<GameShell>`.
 */
export function tryUseBoardInteraction(): BoardInteraction | undefined {
  return inject(BOARD_INTERACTION_KEY, undefined);
}
