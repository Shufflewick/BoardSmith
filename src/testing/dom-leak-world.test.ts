// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { defineComponent, h, type PropType } from 'vue';

import { createTestWorld } from './test-world.js';
import { assertNoHiddenInfoLeak, renderAsSeat } from './dom-leak.js';
import { codewordOf, keeperOf, vaultBundle } from './test-world.test-helper.js';
import { useBoardInteraction } from '../ui/composables/useBoardInteraction.js';
import type { ElementJSON } from '../engine/index.js';

const WATCHER = 2;

function nodesOf(node: ElementJSON | null | undefined): ElementJSON[] {
  if (!node) return [];
  return [node, ...(node.children ?? []).flatMap((child) => nodesOf(child))];
}

function room(node: ElementJSON) {
  const attributes = (node.attributes ?? {}) as { codeword?: string; keeper?: string };
  return h('div', {
    class: 'room',
    'data-element-id': String(node.id),
    'aria-label': attributes.codeword ?? node.name ?? 'a locked room',
    title: attributes.keeper ?? '',
  });
}

const VaultBoard = defineComponent({
  name: 'VaultBoard',
  props: {
    gameView: { type: Object as PropType<ElementJSON | null>, default: null },
    playerSeat: { type: Number, default: 0 },
    isMyTurn: { type: Boolean, default: false },
    availableActions: { type: Array as PropType<string[]>, default: () => [] },
  },
  setup(props) {
    const interaction = useBoardInteraction();
    return () =>
      h('div', { class: 'board', 'data-open-action': interaction.currentAction ?? 'none' }, [
        ...nodesOf(props.gameView).map(room),
        h('ul', props.availableActions.map((name) => h('li', { 'data-action': name }, name))),
      ]);
  },
});

const LeakyVaultBoard = defineComponent({
  name: 'LeakyVaultBoard',
  props: {
    gameView: { type: Object as PropType<ElementJSON | null>, default: null },
    playerSeat: { type: Number, default: 0 },
    worldDigest: { type: Array as PropType<ElementJSON[]>, default: () => [] },
  },
  setup(props) {
    useBoardInteraction();
    return () =>
      h('div', { class: 'board' }, [
        ...nodesOf(props.gameView).map(room),
        h(
          'aside',
          { class: 'digest' },
          props.worldDigest.map((node) =>
            h('div', {
              'data-element-id': String(node.id),
              'aria-label': String((node.attributes as { codeword?: string }).codeword ?? ''),
            }),
          ),
        ),
      ]);
  },
});

describe('assertNoHiddenInfoLeak, aimed at a persistent world', () => {
  it('catches a world board that paints another seat’s vault, by the secret’s own name', async () => {
    const world = await createTestWorld({ definition: vaultBundle() });
    await world.take(1, 'stash');

    await expect(
      assertNoHiddenInfoLeak(world, WATCHER, {
        component: LeakyVaultBoard,
        componentProps: { worldDigest: await world.unredactedElements() },
      }),
    ).rejects.toThrow(new RegExp(`Hidden-info leak: "${codewordOf(1)}"`));

    await world.close();
  });

  it('catches it through a second surface too, so one board’s habit is not the whole proof', async () => {
    const world = await createTestWorld({ definition: vaultBundle() });

    // `keeper` rides a `title`, not an `aria-label`, so a gate reading only one attribute would miss it.
    const KeeperOnlyBoard = defineComponent({
      name: 'KeeperOnlyBoard',
      props: { gameView: { type: Object as PropType<ElementJSON | null>, default: null } },
      setup() {
        return () =>
          h('div', { class: 'board' }, [
            h('span', { title: keeperOf(3) }, 'the far vault'),
          ]);
      },
    });

    await expect(
      assertNoHiddenInfoLeak(world, WATCHER, { component: KeeperOnlyBoard }),
    ).rejects.toThrow(new RegExp(`Hidden-info leak: "${keeperOf(3)}"`));

    await world.close();
  });

  it('passes the same world when the board renders only what its frame carries', async () => {
    const world = await createTestWorld({ definition: vaultBundle() });
    await world.take(1, 'stash');
    await world.take(WATCHER, 'stash');
    await world.take(3, 'post');

    await expect(
      assertNoHiddenInfoLeak(world, WATCHER, { component: VaultBoard }),
    ).resolves.toBeUndefined();

    await world.close();
  });

  it('mounts the real board with the shell’s board interaction and this seat’s own frame', async () => {
    const world = await createTestWorld({ definition: vaultBundle() });
    await world.take(WATCHER, 'stash');

    const wrapper = await renderAsSeat(world, WATCHER, { component: VaultBoard });
    try {
      expect(wrapper.find('.board').exists()).toBe(true);
      expect(wrapper.html()).toContain(codewordOf(WATCHER));
      expect(wrapper.html()).not.toContain(codewordOf(1));
      expect(wrapper.props('availableActions')).toEqual(
        expect.arrayContaining(['stash', 'post']),
      );
      expect(wrapper.props('isMyTurn')).toBe(true);
    } finally {
      wrapper.unmount();
    }

    await world.close();
  });
});
