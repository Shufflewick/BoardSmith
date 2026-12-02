// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { nextTick, ref } from 'vue';
import type { VueWrapper } from '@vue/test-utils';
import { useActionController } from './useActionController.js';
import type { EnrichedActionMetadata, PickChoicesResult } from './useActionControllerTypes.js';
import { PEOPLE, recipientChoices, mailPicks } from './send-mail.test-helper.js';
import type { TableActionWiring } from './useTableActionWiring.js';
import { mountLiveSeat, settle } from './table-wiring.test-helper.js';
import type { HeadlessSession } from '../../testing/headless-session.js';
import {
  Game,
  Player,
  actionStep,
  type GameOptions,
} from '../../engine/index.js';


const sendMail: EnrichedActionMetadata = {
  name: 'sendMail',
  prompt: 'Send mail',
  selections: [
    { name: 'to', type: 'text', prompt: 'To' },
    {
      name: 'recipient',
      type: 'choice',
      prompt: 'Who exactly?',
      optional: 'skip',
      choices: PEOPLE.map((p) => ({ value: p, display: p })),
    },
    { name: 'message', type: 'text', prompt: 'Message' },
    {
      name: 'item',
      type: 'choice',
      prompt: 'Enclose an item',
      choices: [
        { value: 'none', display: 'Nothing' },
        { value: 'coin', display: 'A coin' },
      ],
    },
  ],
};

function worldFetch() {
  return vi.fn(async (_action: string, pick: string, _player: number, args: Record<string, unknown>): Promise<PickChoicesResult> => {
    if (pick === 'recipient') return { success: true, choices: recipientChoices(args.to) };
    const selection = sendMail.selections.find((s) => s.name === pick);
    return { success: true, choices: selection?.choices ?? [] };
  });
}

function worldController() {
  const sendAction = vi.fn().mockResolvedValue({ success: true });
  const fetchPickChoices = worldFetch();
  const controller = useActionController({
    sendAction,
    availableActions: ref(['sendMail']),
    actionMetadata: ref({ sendMail }),
    isMyTurn: ref(true),
    autoFill: false,
    autoExecute: true,
    playerSeat: ref(1),
    fetchPickChoices,
  });
  return { controller, sendAction, fetchPickChoices };
}

function expectAskedWhoExactly(controller: ReturnType<typeof useActionController>): void {
  expect(controller.currentPick.value?.name).toBe('recipient');
  expect(controller.getChoices(controller.currentPick.value!).map((c) => c.value)).toEqual(['Player 3', 'Player 30']);
}

describe('a world action asks its optional pick where it is declared (#392)', () => {
  it('asks the narrowing pick straight after the answer it narrows', async () => {
    const { controller } = worldController();
    await controller.start('sendMail');
    expect(controller.currentPick.value?.name).toBe('to');

    await controller.fill('to', 'Player 3');
    expectAskedWhoExactly(controller);

    await controller.fill('recipient', 'Player 30');
    expect(controller.currentPick.value?.name).toBe('message');
    await controller.fill('message', 'hi');
    expect(controller.currentPick.value?.name).toBe('item');
  });

  it('skips the optional pick in place and moves on to the next declared one', async () => {
    const { controller, sendAction } = worldController();
    await controller.start('sendMail');
    await controller.fill('to', 'Player 4');
    expect(controller.currentPick.value?.name).toBe('recipient');

    controller.skip('recipient');
    await nextTick();
    expect(controller.currentPick.value?.name).toBe('message');

    await controller.fill('message', 'hello');
    await controller.fill('item', 'coin');
    await nextTick();
    await nextTick();

    expect(sendAction).toHaveBeenCalledTimes(1);
    expect(sendAction.mock.calls[0]![0]).toBe('sendMail');
    expect(sendAction.mock.calls[0]![1]).toEqual({ to: 'Player 4', message: 'hello', item: 'coin' });
  });
});

class MailGame extends Game<MailGame, Player> {
  sent: Record<string, unknown>[] = [];

  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      mailPicks<MailGame>()
        .chooseFrom('item', { choices: ['none', 'coin'] })
        .execute((args, ctx) => {
          (ctx.game as MailGame).sent.push({ ...args });
          return { success: true };
        })
    );
    this.setFlow(
      {
        root: actionStep({
          actions: ['sendMail'],
          player: (ctx) => ctx.game.getPlayer(1)!,
          repeatUntil: () => false,
          maxMoves: 20,
        }),
      }
    );
  }
}

const mounted: VueWrapper[] = [];
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount();
});

async function answeredTo(to: string): Promise<{ session: HeadlessSession<MailGame>; controller: TableActionWiring['controller'] }> {
  const { session, wiring } = await mountLiveSeat(MailGame, 'bs392', mounted);
  const { controller } = wiring;
  await controller.start('sendMail');
  await settle();
  expect(controller.currentPick.value?.name).toBe('to');
  await controller.fill('to', to);
  await settle();
  return { session, controller };
}

describe('a table action asks a dependsOn optional pick where it is declared (#392)', () => {
  it('asks the dependent optional pick before the later required one', async () => {
    const { session, controller } = await answeredTo('Player 3');
    expectAskedWhoExactly(controller);

    await controller.fill('recipient', 'Player 30');
    await settle();
    expect(controller.currentPick.value?.name).toBe('item');
    await controller.fill('item', 'coin');
    await settle();

    expect(session.readGame().sent).toEqual([{ to: 'Player 3', recipient: 'Player 30', item: 'coin' }]);
  });

  it('skips the dependent optional pick in place', async () => {
    const { session, controller } = await answeredTo('Player 4');
    expect(controller.currentPick.value?.name).toBe('recipient');

    controller.skip('recipient');
    await settle();
    expect(controller.currentPick.value?.name).toBe('item');
    await controller.fill('item', 'none');
    await settle();

    expect(session.readGame().sent).toEqual([{ to: 'Player 4', item: 'none' }]);
  });
});
