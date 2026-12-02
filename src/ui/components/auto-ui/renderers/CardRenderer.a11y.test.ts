// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { defineComponent, h } from 'vue';
import { mount } from '@vue/test-utils';
import {
  provideBoardInteraction,
  type BoardInteraction,
} from '../../../composables/useBoardInteraction.js';
import CardRenderer from './CardRenderer.vue';
import PieceRenderer from './PieceRenderer.vue';
import DeckRenderer from './DeckRenderer.vue';

function makeSelectableMock(): {
  mock: BoardInteraction;
  triggerSpy: ReturnType<typeof vi.fn>;
} {
  const triggerSpy = vi.fn();
  const mock = {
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
    isSelectableElement: (): boolean => true,
    isDisabledElement: (): string | false => false,
    canStartDrag: (): boolean => true,
    candidateLabel: (): string | null => null,
    isSelected: (): boolean => false,
    isHighlighted: (): boolean => false,
    isDraggedElement: (): boolean => false,
    isDropTarget: (): boolean => false,
    isDraggableSelectedElement: (): boolean => false,
    isValidTarget: (): boolean => false,
    isHoveredDropTarget: (): boolean => false,
    triggerElementSelect: triggerSpy,
    selectElement: vi.fn(),
    startDrag: vi.fn(),
    endDrag: vi.fn(),
    triggerDrop: vi.fn(),
    setValidElements: vi.fn(),
    setHoveredChoice: vi.fn(),
    clear: vi.fn(),
    setDropTargets: vi.fn(),
    setDraggableSelectedElement: vi.fn(),
    setHoveredDropTarget: vi.fn(),
    setCurrentAction: vi.fn(),
    setCurrentPick: vi.fn(),
    setChoiceSelectCallback: vi.fn(),
    triggerChoiceSelect: vi.fn(),
    consumeLastDroppedElementId: vi.fn(),
  } as unknown as BoardInteraction;
  return { mock, triggerSpy };
}

function mountWithInteraction(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  component: any,
  props: Record<string, unknown>,
  bi: BoardInteraction,
) {
  const Wrapper = defineComponent({
    setup() {
      provideBoardInteraction(bi);
    },
    render() {
      return h(component, props);
    },
  });
  return mount(Wrapper);
}

function makeCardElement(id = 1) {
  return { id, className: 'Card', name: 'ace-of-spades', attributes: {} };
}

function makePieceElement(id = 2) {
  return { id, className: 'Piece', name: 'white-knight', attributes: {} };
}

function makeDeckElement(id = 3) {
  return {
    id,
    className: 'Deck',
    name: 'draw-pile',
    attributes: {},
    children: [],
    childCount: 0,
  };
}

describe('CardRenderer — a11y (A11Y-01, A11Y-04)', () => {
  let triggerSpy: ReturnType<typeof vi.fn>;
  let bi: BoardInteraction;

  beforeEach(() => {
    const m = makeSelectableMock();
    bi = m.mock;
    triggerSpy = m.triggerSpy;
  });

  it('selectable card has role="button"', () => {
    const wrapper = mountWithInteraction(
      CardRenderer,
      { element: makeCardElement() },
      bi,
    );
    expect(wrapper.find('.card-container').attributes('role')).toBe('button');
  });

  it('selectable card has tabindex="0"', () => {
    const wrapper = mountWithInteraction(
      CardRenderer,
      { element: makeCardElement() },
      bi,
    );
    expect(wrapper.find('.card-container').attributes('tabindex')).toBe('0');
  });

  it('keydown Enter fires triggerElementSelect exactly once', async () => {
    const wrapper = mountWithInteraction(
      CardRenderer,
      { element: makeCardElement() },
      bi,
    );
    await wrapper.find('.card-container').trigger('keydown', { key: 'Enter' });
    expect(triggerSpy).toHaveBeenCalledTimes(1);
  });

  it('keydown Space fires triggerElementSelect exactly once', async () => {
    const wrapper = mountWithInteraction(
      CardRenderer,
      { element: makeCardElement() },
      bi,
    );
    await wrapper.find('.card-container').trigger('keydown', { key: ' ' });
    expect(triggerSpy).toHaveBeenCalledTimes(1);
  });
});

describe('PieceRenderer — a11y (A11Y-01, A11Y-04)', () => {
  let triggerSpy: ReturnType<typeof vi.fn>;
  let bi: BoardInteraction;

  beforeEach(() => {
    const m = makeSelectableMock();
    bi = m.mock;
    triggerSpy = m.triggerSpy;
  });

  it('selectable piece has role="button"', () => {
    const wrapper = mountWithInteraction(
      PieceRenderer,
      { element: makePieceElement() },
      bi,
    );
    expect(wrapper.find('.piece').attributes('role')).toBe('button');
  });

  it('selectable piece has tabindex="0"', () => {
    const wrapper = mountWithInteraction(
      PieceRenderer,
      { element: makePieceElement() },
      bi,
    );
    expect(wrapper.find('.piece').attributes('tabindex')).toBe('0');
  });

  it('keydown Enter fires triggerElementSelect exactly once', async () => {
    const wrapper = mountWithInteraction(
      PieceRenderer,
      { element: makePieceElement() },
      bi,
    );
    await wrapper.find('.piece').trigger('keydown', { key: 'Enter' });
    expect(triggerSpy).toHaveBeenCalledTimes(1);
  });
});

describe('DeckRenderer — a11y (A11Y-01, A11Y-04)', () => {
  let triggerSpy: ReturnType<typeof vi.fn>;
  let bi: BoardInteraction;

  beforeEach(() => {
    const m = makeSelectableMock();
    bi = m.mock;
    triggerSpy = m.triggerSpy;
  });

  it('selectable deck has role="button"', () => {
    const wrapper = mountWithInteraction(
      DeckRenderer,
      { element: makeDeckElement() },
      bi,
    );
    expect(wrapper.find('.deck-container').attributes('role')).toBe('button');
  });

  it('selectable deck has tabindex="0"', () => {
    const wrapper = mountWithInteraction(
      DeckRenderer,
      { element: makeDeckElement() },
      bi,
    );
    expect(wrapper.find('.deck-container').attributes('tabindex')).toBe('0');
  });

  it('keydown Enter fires triggerElementSelect exactly once', async () => {
    const wrapper = mountWithInteraction(
      DeckRenderer,
      { element: makeDeckElement() },
      bi,
    );
    await wrapper.find('.deck-container').trigger('keydown', { key: 'Enter' });
    expect(triggerSpy).toHaveBeenCalledTimes(1);
  });
});
