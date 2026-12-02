// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { defineComponent, h } from 'vue';
import { mount } from '@vue/test-utils';
import {
  createBoardInteraction,
  provideBoardInteraction,
} from '../../../composables/useBoardInteraction.js';
import CardRenderer from './CardRenderer.vue';

type BoardInteractionInstance = ReturnType<typeof createBoardInteraction>;

function makeCard(id = 1) {
  return { id, className: 'Card', name: 'ace-of-spades', attributes: {} };
}

function mountCard(bi: BoardInteractionInstance, cardId = 1) {
  const Wrapper = defineComponent({
    setup() {
      provideBoardInteraction(bi);
    },
    render() {
      return h(CardRenderer, { element: makeCard(cardId) });
    },
  });
  return mount(Wrapper);
}

describe('drag-keyboard-parity — A11Y-01 keyboard primary path + drag progressive enhancement', () => {
  let bi: BoardInteractionInstance;
  let onSelectSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    bi = createBoardInteraction();
    onSelectSpy = vi.fn();
    bi.setValidElements([{ id: 1, ref: { id: 1 } }], onSelectSpy);
  });

  it('keyboard path: Enter on mounted CardRenderer triggers onElementSelect via useSelectable', async () => {
    const wrapper = mountCard(bi);
    await wrapper.find('.card-container').trigger('keydown', { key: 'Enter' });

    expect(onSelectSpy).toHaveBeenCalledTimes(1);
    expect(onSelectSpy).toHaveBeenCalledWith(1);
  });

  it('keyboard path: Space on mounted CardRenderer triggers onElementSelect via useSelectable', async () => {
    const wrapper = mountCard(bi);
    await wrapper.find('.card-container').trigger('keydown', { key: ' ' });

    expect(onSelectSpy).toHaveBeenCalledTimes(1);
    expect(onSelectSpy).toHaveBeenCalledWith(1);
  });

  it('keyboard path: non-activation keys (Tab, ArrowDown) do NOT trigger selection', async () => {
    const wrapper = mountCard(bi);
    await wrapper.find('.card-container').trigger('keydown', { key: 'Tab' });
    await wrapper.find('.card-container').trigger('keydown', { key: 'ArrowDown' });
    await wrapper.find('.card-container').trigger('keydown', { key: 'Escape' });

    expect(onSelectSpy).not.toHaveBeenCalled();
  });

  it('drag path: startDrag + setDropTargets + triggerDrop fires onDrop callback (progressive enhancement)', () => {
    const onDropSpy = vi.fn();
    const dropTarget = { id: 42, ref: { id: 42 } };

    bi.startDrag({ id: 1 });
    expect(bi.isDragging).toBe(true);
    expect(bi.isDraggedElement({ id: 1 })).toBe(true);

    bi.setDropTargets([dropTarget], onDropSpy);
    expect(bi.isDropTarget({ id: 42 })).toBe(true);
    expect(bi.isDropTarget({ id: 999 })).toBe(false);

    bi.triggerDrop({ id: 42 });

    expect(onDropSpy).toHaveBeenCalledTimes(1);
    expect(onDropSpy).toHaveBeenCalledWith(42);
    expect(bi.isDragging).toBe(false);
    expect(bi.dropTargets).toEqual([]);
  });

  it('drag path: dropping onto a non-target does NOT fire the onDrop callback', () => {
    const onDropSpy = vi.fn();
    bi.startDrag({ id: 1 });
    bi.setDropTargets([{ id: 42, ref: { id: 42 } }], onDropSpy);

    bi.triggerDrop({ id: 999 });

    expect(onDropSpy).not.toHaveBeenCalled();
    expect(bi.isDragging).toBe(true);
  });

  it('parity: keyboard and drag paths share the same boardInteraction state without cross-contamination', async () => {
    const keyboardSpy = vi.fn();
    bi.setValidElements([{ id: 1, ref: { id: 1 } }], keyboardSpy);

    const wrapper = mountCard(bi);
    await wrapper.find('.card-container').trigger('keydown', { key: 'Enter' });
    expect(keyboardSpy).toHaveBeenCalledTimes(1);

    keyboardSpy.mockClear();

    const onDropSpy = vi.fn();
    bi.setDropTargets([{ id: 99, ref: { id: 99 } }], onDropSpy);
    bi.startDrag({ id: 1 });
    bi.triggerDrop({ id: 99 });

    expect(onDropSpy).toHaveBeenCalledTimes(1);
    expect(onDropSpy).toHaveBeenCalledWith(99);
    expect(keyboardSpy).not.toHaveBeenCalled();
  });
});
