// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { ref, type Ref } from 'vue';
import type { VueWrapper } from '@vue/test-utils';
import { Game, Player, Action, actionStep, type GameOptions } from '../../engine/index.js';
import type { PlayerGameState } from '../../session/types.js';
import { createBoardInteraction } from './useBoardInteraction.js';
import { mountTableWiring, settle, startTable } from './table-wiring.test-helper.js';

const FITS: Record<string, string[]> = { Ring: ['Finger'], Sword: ['Left hand', 'Right hand'] };
const slotsToAsk = (card: unknown): string[] => {
  const fits = FITS[String(card)] ?? [];
  return fits.length > 1 ? fits : [];
};

class EquipGame extends Game<EquipGame, Player> {
  equipped: Array<Record<string, unknown>> = [];

  constructor(options: GameOptions) {
    super(options);
    const equip = (args: Record<string, unknown>, game: EquipGame) => { game.equipped.push({ ...args }); };
    this.registerActions(
      Action.create<EquipGame>('equip')
        .chooseFrom('card', { choices: ['Ring', 'Sword'] })
        .chooseFrom('slot', {
          prompt: 'Which slot?',
          choices: ({ args }) => slotsToAsk(args.card),
          // Reads the card without a guard, as a game would: it is asked only once the card is picked.
          optional: ({ args }) => FITS[args.card as string]!.length < 2,
        })
        .execute((args, ctx) => equip(args, ctx.game)),
      Action.create<EquipGame>('stash')
        .chooseFrom('card', { choices: ['Ring', 'Sword'] })
        .chooseFrom('slot', { prompt: 'Which slot?', choices: ({ args }) => slotsToAsk(args.card), optional: true })
        .execute((args, ctx) => equip(args, ctx.game)),
      Action.create<EquipGame>('draw')
        .execute(() => ({ success: true, followUp: { action: 'equip', args: { card: 'Ring' } } })),
      Action.create<EquipGame>('tag')
        .chooseFrom('card', { choices: ['Ring', 'Sword'] })
        .chooseFrom('slot', { choices: ({ args }) => slotsToAsk(args.card), optional: true })
        .chooseFrom('note', { choices: ['shiny', 'dull'] })
        .execute((args, ctx) => equip(args, ctx.game)),
      Action.create<EquipGame>('rent')
        .chooseFrom('card', { choices: ['Ring', 'Sword'] })
        .enterNumber('weeks', { min: 0, max: 5, integer: true, optional: true })
        .execute((args, ctx) => equip(args, ctx.game)),
      Action.create<EquipGame>('find')
        .execute(() => ({ success: true, followUp: { action: 'tag' } })),
    );
    this.setFlow({
      root: actionStep({ actions: ['equip', 'stash', 'draw', 'tag', 'rent', 'find'], player: (ctx) => ctx.game.getPlayer(1)! }),
    });
  }
}

const mounted: VueWrapper[] = [];
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount();
});

async function table(options: { autoEndTurn?: boolean; withPickStep?: boolean; before?: (session: Awaited<ReturnType<typeof startTable<EquipGame>>>) => Promise<void> } = {}) {
  const session = await startTable(EquipGame, 'bs1986');
  await options.before?.(session);
  const send = vi.spyOn(session, 'send');
  const seatState = ref(session.playerState(1)) as Ref<PlayerGameState>;
  const { wiring, wrapper } = mountTableWiring({
    session: () => session,
    seat: 1,
    seatState,
    boardInteraction: createBoardInteraction(),
    autoEndTurn: options.autoEndTurn ?? true,
    withPickStep: options.withPickStep,
    afterPerform: () => { seatState.value = session.playerState(1); },
  });
  mounted.push(wrapper);
  await settle();
  const sent = (type: string) => send.mock.calls.filter(([, op]) => op.type === type).map(([, op]) => op);
  return { session, controller: wiring.controller, sent };
}

