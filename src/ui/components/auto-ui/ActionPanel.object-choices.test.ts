// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { defineComponent, h } from 'vue';
import { mount, type VueWrapper } from '@vue/test-utils';
import ActionPanel from './ActionPanel.vue';
import { GAME_CONTEXT_KEYS } from '../../composables/useGameContext.js';
import { BOARD_INTERACTION_KEY } from '../../composables/useBoardInteraction.js';
import { mountLiveSeat, settle } from '../../composables/table-wiring.test-helper.js';
import { Game, Player, Action, actionStep, type GameOptions } from '../../../engine/index.js';

interface Leg { from: string; to: string }

const NORTH: Leg = { from: 'harbor', to: 'north' };
const SOUTH: Leg = { from: 'harbor', to: 'south' };
const display = (leg: Leg) => `${leg.from === 'harbor' ? 'Harbor' : 'Market'} to ${leg.to}`;

class TravelGame extends Game<TravelGame, Player> {
  travelled: Leg[] = [];

  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create<TravelGame>('travel')
        .chooseFrom('leg', { prompt: 'Choose a leg', choices: [NORTH, SOUTH], display })
        .execute((args, ctx) => {
          (ctx.game as TravelGame).travelled.push({ ...(args.leg as Leg) });
          return { success: true };
        }),
    );
    this.setFlow({
      root: actionStep({ actions: ['travel'], player: (ctx) => ctx.game.getPlayer(1)!, repeatUntil: () => false, maxMoves: 10 }),
    });
  }
}

const mounted: VueWrapper[] = [];
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount();
});

async function travelTable(seed: string) {
  const { session, wiring, board, seatState } = await mountLiveSeat(TravelGame, seed, mounted, { withPickStep: true });
  const Host = defineComponent({
    setup: () => () =>
      h(ActionPanel, {
        availableActions: seatState.value.availableActions ?? [],
        actionMetadata: wiring.actionMetadata.value,
        isMyTurn: true,
      }),
  });
  const panel = mount(Host, {
    global: {
      provide: {
        [GAME_CONTEXT_KEYS.actionController as symbol]: wiring.controller,
        [BOARD_INTERACTION_KEY as symbol]: board,
      },
    },
  });
  mounted.push(panel);
  await settle();
  return { session, controller: wiring.controller, panel };
}

function choiceLabels(panel: VueWrapper): string[] {
  return panel.findAll('.choice-btn:not(.skip-btn)').map((b) => b.text());
}

function buttonFor(panel: VueWrapper, label: string): HTMLElement {
  const button = panel.findAll('.choice-btn:not(.skip-btn)').find((b) => b.text() === label);
  expect(button, `the panel should offer "${label}"`).toBeTruthy();
  return button!.element as HTMLElement;
}

describe('object-valued choices in the Action Panel (#563)', () => {
  it('renders each object choice as its own item, and pressing each plays that choice', async () => {
    const { session, controller, panel } = await travelTable('bs563');

    for (const label of ['Harbor to north', 'Harbor to south']) {
      await controller.start('travel');
      await settle();
      expect(choiceLabels(panel)).toEqual(['Harbor to north', 'Harbor to south']);
      buttonFor(panel, label).click();
      await settle();
    }

    expect(controller.lastError.value).toBeNull();
    expect(session.readGame().travelled).toEqual([NORTH, SOUTH]);
  });
});
