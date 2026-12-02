// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick, ref } from 'vue';
import { useActionController } from '../../composables/useActionController.js';
import type { EnrichedActionMetadata } from '../../composables/useActionController.js';
import ActionPanel from './ActionPanel.vue';
import CardRenderer from './renderers/CardRenderer.vue';
import { GAME_CONTEXT_KEYS } from '../../composables/useGameContext.js';

const goFishAskAction: EnrichedActionMetadata = {
  name: 'ask',
  prompt: 'Ask another player for cards',
  selections: [
    {
      name: 'target',
      type: 'choice',
      prompt: 'Choose a player to ask',
    },
    {
      name: 'rank',
      type: 'choice',
      prompt: 'Choose a rank to ask for',
    },
  ],
};

describe('GoFish ask interaction tests', () => {
  let sendAction: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    sendAction = vi.fn().mockResolvedValue({ success: true });
  });

  it('B1: Go Fish ask surfaces rank choices in footer after target auto-fills (Bug B closed by plan 02)', async () => {
    const fetchPickChoices = vi.fn(async (_action: string, selectionName: string) => {
      if (selectionName === 'target') {
        return {
          success: true,
          choices: [
            {
              value: 2,
              display: 'Player 2',
              refs: [{ ref: { id: 99 }, role: 'target' as const }],
            },
          ],
        };
      }
      if (selectionName === 'rank') {
        return {
          success: true,
          choices: [
            { value: 'A', display: 'Aces',   refs: [{ ref: { id: 10 }, role: 'target' as const }] },
            { value: '7', display: 'Sevens', refs: [{ ref: { id: 11 }, role: 'target' as const }] },
            { value: 'K', display: 'Kings',  refs: [{ ref: { id: 12 }, role: 'target' as const }] },
          ],
        };
      }
      return { success: true, choices: [] };
    });

    const controller = useActionController({
      sendAction,
      availableActions: ref(['ask']),
      actionMetadata: ref({ ask: goFishAskAction }),
      isMyTurn: ref(true),
      autoFill: true,
      autoExecute: false,
      fetchPickChoices,
    });

    await controller.start('ask');
    await nextTick();

    expect(controller.currentPick.value?.name).toBe('rank');
    expect(controller.currentChoices.value.length).toBe(3);
    expect(controller.validElements.value).toEqual([]);

    const wrapper = mount(ActionPanel, {
      global: {
        provide: { [GAME_CONTEXT_KEYS.actionController as symbol]: controller },
      },
      props: {
        availableActions: ['ask'],
        isMyTurn: true,
        autoFill: false,
      },
    });

    await nextTick();

    expect(wrapper.text()).not.toContain('No options available');

    expect(wrapper.text()).toContain('Aces');
    expect(wrapper.text()).toContain('Sevens');
    expect(wrapper.text()).toContain('Kings');

    expect(fetchPickChoices).toHaveBeenCalledWith('ask', 'target', expect.any(Number), expect.any(Object));
    expect(fetchPickChoices).toHaveBeenCalledWith('ask', 'rank', expect.any(Number), expect.any(Object));
  });

  it('B2: PRESENT-02 — opponent hand renders back.svg with anonymized negative id; no face URL leaks', async () => {
    // The engine also drops the face from $images; it is kept here to prove the renderer shows only the back.
    const hiddenOpponentCard = {
      id: -42,
      name: 'Card',
      className: 'Card',
      attributes: {
        __hidden: true,
        $images: {
          face: '/cards/face/AS.svg',
          back: '/cards/back.svg',
        },
      },
    };

    const wrapper = mount(CardRenderer, {
      props: {
        element: hiddenOpponentCard,
      },
    });

    await nextTick();

    // Check the img src, not wrapper.html(): template comments contain the word face.
    const img = wrapper.find('img');
    expect(img.exists()).toBe(true);

    expect(img.attributes('src')).toBe('/cards/back.svg');

    expect(img.attributes('src')).not.toContain('/cards/face/');
    expect(img.attributes('src')).not.toContain('AS.svg');

    const container = wrapper.find('[data-element-id]');
    expect(container.exists()).toBe(true);
    const renderedId = Number(container.attributes('data-element-id'));
    expect(renderedId).toBeLessThan(0);
    expect(renderedId).toBe(-42);
  });
});

describe('GoFish tutorial ask-for-rank — auto-fill scoping (board-path parity)', () => {
  const fetchPickChoices = vi.fn(async (_action: string, selectionName: string) => {
    if (selectionName === 'target') {
      return { success: true, choices: [
        { value: 2, display: 'Player 2', refs: [{ ref: { id: 99 }, role: 'target' as const }] },
      ] };
    }
    if (selectionName === 'rank') {
      return { success: true, choices: [
        { value: '7', display: 'Sevens', refs: [{ ref: { id: 11 }, role: 'target' as const }] },
      ] };
    }
    return { success: true, choices: [] };
  });

  function makeController(tutorialStep: Record<string, unknown> | undefined) {
    return useActionController({
      sendAction: vi.fn().mockResolvedValue({ success: true }),
      availableActions: ref(['ask']),
      actionMetadata: ref({ ask: goFishAskAction }),
      isMyTurn: ref(true),
      autoFill: true,
      autoExecute: false,
      fetchPickChoices,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      tutorialStep: ref(tutorialStep) as any,
    });
  }

  it('FIXED: with suppressAutoFillFor:rank, the single opponent auto-fills → pick advances to rank (board click reachable)', async () => {
    const controller = makeController({
      id: 'ask-for-rank',
      gate: { action: 'ask' },
      suppressAutoFill: true,
      suppressAutoFillFor: 'rank',
    });
    await controller.start('ask');
    await nextTick();
    expect(controller.currentPick.value?.name).toBe('rank');
  });

  it('BUG GUARD: action-wide suppressAutoFill (no scope) leaves the action stuck on target (board click would be dead)', async () => {
    const controller = makeController({
      id: 'ask-for-rank',
      gate: { action: 'ask' },
      suppressAutoFill: true,
    });
    await controller.start('ask');
    await nextTick();
    expect(controller.currentPick.value?.name).toBe('target');
  });
});