describe('an optional pick that offers no choice (#1986)', () => {
  it('is skipped for the player, so the action runs once its other picks are answered', async () => {
    const { session, controller, sent } = await table();

    await controller.start('stash');
    await controller.fill('card', 'Ring');
    await settle();

    expect(controller.lastError.value).toBeNull();
    expect(session.readGame().equipped).toEqual([{ card: 'Ring' }]);
    expect(sent('action')).toHaveLength(1);
  });

  it('is skipped when a custom board starts the action with the other picks given', async () => {
    const { session, controller } = await table();

    await controller.start('equip', { args: { card: 'Ring' } });
    await settle();

    expect(controller.lastError.value).toBeNull();
    expect(session.readGame().equipped).toEqual([{ card: 'Ring' }]);
  });

  it('leaves an optional number or text pick, which has no choices to offer, for the player to answer or skip', async () => {
    const { session, controller } = await table();

    await controller.start('rent');
    await controller.fill('card', 'Ring');
    await settle();

    expect(controller.currentPick.value?.name).toBe('weeks');
    expect(session.readGame().equipped).toEqual([]);
  });

  it('lets a custom board execute the action without it, leaving the server to ask the function', async () => {
    const { session, controller } = await table();

    const result = await controller.execute('equip', { card: 'Ring' });

    expect(result.success, result.error).toBe(true);
    expect(session.readGame().equipped).toEqual([{ card: 'Ring' }]);
  });

  it('is recorded as skipped, not answered, in a held follow-up the server takes step by step', async () => {
    const { session, controller } = await table({
      withPickStep: true,
      before: async (s) => { await s.send(1, { type: 'action', actionName: 'find', player: 1, args: {} }); },
    });

    await controller.fill('card', 'Ring');
    await settle();

    expect(controller.lastError.value).toBeNull();
    expect(controller.currentPick.value?.name).toBe('note');
    expect(controller.getCollectedPick('slot')?.skipped).toBe(true);

    await controller.fill('note', 'shiny');
    await settle();
    expect(controller.lastError.value).toBeNull();
    expect(session.readGame().equipped).toEqual([{ card: 'Ring', note: 'shiny' }]);
  });

  it('is skipped in a held follow-up the server takes step by step', async () => {
    const { session, controller, sent } = await table({
      withPickStep: true,
      before: async (s) => { await s.send(1, { type: 'action', actionName: 'draw', player: 1, args: {} }); },
    });

    expect(controller.lastError.value).toBeNull();
    expect(session.readGame().equipped).toEqual([{ card: 'Ring' }]);
    expect(sent('selectionStep')).toHaveLength(1);
  });
});

describe('optional given as a function of the earlier picks (#1986)', () => {
  it('makes the pick required while it offers two choices, so neither the panel nor the board can skip it', async () => {
    const { session, controller } = await table();

    await controller.start('equip');
    await controller.fill('card', 'Sword');
    await settle();

    expect(controller.currentPick.value?.name).toBe('slot');
    expect(controller.currentPick.value?.optional).toBeFalsy();
    controller.skip('slot');
    await settle();
    expect(controller.currentPick.value?.name).toBe('slot');
    expect(session.readGame().equipped).toEqual([]);

    await controller.fill('slot', 'Left hand');
    await settle();
    expect(session.readGame().equipped).toEqual([{ card: 'Sword', slot: 'Left hand' }]);
  });

  it('is not taken from the answer fetched for an earlier card while the new card is being asked about', async () => {
    const { session, controller } = await table({ autoEndTurn: false });
    await controller.start('equip');
    await controller.fill('card', 'Ring');
    await settle();
    expect(controller.currentPick.value?.optional).toBe(true);

    const filling = controller.fill('card', 'Sword');
    controller.skip('slot');
    await filling;
    await settle();

    expect(controller.currentPick.value?.name).toBe('slot');
    expect(session.readGame().equipped).toEqual([]);
  });

  it('is what the server checks a submitted move against', async () => {
    const session = await startTable(EquipGame, 'bs1986');

    const refused = await session.send(1, { type: 'action', actionName: 'equip', player: 1, args: { card: 'Sword' } });
    expect(refused.success).toBe(false);
    expect(refused.success === false && refused.error).toContain('slot');

    const taken = await session.send(1, { type: 'action', actionName: 'equip', player: 1, args: { card: 'Ring' } });
    expect(taken.success).toBe(true);
    expect(session.readGame().equipped).toEqual([{ card: 'Ring' }]);
  });
});
