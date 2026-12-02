import { nextTick, watch, type Ref, type WatchStopHandle } from 'vue';
import type { BoardInteraction, ElementRef } from './useBoardInteraction.js';
import type {
  UseActionControllerReturn,
  EnrichedPickMetadata,
  EnrichedActionMetadata,
  EnrichedValidElement,
} from './useActionControllerTypes.js';
import { findStartCandidate, isChoosableElement } from './useBoardActionBridge.js';
import { devWarn } from '../../utils/dev.js';

export interface DragDropOrchestrationOptions {
  boardInteraction: BoardInteraction;
  actionController: UseActionControllerReturn;
  actionMetadata: Ref<Record<string, EnrichedActionMetadata> | undefined>;
  isMyTurn: Ref<boolean | undefined> | Ref<boolean>;
}

export function setupDragDropOrchestration(options: DragDropOrchestrationOptions): WatchStopHandle {
  const { boardInteraction, actionController, actionMetadata, isMyTurn } = options;

  async function wireCurrentPick(): Promise<boolean> {
    // The bridge feeds the board from the controller in a watcher; let it run first.
    await nextTick();
    const targets = boardInteraction.validElements.filter(t => !t.disabled);
    const onDrop = boardInteraction.onElementSelect;
    if (targets.length === 0 || !onDrop) return false;
    boardInteraction.setDropTargets(targets, onDrop);
    return true;
  }

  // Its id, not the dragged ref's, fills the pick: a piece drags on its square's behalf (#943).
  function draggedCandidate(pick: EnrichedPickMetadata | null, dragged: ElementRef): EnrichedValidElement | undefined {
    if (pick?.type !== 'element') return undefined;
    return actionController.getValidElements(pick).find(el => isChoosableElement(el, dragged));
  }

  function syncCurrentActionPick(actionName: string): void {
    const nextPick = actionController.currentPick.value;
    const selections = actionMetadata.value?.[actionName]?.selections ?? [];
    const pickIndex = nextPick ? selections.findIndex(s => s.name === nextPick.name) : 0;
    boardInteraction.setCurrentAction(actionName, pickIndex >= 0 ? pickIndex : 0, nextPick?.name ?? null);
  }

  function warnNoTargets(dragged: ElementRef, matchedAction: string | null): void {
    const pick = actionController.currentPick.value;
    devWarn(
      `drag-no-targets-${JSON.stringify(dragged)}`,
      `Drag started for element ${JSON.stringify(dragged)} but no drop targets could be derived.\n\n` +
        `Dragging completes an action by dropping onto a board target. For drag-drop to wire up automatically:\n` +
        `  1. An available action's FIRST selection must be an 'element' that accepts the dragged element, AND\n` +
        `  2. the NEXT selection must expose board targets, i.e. one of:\n` +
        `       • an 'element' / 'elements' pick  → drop onto any valid element, or\n` +
        `       • a 'choice' pick whose choices carry board refs  → drop onto the ref with role 'target', else the first ref.\n\n` +
        `Observed:\n` +
        `  Dragged element: ${JSON.stringify(dragged)}\n` +
        `  Matched action: ${matchedAction ?? 'none (no action has a first element selection accepting this element)'}\n` +
        `  Current pick: ${pick ? `'${pick.name}' (type '${pick.type}')` : 'none'}\n\n` +
        (pick?.type === 'choice'
          ? `This choice pick exposed no board refs on its choices, so the board has nowhere to drop onto. ` +
            `Provide boardRefs() returning refs: [{ ref, role: 'target' }] per choice.`
          : `If your action uses a choice destination, ensure each choice's boardRefs() returns a ref to drop onto.`),
    );
  }

  const stop = watch(
    () => boardInteraction.isDragging,
    async (isDragging) => {
      if (!isDragging) return;
      const dragged = boardInteraction.draggedElement;
      if (!dragged) return;
      if (isMyTurn.value === false) return;

      if (actionController.currentAction.value) {
        const actionName = actionController.currentAction.value;
        const pick = actionController.currentPick.value;

        const chosen = draggedCandidate(pick, dragged);
        if (pick && chosen) {
          await actionController.fill(pick.name, chosen.id);
          if (!actionController.currentAction.value) return;
          syncCurrentActionPick(actionName);
          if (!(await wireCurrentPick())) warnNoTargets(dragged, actionName);
          return;
        }

        const wired = await wireCurrentPick();
        if (!wired && (pick?.type === 'element' || pick?.type === 'elements' || pick?.type === 'choice')) {
          warnNoTargets(dragged, actionName);
        }
        return;
      }

      const match = findStartCandidate(actionController, dragged);
      if (!match) {
        warnNoTargets(dragged, null);
        return;
      }

      const thing = actionController.subjects.value.things.find((entry) => entry.element === match.element.id);
      if (thing) actionController.select(thing);
      try {
        await actionController.start(match.action, { args: { [match.pick]: match.element.id } });
      } catch {
        return;
      }

      syncCurrentActionPick(match.action);

      if (!actionController.currentAction.value) return;

      if (!(await wireCurrentPick())) {
        warnNoTargets(dragged, match.action);
      }
    },
  );

  return stop;
}
