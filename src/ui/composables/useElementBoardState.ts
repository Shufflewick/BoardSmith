import { computed } from 'vue';
import { tryUseBoardInteraction, type BoardInteraction } from './useBoardInteraction.js';

interface BoardElement {
  id: number;
  name?: string;
  attributes?: Record<string, unknown>;
}

export function boardCellStates(boardInteraction: BoardInteraction | undefined) {
  function cellIdentity(cell: BoardElement) {
    return {
      id: cell.id,
      name: cell.name,
      notation: cell.attributes?.notation as string | undefined,
    };
  }

  function isCellSelected(cell: BoardElement): boolean {
    return boardInteraction?.isSelected(cellIdentity(cell)) ?? false;
  }

  function isCellActionSelectable(cell: BoardElement): boolean {
    return !!boardInteraction && !isCellSelected(cell) && boardInteraction.isSelectableElement(cellIdentity(cell));
  }

  function isCellDropTarget(cell: BoardElement): boolean {
    return boardInteraction?.isDropTarget(cellIdentity(cell)) ?? false;
  }

  function isCellDisabled(cell: BoardElement): boolean {
    return !!boardInteraction && boardInteraction.isDisabledElement(cellIdentity(cell)) !== false;
  }

  function cellStateLabel(cell: BoardElement): string {
    if (isCellDisabled(cell)) return 'unavailable';
    if (isCellSelected(cell)) return 'selected';
    if (isCellDropTarget(cell)) return 'drop target';
    if (isCellActionSelectable(cell)) return 'selectable';
    return 'empty';
  }

  return {
    cellIdentity,
    isCellSelected,
    isCellHighlighted: (cell: BoardElement): boolean => boardInteraction?.isHighlighted(cellIdentity(cell)) ?? false,
    isCellActionSelectable,
    isCellDropTarget,
    // A finger has no :hover to show the drop target under it (#1605).
    isCellDropHover: (cell: BoardElement): boolean => boardInteraction?.isHoveredDropTarget(cellIdentity(cell)) ?? false,
    isCellDisabled,
    cellStateLabel,
  };
}

export function useElementBoardState(element: () => BoardElement) {
  const boardInteraction = tryUseBoardInteraction();
  const states = boardCellStates(boardInteraction);
  const identity = () => states.cellIdentity(element());

  const isHighlighted = computed(() => states.isCellHighlighted(element()));
  const isSelected = computed(() => states.isCellSelected(element()));
  const isActionSelectable = computed(() => states.isCellActionSelectable(element()));
  const isDraggableSelected = computed(
    () => !!boardInteraction && !isSelected.value && boardInteraction.isDraggableSelectedElement(identity()),
  );
  const isDisabled = computed(() => states.isCellDisabled(element()));
  const canStartDrag = computed(() => !!boardInteraction && boardInteraction.canStartDrag(identity()));
  const isDropTarget = computed(() => states.isCellDropTarget(element()));
  const isDragged = computed(() => boardInteraction?.isDraggedElement(identity()) ?? false);
  const isDropHover = computed(() => states.isCellDropHover(element()));

  return {
    boardInteraction,
    identity,
    isHighlighted,
    isSelected,
    isActionSelectable,
    isDraggableSelected,
    isDisabled,
    canStartDrag,
    isDropTarget,
    isDragged,
    isDropHover,
  };
}
