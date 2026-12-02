// @vitest-environment jsdom

import { describe, it, expect } from 'vitest';
import { defineComponent, h } from 'vue';
import { mount } from '@vue/test-utils';
import {
  provideBoardInteraction,
  type BoardInteraction,
} from '../../../composables/useBoardInteraction.js';
import PieceRenderer from './PieceRenderer.vue';
import SpaceRenderer from './SpaceRenderer.vue';
import DieRenderer from './DieRenderer.vue';
import CardRenderer from './CardRenderer.vue';

function makeSelectableMock(): BoardInteraction {
  return {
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
    triggerElementSelect: () => {},
    selectElement: () => {},
    startDrag: () => true,
    endDrag: () => {},
    triggerDrop: () => {},
    setValidElements: () => {},
    setHoveredChoice: () => {},
    clear: () => {},
    setDropTargets: () => {},
    setDraggableSelectedElement: () => {},
    setHoveredDropTarget: () => {},
    setCurrentAction: () => {},
    setCurrentPick: () => {},
    setChoiceSelectCallback: () => {},
    triggerChoiceSelect: () => {},
    consumeLastDroppedElementId: () => {},
  } as unknown as BoardInteraction;
}

function mountWithInteraction(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  component: any,
  props: Record<string, unknown>,
  bi: BoardInteraction,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mountOptions: Record<string, any> = {},
) {
  const Wrapper = defineComponent({
    setup() {
      provideBoardInteraction(bi);
    },
    render() {
      return h(component, props);
    },
  });
  return mount(Wrapper, mountOptions);
}

const ELEMENT_ID = 42;

describe('PieceRenderer — DEV-01 devtools attrs', () => {
  const element = {
    id: ELEMENT_ID,
    className: 'Piece',
    name: 'white-knight',
    attributes: {},
  };

  it('root has data-bs-el-id matching String(element.id)', () => {
    const wrapper = mountWithInteraction(PieceRenderer, { element }, makeSelectableMock());
    const root = wrapper.find('.piece').element;
    expect(root.getAttribute('data-bs-el-id')).toBe(String(ELEMENT_ID));
  });

  it('root has data-element-id (FLIP alias present)', () => {
    const wrapper = mountWithInteraction(PieceRenderer, { element }, makeSelectableMock());
    const root = wrapper.find('.piece').element;
    expect(root.getAttribute('data-element-id')).not.toBeNull();
  });

  it('root has data-bs-el-name when element carries a name', () => {
    const wrapper = mountWithInteraction(PieceRenderer, { element }, makeSelectableMock());
    const root = wrapper.find('.piece').element;
    expect(root.getAttribute('data-bs-el-name')).toBe(element.name);
  });
});

describe('SpaceRenderer — DEV-01 devtools attrs', () => {
  const element = {
    id: ELEMENT_ID,
    className: 'Space',
    name: 'test-space',
    attributes: {},
    children: [],
    childCount: 0,
  };

  it('root has data-bs-el-id matching String(element.id)', () => {
    const wrapper = mountWithInteraction(SpaceRenderer, { element }, makeSelectableMock());
    const root = wrapper.find('.space-container').element;
    expect(root.getAttribute('data-bs-el-id')).toBe(String(ELEMENT_ID));
  });

  it('root has data-element-id (FLIP alias present)', () => {
    const wrapper = mountWithInteraction(SpaceRenderer, { element }, makeSelectableMock());
    const root = wrapper.find('.space-container').element;
    expect(root.getAttribute('data-element-id')).not.toBeNull();
  });

  it('root has data-bs-el-name when element carries a name', () => {
    const wrapper = mountWithInteraction(SpaceRenderer, { element }, makeSelectableMock());
    const root = wrapper.find('.space-container').element;
    expect(root.getAttribute('data-bs-el-name')).toBe(element.name);
  });
});

// Die3D is stubbed because its WebGL and canvas needs fail in jsdom.

const DIE_STUB_OPTIONS = {
  global: { stubs: { Die3D: { template: '<div class="stub-die3d"></div>' } } },
};

describe('DieRenderer — DEV-01 devtools attrs', () => {
  const element = {
    id: ELEMENT_ID,
    className: 'Die',
    name: 'test-die',
    attributes: { sides: 6, value: 3 },
  };

  it('root has data-bs-el-id matching String(element.id)', () => {
    const wrapper = mountWithInteraction(
      DieRenderer, { element }, makeSelectableMock(), DIE_STUB_OPTIONS,
    );
    const root = wrapper.find('.die-container').element;
    expect(root.getAttribute('data-bs-el-id')).toBe(String(ELEMENT_ID));
  });

  it('root has data-element-id (FLIP alias present)', () => {
    const wrapper = mountWithInteraction(
      DieRenderer, { element }, makeSelectableMock(), DIE_STUB_OPTIONS,
    );
    const root = wrapper.find('.die-container').element;
    expect(root.getAttribute('data-element-id')).not.toBeNull();
  });

  it('root has data-bs-el-name when element carries a name', () => {
    const wrapper = mountWithInteraction(
      DieRenderer, { element }, makeSelectableMock(), DIE_STUB_OPTIONS,
    );
    const root = wrapper.find('.die-container').element;
    expect(root.getAttribute('data-bs-el-name')).toBe(element.name);
  });
});

describe('CardRenderer — DEV-01 devtools attrs', () => {
  const element = {
    id: ELEMENT_ID,
    className: 'Card',
    name: 'ace-of-spades',
    attributes: {},
  };

  it('root has data-bs-el-id matching String(element.id)', () => {
    const wrapper = mountWithInteraction(CardRenderer, { element }, makeSelectableMock());
    const root = wrapper.find('.card-container').element;
    expect(root.getAttribute('data-bs-el-id')).toBe(String(ELEMENT_ID));
  });

  it('root has data-element-id (FLIP alias present)', () => {
    const wrapper = mountWithInteraction(CardRenderer, { element }, makeSelectableMock());
    const root = wrapper.find('.card-container').element;
    expect(root.getAttribute('data-element-id')).not.toBeNull();
  });

  it('root has no data-bs-el-notation when the card has no notation', () => {
    const wrapper = mountWithInteraction(CardRenderer, { element }, makeSelectableMock());
    const root = wrapper.find('.card-container').element;
    expect(root.hasAttribute('data-bs-el-notation')).toBe(false);
  });

  it('root has data-bs-el-name when element carries a name', () => {
    const wrapper = mountWithInteraction(CardRenderer, { element }, makeSelectableMock());
    const root = wrapper.find('.card-container').element;
    expect(root.getAttribute('data-bs-el-name')).toBe(element.name);
  });
});
