// @vitest-environment jsdom
import { setImmediate } from 'node:timers/promises';
import { describe, it, expect, afterEach } from 'vitest';
import { defineComponent, h, onMounted, type PropType } from 'vue';

import { createTestWorld, type TestWorld } from './test-world.js';
import { assertNoHiddenInfoLeak, renderAsSeat } from './dom-leak.js';
import { vaultBundle } from './test-world.test-helper.js';
import { makeSecretHandGame } from './dom-leak.test-helper.js';
import { rejectionMessage } from './rejection.test-helper.js';
import type { ElementJSON } from '../engine/index.js';

const LATE_FAILURE = 'the board asked the store for a partition it was never sent';

function unhandledRejections(): { seen: unknown[]; stop: () => void } {
  const seen: unknown[] = [];
  const onRejection = (reason: unknown): void => {
    seen.push(reason);
  };
  process.on('unhandledRejection', onRejection);
  return { seen, stop: () => process.off('unhandledRejection', onRejection) };
}

// One event-loop turn: Node reports a microtask's unhandled rejection before it ends.
async function settle(): Promise<void> {
  await setImmediate();
}

const LateFailingBoard = defineComponent({
  name: 'LateFailingBoard',
  props: {
    gameView: { type: Object as PropType<ElementJSON | null>, default: null },
    playerSeat: { type: Number, default: 0 },
  },
  setup() {
    onMounted(async () => {
      await Promise.resolve();
      throw new Error(LATE_FAILURE);
    });
    return () => h('div', { class: 'board' }, 'painted');
  },
});

describe('a board that fails after it rendered', () => {
  const escaped = unhandledRejections();
  afterEach(() => {
    escaped.seen.length = 0;
  });

  async function reachesTheCaller(call: (world: TestWorld) => Promise<unknown>): Promise<string> {
    const world = await createTestWorld({ definition: vaultBundle() });
    const failure = await rejectionMessage(call(world));

    await settle();
    expect(escaped.seen).toEqual([]);
    await world.close();
    return failure;
  }

  it('renderAsSeat raises it to the caller rather than to the process', async () => {
    const failure = await reachesTheCaller((world) =>
      renderAsSeat(world, 2, { component: LateFailingBoard }),
    );

    expect(failure).toContain(LATE_FAILURE);
  });

  it('assertNoHiddenInfoLeak fails the assertion rather than resolving clean', async () => {
    const failure = await reachesTheCaller((world) =>
      assertNoHiddenInfoLeak(world, 2, { component: LateFailingBoard }),
    );

    expect(failure).toContain(LATE_FAILURE);
  });

  it('says what happened and why it is being raised here', async () => {
    const failure = await reachesTheCaller((world) =>
      assertNoHiddenInfoLeak(world, 2, { component: LateFailingBoard }),
    );

    expect(failure).toContain('seat 2');
    expect(failure).toContain('after it rendered');
    expect(failure).toContain('unhandled rejection');
  });

  it('carries the same deferred failure on a table, not only on a world', async () => {
    const game = makeSecretHandGame('bs267-deferred-failure');

    await expect(
      assertNoHiddenInfoLeak(game, 1, { component: LateFailingBoard }),
    ).rejects.toThrow(new RegExp(LATE_FAILURE));

    await settle();
    expect(escaped.seen).toEqual([]);
  });

  it('leaves a board that renders cleanly alone', async () => {
    const world = await createTestWorld({ definition: vaultBundle() });
    const Clean = defineComponent({
      name: 'CleanBoard',
      props: { gameView: { type: Object as PropType<ElementJSON | null>, default: null } },
      setup: () => () => h('div', { class: 'board' }, 'painted'),
    });

    const wrapper = await renderAsSeat(world, 2, { component: Clean });
    expect(wrapper.find('.board').exists()).toBe(true);
    wrapper.unmount();

    await settle();
    expect(escaped.seen).toEqual([]);
    await world.close();
  });
});

describe('a subject that holds nothing', () => {
  it('is refused rather than reported clean', async () => {
    const empty = {
      getPlayerView: () => ({
        state: { id: 0, className: 'Nothing', attributes: {}, phase: 'started' as const, isFinished: false, settings: {} },
      }),
      unredactedElements: () => [],
    };

    await expect(assertNoHiddenInfoLeak(empty, 1)).rejects.toThrow(/holds no elements/);
  });
});
