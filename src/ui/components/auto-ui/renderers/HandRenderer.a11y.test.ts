// @vitest-environment jsdom

import { describe, it, expect, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { mount } from '@vue/test-utils';
import HandRenderer from './HandRenderer.vue';
import {
  createBoardInteraction,
  provideBoardInteraction,
} from '../../../composables/useBoardInteraction.js';
import type { BoardInteraction } from '../../../composables/useBoardInteraction.js';
import { GAME_CONTEXT_KEYS } from '../../../composables/useGameContext.js';
import type { GameElement } from '../auto-ui-helpers.js';

function buildHandElement(children: GameElement[] = []): GameElement {
  return {
    id: 10,
    name: 'hand',
    className: 'Hand',
    attributes: {},
    children,
  };
}

function buildCardElement(id: number): GameElement {
  return { id, name: `card-${id}`, className: 'Card', attributes: {} };
}

function mountWithInteraction(
  element: GameElement,
  interaction: BoardInteraction,
  extraProvides: Record<string | symbol, unknown> = {},
) {
  const Parent = defineComponent({
    setup() {
      provideBoardInteraction(interaction);
    },
    render() {
      return h(HandRenderer, { element });
    },
  });

  return mount(Parent, {
    global: {
      provide: {
        playerSeat: 0,
        ...extraProvides,
      },
    },
  });
}

describe('HandRenderer a11y — role=group container', () => {
  it('hand container has role="group"', () => {
    const bi = createBoardInteraction();
    const wrapper = mountWithInteraction(buildHandElement([buildCardElement(1)]), bi);
    const container = wrapper.find('.hand-container');
    expect(container.exists()).toBe(true);
    expect(container.attributes('role')).toBe('group');
  });

  it('aria-label includes the live card count (1 card)', () => {
    const bi = createBoardInteraction();
    const wrapper = mountWithInteraction(buildHandElement([buildCardElement(1)]), bi);
    const label = wrapper.find('.hand-container').attributes('aria-label');
    expect(label).toMatch(/1\s+card/i);
  });

  it('aria-label reflects count when there are 3 cards', () => {
    const bi = createBoardInteraction();
    const cards = [buildCardElement(1), buildCardElement(2), buildCardElement(3)];
    const wrapper = mountWithInteraction(buildHandElement(cards), bi);
    const label = wrapper.find('.hand-container').attributes('aria-label');
    expect(label).toMatch(/3\s+cards/i);
  });

  it('aria-label reflects count when hand is empty (0 cards)', () => {
    const bi = createBoardInteraction();
    const wrapper = mountWithInteraction(buildHandElement([]), bi);
    const label = wrapper.find('.hand-container').attributes('aria-label');
    expect(label).toMatch(/0\s+cards/i);
  });
});

describe('HandRenderer a11y — selectable slot', () => {
  it('container has tabindex="0" when the whole hand is action-selectable', () => {
    const bi = createBoardInteraction();
    bi.setValidElements([{ id: 10, ref: { id: 10 } }], () => {});
    const wrapper = mountWithInteraction(buildHandElement([buildCardElement(1)]), bi);
    const container = wrapper.find('.hand-container');
    expect(container.attributes('tabindex')).toBe('0');
  });

  it('container has tabindex="-1" when hand is not action-selectable', () => {
    const bi = createBoardInteraction();
    const wrapper = mountWithInteraction(buildHandElement([buildCardElement(1)]), bi);
    const container = wrapper.find('.hand-container');
    expect(container.attributes('tabindex')).toBe('-1');
  });
});

function selectableHandWithSpy() {
  const bi = createBoardInteraction();
  bi.setValidElements([{ id: 10, ref: { id: 10 } }], () => {});
  const triggerSpy = vi.spyOn(bi, 'triggerElementSelect');
  const wrapper = mountWithInteraction(buildHandElement([buildCardElement(1)]), bi);
  return { container: wrapper.find('.hand-container'), triggerSpy };
}

describe('HandRenderer a11y — keyboard activation (Enter fires triggerElementSelect)', () => {
  it('keydown Enter on selectable container fires exactly one triggerElementSelect', async () => {
    const { container, triggerSpy } = selectableHandWithSpy();

    await container.trigger('keydown', { key: 'Enter' });

    expect(triggerSpy).toHaveBeenCalledTimes(1);
    expect(triggerSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: 10 }),
    );
  });

  it('keydown Space on selectable container fires exactly one triggerElementSelect', async () => {
    const { container, triggerSpy } = selectableHandWithSpy();

    await container.trigger('keydown', { key: ' ' });

    expect(triggerSpy).toHaveBeenCalledTimes(1);
  });

  it('keydown Enter when not selectable does NOT fire triggerElementSelect', async () => {
    const bi = createBoardInteraction();
    const triggerSpy = vi.spyOn(bi, 'triggerElementSelect');

    const wrapper = mountWithInteraction(buildHandElement([buildCardElement(1)]), bi);
    const container = wrapper.find('.hand-container');

    await container.trigger('keydown', { key: 'Enter' });

    expect(triggerSpy).not.toHaveBeenCalled();
  });
});

describe('HandRenderer — anchor attributes (105-02 structural-parity blocker fix)', () => {
  it('.hand-container carries data-bs-el-id matching the hand element id', () => {
    const bi = createBoardInteraction();
    const wrapper = mountWithInteraction(buildHandElement([buildCardElement(1)]), bi);
    const container = wrapper.find('.hand-container');
    expect(container.attributes('data-bs-el-id')).toBe('10');
  });

  it('.hand-container carries data-bs-el-name matching the hand element name', () => {
    const bi = createBoardInteraction();
    const wrapper = mountWithInteraction(buildHandElement([buildCardElement(1)]), bi);
    const container = wrapper.find('.hand-container');
    expect(container.attributes('data-bs-el-name')).toBe('hand');
  });

  it('anchor does not collide with existing :data-zone-id attribute', () => {
    const bi = createBoardInteraction();
    const wrapper = mountWithInteraction(buildHandElement([buildCardElement(1)]), bi);
    const container = wrapper.find('.hand-container');
    expect(container.attributes('data-bs-el-id')).toBe('10');
    expect(container.attributes('data-zone-id')).toBe('10');
  });
});

describe('HandRenderer — whose hand it is (#895, #1044)', () => {
  const opponentHand = (name: string) => ({
    id: 10,
    className: 'Hand',
    attributes: { player: { seat: 2, name } },
    children: [buildCardElement(1)],
  });
  const viewer = { [GAME_CONTEXT_KEYS.playerSeat]: ref(1) };

  it("names an unnamed opponent's hand by their seat, not the seat after it", () => {
    const wrapper = mountWithInteraction(opponentHand(''), createBoardInteraction(), viewer);
    expect(wrapper.find('.hand-label').text()).toBe("Player 2's Hand");
  });

  it("announces an opponent's hand as theirs, matching its header", () => {
    const wrapper = mountWithInteraction(opponentHand('Bob'), createBoardInteraction(), viewer);
    expect(wrapper.find('.hand-container').attributes('aria-label')).toBe("Bob's Hand, 1 cards");
  });

  it('announces the viewer\'s own hand as theirs', () => {
    const wrapper = mountWithInteraction(
      { ...opponentHand('Bob'), attributes: { player: { seat: 1, name: 'Ann' } } },
      createBoardInteraction(),
      viewer,
    );
    expect(wrapper.find('.hand-container').attributes('aria-label')).toBe('Your Hand, 1 cards');
  });
});
