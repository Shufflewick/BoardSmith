// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { ref, type Ref } from 'vue';
import type { VueWrapper } from '@vue/test-utils';
import { Game, Player, Action, actionStep, type GameOptions } from '../../engine/index.js';
import type { PlayerGameState } from '../../session/types.js';
import { createBoardInteraction } from './useBoardInteraction.js';
import { mountTableWiring, settle, startTable } from './table-wiring.test-helper.js';

class AllocateGame extends Game<AllocateGame, Player> {
  allocated: string[][] = [];

  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create('allocate')
        .chooseFrom('allocations', {
          choices: () => ['wyvern'],
          multiSelect: () => ({ min: 0, max: 0 }),
        })
        .execute((args, ctx) => {
          (ctx.game as AllocateGame).allocated.push(args.allocations as string[]);
          return { success: true };
        }),
    );
    this.setFlow({
      root: actionStep({ actions: ['allocate'], player: (ctx) => ctx.game.getPlayer(1)! }),
    });
  }
}

const mounted: VueWrapper[] = [];
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount();
});

describe('auto mode on a sole multiSelect whose max is 0 (#1562)', () => {
  it('answers the pick with the empty list, once', async () => {
    const session = await startTable(AllocateGame, 'bs1562');
    const send = vi.spyOn(session, 'send');
    const seatState = ref(session.playerState(1)) as Ref<PlayerGameState>;
    const { wiring, wrapper } = mountTableWiring({
      session: () => session,
      seat: 1,
      seatState,
      boardInteraction: createBoardInteraction(),
      autoEndTurn: true,
      // A table broadcasts only a state an action changed; a refused one sends none.
      afterPerform: () => { if (session.readGame().allocated.length) seatState.value = session.playerState(1); },
    });
    mounted.push(wrapper);
    await settle();

    const actions = send.mock.calls.filter(([, op]) => op.type === 'action');
    expect(actions.map(([, op]) => op.type === 'action' && op.args)).toEqual([{ allocations: [] }]);
    expect(wiring.controller.lastError.value).toBeNull();
    expect(session.readGame().allocated).toEqual([[]]);
  });
});

class PlayCardGame extends Game<PlayCardGame, Player> {
  played: Array<{ card: string; targets: string[] }> = [];

  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create('playCard')
        .chooseFrom('card', { choices: ['No target', 'Needs target'] })
        .chooseFrom('targets', {
          autoFill: false,
          choices: ({ args }) => (args.card === 'Needs target' ? ['Base'] : []),
          multiSelect: ({ args }) => (args.card === 'Needs target' ? { min: 1, max: 1 } : { min: 0, max: 0 }),
        })
        .execute((args, ctx) => {
          (ctx.game as PlayCardGame).played.push({ card: args.card as string, targets: args.targets as string[] });
          return { success: true };
        }),
    );
    this.setFlow({
      root: actionStep({ actions: ['playCard'], player: (ctx) => ctx.game.getPlayer(1)! }),
    });
  }
}

describe('a required list pick held back by autoFill: false whose max is 0 (#1919)', () => {
  async function chooseCard(card: string) {
    const session = await startTable(PlayCardGame, 'bs1919');
    const seatState = ref(session.playerState(1)) as Ref<PlayerGameState>;
    const { wiring, wrapper } = mountTableWiring({
      session: () => session,
      seat: 1,
      seatState,
      boardInteraction: createBoardInteraction(),
      autoEndTurn: true,
      afterPerform: () => { seatState.value = session.playerState(1); },
    });
    mounted.push(wrapper);
    await settle();
    await wiring.controller.start('playCard');
    await wiring.controller.fill('card', card);
    await settle();
    return { session, wiring };
  }

  it('is answered with the empty list when the earlier pick leaves it nothing to take', async () => {
    const { session } = await chooseCard('No target');

    expect(session.readGame().played).toEqual([{ card: 'No target', targets: [] }]);
  });

  it('still waits for the player when the earlier pick makes it take an entry', async () => {
    const { session, wiring } = await chooseCard('Needs target');

    expect(session.readGame().played).toEqual([]);
    expect(wiring.controller.currentPick.value?.name).toBe('targets');
    expect(wiring.controller.lastError.value).toBeNull();
  });
});
