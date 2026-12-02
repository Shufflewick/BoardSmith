// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { defineComponent, h, inject, type InjectionKey, type PropType } from 'vue';
import { Card } from '../engine/index.js';
import type { UseActionControllerReturn } from '../ui/composables/useActionControllerTypes.js';
import { useBoardInteraction } from '../ui/composables/useBoardInteraction.js';
import { useActionHolds } from '../ui/composables/actionHolds.js';
import { makeSecretHandGame, TargetBoard, type ViewNode } from './dom-leak.test-helper.js';
import { assertNoHiddenInfoLeak, preloadSeatRenderer, renderAsSeat } from './dom-leak.js';
import { unmountAfterEach } from './unmount-after-each.test-helper.js';

await preloadSeatRenderer();

const makeGame = () => makeSecretHandGame('open-action');

const PositionalTargetBoard = defineComponent({
  name: 'PositionalTargetBoard',
  props: { gameView: { type: Object as PropType<ViewNode | null>, default: null } },
  setup() {
    const interaction = useBoardInteraction();
    return () =>
      h(
        'div',
        { class: 'board' },
        interaction.validElements.map((target, index) =>
          h('button', { class: 'target', 'data-element-id': String(target.id), 'aria-label': `card ${index + 1}` }),
        ),
      );
  },
});

const REPLAY_HOLD = 'Guessing waits until the replay ends.';

const ReplayOnGuessBoard = defineComponent({
  name: 'ReplayOnGuessBoard',
  props: { gameView: { type: Object as PropType<ViewNode | null>, default: null } },
  setup() {
    const interaction = useBoardInteraction();
    useActionHolds(() => (interaction.currentAction === 'guess' ? { guess: REPLAY_HOLD } : null));
    return () => h('div', { class: 'board' });
  },
});

const { track } = unmountAfterEach();

describe('assertNoHiddenInfoLeak with an action open (#405)', () => {
  it('passes the board of the seat whose turn it is not, where no target is drawn', async () => {
    await expect(assertNoHiddenInfoLeak(makeGame(), 2, { component: TargetBoard })).resolves.toBeUndefined();
  });

  it('catches the same label before any action opens, where the board offers what guess starts with (#1192)', async () => {
    await expect(assertNoHiddenInfoLeak(makeGame(), 1, { component: TargetBoard }))
      .rejects.toThrow(/Hidden-info leak: "King" \(attribute "rank"\)/);
  });

  it("catches a target labelled with a face the seat cannot see, once the action is open", async () => {
    await expect(
      assertNoHiddenInfoLeak(makeGame(), 1, { component: TargetBoard, startAction: { name: 'guess' } }),
    ).rejects.toThrow(/Hidden-info leak: "King" \(attribute "rank"\)/);
  });

  it('passes a blind pick whose display would name the hidden face, which the engine labels instead (#1293)', async () => {
    await expect(
      assertNoHiddenInfoLeak(makeGame(), 1, { component: TargetBoard, startAction: { name: 'peek' } }),
    ).resolves.toBeUndefined();
  });

  it('passes the same open action on a board that does not name its targets by their faces', async () => {
    await expect(
      assertNoHiddenInfoLeak(makeGame(), 1, { component: PositionalTargetBoard, startAction: { name: 'guess' } }),
    ).resolves.toBeUndefined();
  });

  it('refuses an action the seat cannot take, saying which and why', async () => {
    await expect(
      assertNoHiddenInfoLeak(makeGame(), 2, { component: TargetBoard, startAction: { name: 'peek' } }),
    ).rejects.toThrow(/could not open "peek" for seat 2/);
  });

  it("says a hold cancelled the open action, in the hold's own words (#1461)", async () => {
    await expect(
      assertNoHiddenInfoLeak(makeGame(), 1, { component: ReplayOnGuessBoard, startAction: { name: 'guess' } }),
    ).rejects.toThrow(`"guess" did not stay open for seat 1: ${REPLAY_HOLD}.`);
  });

  it('refuses an action with nothing to choose, which completes rather than staying open', async () => {
    await expect(
      assertNoHiddenInfoLeak(makeGame(), 1, { component: TargetBoard, startAction: { name: 'pass' } }),
    ).rejects.toThrow(/"pass" did not stay open for seat 1/);
  });
});

describe('renderAsSeat with an action open (#405)', () => {
  it("hands back the board with the action open and the game's own targets drawn", async () => {
    const game = makeGame();
    const wrapper = track(await renderAsSeat(game, 1, { component: TargetBoard, startAction: { name: 'peek' } }));

    const secondSeatCard = game.game.all(Card).find((card) => card.name === '2-secret-card')!;
    const placeholders = new Map<number, number>();
    game.game.toJSONForPlayer(1, placeholders);
    expect(wrapper.findAll('.target').map((target) => target.attributes('data-element-id'))).toEqual([
      String(placeholders.get(secondSeatCard.id)),
    ]);
    expect(placeholders.get(secondSeatCard.id)).toBeLessThan(0);
  });
});

const TABLE_SKIN: InjectionKey<string> = Symbol('table-skin');

const SkinnedBoard = defineComponent({
  name: 'SkinnedBoard',
  props: {
    gameView: { type: Object as PropType<ViewNode | null>, default: null },
    actionController: { type: Object as PropType<UseActionControllerReturn>, required: true },
  },
  setup() {
    const skin = inject(TABLE_SKIN, undefined);
    if (skin === undefined) throw new Error('SkinnedBoard was mounted without a table skin');
    return () => h('div', { class: 'board', 'data-skin': skin });
  },
});

describe('assertNoHiddenInfoLeak forwards provide (#405)', () => {
  it('mounts a board with what the caller provides', async () => {
    await expect(
      assertNoHiddenInfoLeak(makeGame(), 1, { component: SkinnedBoard, provide: { [TABLE_SKIN]: 'felt' } }),
    ).resolves.toBeUndefined();
  });
});
