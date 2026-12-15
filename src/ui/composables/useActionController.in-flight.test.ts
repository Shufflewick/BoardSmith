import { describe, it, expect, vi } from 'vitest';
import { ref, nextTick } from 'vue';
import { useActionController, type ControllerActionResult } from './useActionController.js';
import type { EnrichedActionMetadata, PickChoicesResult, PickStepResponse } from './useActionControllerTypes.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await nextTick();
    await Promise.resolve();
  }
}

describe('execute() guards itself, whoever calls it (#855)', () => {
  const metadata: Record<string, EnrichedActionMetadata> = {
    buy: { name: 'buy', prompt: 'Buy', selections: [] },
  };

  function controllerWith(isViewingHistory = ref(false)) {
    const reply = deferred<ControllerActionResult>();
    const sendAction = vi.fn(() => reply.promise);
    const controller = useActionController({
      sendAction,
      availableActions: ref(['buy']),
      actionMetadata: ref(metadata),
      isMyTurn: ref(true),
      isViewingHistory,
    });
    return { controller, sendAction, reply };
  }

  it('refuses a second execute while the first is still out', async () => {
    const { controller, sendAction, reply } = controllerWith();

    const first = controller.execute('buy');
    const second = controller.execute('buy');
    reply.resolve({ success: true });
    await Promise.all([first, second]);

    expect(sendAction).toHaveBeenCalledTimes(1);
    expect(await second).toEqual({ success: false, error: 'Action already executing' });
    // A double-click is not the player's mistake, so nothing reaches the toast (#1348).
    expect(controller.lastError.value).toBeNull();
    expect(controller.errorTick.value).toBe(0);
  });

  it('refuses to send while viewing history', async () => {
    const { controller, sendAction, reply } = controllerWith(ref(true));

    const result = controller.execute('buy');
    reply.resolve({ success: true });

    expect(sendAction).not.toHaveBeenCalled();
    expect(await result).toEqual({ success: false, error: 'Cannot execute an action while viewing historical state.' });
  });

  it('still sends once the first execute has finished', async () => {
    const { controller, sendAction, reply } = controllerWith();

    const first = controller.execute('buy');
    reply.resolve({ success: true });
    await first;
    await controller.execute('buy');
    await flush();

    expect(sendAction).toHaveBeenCalledTimes(2);
  });
});

function heldCalls<T>() {
  const pending: Array<ReturnType<typeof deferred<T>>> = [];
  const fn = vi.fn(() => {
    const reply = deferred<T>();
    pending.push(reply);
    return reply.promise;
  });
  return { fn, reply: (i: number, value: T) => pending[i].resolve(value) };
}

type ChoicesReply = { success: boolean; choices?: Array<{ value: unknown; display: string }> };

describe('a choice fetch that answers after the action moved on (#856)', () => {
  const goblin = { value: 'goblin', display: 'Goblin' };
  const orc = { value: 'orc', display: 'Orc' };
  const metadata: Record<string, EnrichedActionMetadata> = {
    attack: {
      name: 'attack',
      prompt: 'Attack',
      selections: [
        { name: 'weapon', type: 'choice', prompt: 'Weapon', choices: [{ value: 'axe', display: 'Axe' }, { value: 'bow', display: 'Bow' }] },
        { name: 'target', type: 'choice', prompt: 'Target', choices: [goblin] },
      ],
    },
    strike: {
      name: 'strike',
      prompt: 'Strike',
      selections: [{ name: 'target', type: 'choice', prompt: 'Target', choices: [goblin] }],
    },
    heal: {
      name: 'heal',
      prompt: 'Heal',
      selections: [{ name: 'target', type: 'choice', prompt: 'Target', choices: [goblin, orc] }],
    },
  };

  function controllerWithHeldFetches() {
    const fetches = heldCalls<ChoicesReply>();
    const sendAction = vi.fn(async () => ({ success: true }));
    const controller = useActionController({
      sendAction,
      availableActions: ref(['attack', 'strike', 'heal']),
      actionMetadata: ref(metadata),
      isMyTurn: ref(true),
      fetchPickChoices: fetches.fn,
      autoFill: true,
      autoExecute: true,
    });
    return { controller, sendAction, fetches };
  }

  it("start(): the old action's fetch does not auto-fill or execute the next action's same-named pick", async () => {
    const { controller, sendAction, fetches } = controllerWithHeldFetches();

    void controller.start('strike');
    await flush();
    controller.cancel();
    void controller.start('heal');
    await flush();
    fetches.reply(0, { success: true, choices: [goblin] });
    await flush();

    expect(controller.currentAction.value).toBe('heal');
    expect(controller.currentArgs.value).toEqual({});
    expect(sendAction).not.toHaveBeenCalled();
  });

  it("fill(): the old action's fetch for its next pick does not auto-fill or execute the next action", async () => {
    const { controller, sendAction, fetches } = controllerWithHeldFetches();

    void controller.start('attack');
    await flush();
    fetches.reply(0, { success: true, choices: [{ value: 'axe', display: 'Axe' }, { value: 'bow', display: 'Bow' }] });
    await flush();
    void controller.fill('weapon', 'axe');
    await flush();
    controller.cancel();
    void controller.start('heal');
    await flush();
    fetches.reply(1, { success: true, choices: [goblin] });
    await flush();

    expect(controller.currentAction.value).toBe('heal');
    expect(controller.currentArgs.value).toEqual({});
    expect(sendAction).not.toHaveBeenCalled();
  });

  it('auto-execute does not send the next action when the old one was cancelled during a before-execute hook', async () => {
    const { controller, sendAction, fetches } = controllerWithHeldFetches();
    const hook = deferred<void>();
    controller.onBeforeAutoExecute(() => hook.promise);

    void controller.start('heal');
    await flush();
    fetches.reply(0, { success: true, choices: [goblin, orc] });
    await flush();
    void controller.fill('target', 'orc');
    await flush();
    controller.cancel();
    void controller.start('attack');
    await flush();
    hook.resolve();
    await flush();

    expect(controller.currentAction.value).toBe('attack');
    expect(sendAction).not.toHaveBeenCalled();
  });
});

describe('a pick step that is still awaiting the server (#854)', () => {
  // move, shift and board are follow-ups the server holds, so each of their picks is a step; draw is collected here.
  const pieces = [{ value: 'p1', display: 'Pawn 1' }, { value: 'p2', display: 'Pawn 2' }];
  const metadata: Record<string, EnrichedActionMetadata> = {
    move: {
      name: 'move',
      prompt: 'Move',
      selections: [
        { name: 'piece', type: 'choice', prompt: 'Piece', choices: pieces },
        { name: 'to', type: 'choice', prompt: 'To', choices: [{ value: 'a', display: 'A' }, { value: 'b', display: 'B' }] },
      ],
    },
    shift: {
      name: 'shift',
      prompt: 'Shift',
      selections: [
        { name: 'piece', type: 'choice', prompt: 'Piece', choices: pieces },
        { name: 'bonus', type: 'choice', prompt: 'Bonus', optional: true, choices: [{ value: 'x', display: 'X' }, { value: 'y', display: 'Y' }] },
      ],
    },
    draw: {
      name: 'draw',
      prompt: 'Draw',
      selections: [
        { name: 'piece', type: 'choice', prompt: 'Card', choices: [{ value: 'c1', display: 'Card 1' }, { value: 'c2', display: 'Card 2' }] },
        { name: 'pile', type: 'choice', prompt: 'Pile', choices: [{ value: 'l', display: 'Left' }, { value: 'r', display: 'Right' }] },
      ],
    },
    board: {
      name: 'board',
      prompt: 'Board',
      selections: [
        { name: 'ship', type: 'choice', prompt: 'Ship', choices: [{ value: 'dory', display: 'Dory' }, { value: 'skiff', display: 'Skiff' }] },
        { name: 'crew', type: 'choice', prompt: 'Crew', choices: [{ value: 'ann', display: 'Ann' }, { value: 'bo', display: 'Bo' }] },
      ],
    },
  };

  function controllerWithHeldSteps() {
    const steps = heldCalls<PickStepResponse>();
    const sendAction = vi.fn(async () => ({ success: true }));
    const cancelPendingAction = vi.fn(async () => {});
    const heldFollowUp = ref<{ action: string } | undefined>(undefined);
    const controller = useActionController({
      sendAction,
      availableActions: ref(['draw']),
      actionMetadata: ref(metadata),
      isMyTurn: ref(true),
      pickStep: steps.fn,
      cancelPendingAction,
      autoFill: false,
      heldFollowUp,
    });
    const startHeldAction = async (action: string) => {
      heldFollowUp.value = { action };
      await controller.resumeFollowUp();
    };
    return { controller, sendAction, steps, cancelPendingAction, startHeldAction };
  }

  async function cancelMidStepThenDraw(action: 'move', pick: string, value: string) {
    const t = controllerWithHeldSteps();
    await t.startHeldAction(action);
    const fill = t.controller.fill(pick, value);
    await flush();
    t.controller.cancel();
    await t.controller.start('draw');
    return { ...t, fill };
  }

  it('a completing reply that arrives after cancel and a new action is published under the old action, leaving the new one alone', async () => {
    const t = await cancelMidStepThenDraw('move', 'piece', 'p1');
    await t.controller.fill('piece', 'c1');
    t.steps.reply(0, { success: true, actionComplete: true, data: { moved: 'p1' } });
    await t.fill;
    await flush();

    expect(t.controller.currentAction.value).toBe('draw');
    expect(t.controller.currentArgs.value).toEqual({ piece: 'c1' });
    expect(t.controller.lastActionResult.value).toEqual({
      action: 'move',
      seat: 0,
      result: { success: true, data: { moved: 'p1' }, message: undefined, followUp: undefined },
    });
  });

  it('a continuing reply that arrives after cancel and a new action does not write into it or send its next pick', async () => {
    const t = await cancelMidStepThenDraw('move', 'piece', 'p1');
    t.steps.reply(0, { success: true });
    await t.fill;
    await flush();

    expect(t.controller.currentAction.value).toBe('draw');
    expect(t.controller.currentArgs.value).toEqual({});
    expect(t.steps.fn).toHaveBeenCalledTimes(1);
  });

  it('a step that fails after its action was cancelled shows no error', async () => {
    let fail!: (err: Error) => void;
    const pickStep = vi.fn(() => new Promise<PickStepResponse>((_, reject) => { fail = reject; }));
    const controller = useActionController({
      sendAction: vi.fn(async () => ({ success: true })),
      availableActions: ref([]),
      actionMetadata: ref(metadata),
      isMyTurn: ref(true),
      pickStep,
      autoFill: false,
      heldFollowUp: ref({ action: 'move' }),
    });
    await controller.resumeFollowUp();
    const fill = controller.fill('piece', 'p1');
    controller.cancel();
    fail(new Error('connection lost'));
    await fill;

    expect(controller.lastError.value).toBeNull();
    expect(controller.errorTick.value).toBe(0);
  });

  it('cancel while the first step is out tells the server, which is holding the action by then', async () => {
    const t = await cancelMidStepThenDraw('move', 'piece', 'p1');

    expect(t.cancelPendingAction).toHaveBeenCalledTimes(1);
  });

  it('a second fill while a step is out is refused, visibly, and sends nothing', async () => {
    const { controller, steps, startHeldAction } = controllerWithHeldSteps();
    await startHeldAction('move');
    const first = controller.fill('piece', 'p1');
    const second = controller.fill('piece', 'p1');
    await flush();
    const sent = steps.fn.mock.calls.length;
    steps.reply(0, { success: true });
    if (sent > 1) steps.reply(1, { success: true });
    await first;

    expect(sent).toBe(1);
    expect(await second).toEqual({ valid: false, error: 'Still waiting for the server to answer your last pick.' });
    expect(controller.lastError.value).toBe('Still waiting for the server to answer your last pick.');
  });

  it('a skip while a step is out is refused, visibly', async () => {
    const { controller, steps, startHeldAction } = controllerWithHeldSteps();
    await startHeldAction('shift');
    const first = controller.fill('piece', 'p1');
    controller.skip('bonus');
    steps.reply(0, { success: true });
    await first;

    expect(controller.currentArgs.value).toEqual({ piece: 'p1' });
    expect(controller.lastError.value).toBe('Still waiting for the server to answer your last pick.');
  });

  it('a clear of an earlier pick while a later pick\'s step is out is refused, visibly, so the step cannot answer it against the old value (#1364)', async () => {
    const { controller, steps, startHeldAction } = controllerWithHeldSteps();
    await startHeldAction('board');
    const shipFill = controller.fill('ship', 'dory');
    steps.reply(0, { success: true });
    await shipFill;
    const crewFill = controller.fill('crew', 'ann');
    controller.clear('ship');
    steps.reply(1, { success: true });
    await crewFill;

    expect(controller.currentArgs.value).toEqual({ ship: 'dory', crew: 'ann' });
    expect(controller.lastError.value).toBe('Still waiting for the server to answer your last pick.');
  });

  it('a new action can send its first pick while the cancelled action\'s step is still out', async () => {
    const { controller, steps, startHeldAction } = controllerWithHeldSteps();
    await startHeldAction('move');
    void controller.fill('piece', 'p1');
    controller.cancel();
    await startHeldAction('move');
    void controller.fill('piece', 'p2');
    await flush();

    expect(steps.fn).toHaveBeenCalledTimes(2);
  });
});

describe("a follow-up's first fetch that answers after the follow-up was cancelled", () => {
  it('neither answers nor sends a pick of the action current by then', async () => {
    const targets = [{ value: 'a', display: 'A' }, { value: 'b', display: 'B' }];
    const chase: EnrichedActionMetadata = {
      name: 'chase',
      prompt: 'Chase',
      selections: [{ name: 'target', type: 'choice', prompt: 'Target', choices: [targets[0]] }],
    };
    const metadata: Record<string, EnrichedActionMetadata> = {
      go: { name: 'go', prompt: 'Go', selections: [] },
      draw: {
        name: 'draw',
        prompt: 'Draw',
        selections: [{ name: 'target', type: 'choice', prompt: 'Target', choices: targets }],
      },
    };
    const fetches = heldCalls<ChoicesReply>();
    const steps = heldCalls<PickStepResponse>();
    const controller = useActionController({
      sendAction: vi.fn(async () => ({ success: true, followUp: { action: 'chase', args: {}, metadata: chase } })),
      availableActions: ref(['go', 'draw']),
      actionMetadata: ref(metadata),
      isMyTurn: ref(true),
      fetchPickChoices: fetches.fn,
      pickStep: steps.fn,
      autoFill: true,
      autoExecute: true,
    });

    await controller.execute('go');
    await flush();
    expect(controller.currentAction.value).toBe('chase');
    controller.cancel();
    void controller.start('draw');
    await flush();
    fetches.reply(1, { success: true, choices: targets });
    await flush();
    fetches.reply(0, { success: true, choices: [targets[0]] });
    await flush();

    expect(controller.currentAction.value).toBe('draw');
    expect(controller.currentArgs.value).toEqual({});
    expect(steps.fn).not.toHaveBeenCalled();
  });
});

describe('a reply that answers after the page changed seats (#1150)', () => {
  const metadata: Record<string, EnrichedActionMetadata> = {
    buy: { name: 'buy', prompt: 'Buy', selections: [] },
    pay: { name: 'pay', prompt: 'Pay', selections: [] },
  };

  function seatedController() {
    const reply = deferred<ControllerActionResult>();
    const playerSeat = ref(1);
    const controller = useActionController({
      sendAction: vi.fn(() => reply.promise),
      availableActions: ref(['buy', 'pay']),
      actionMetadata: ref(metadata),
      isMyTurn: ref(true),
      playerSeat,
    });
    return { controller, playerSeat, reply };
  }

  it("is published under the seat that sent it, and its follow-up is not started for the next seat", async () => {
    const { controller, playerSeat, reply } = seatedController();
    const sent = controller.execute('buy');
    playerSeat.value = 2;
    await flush();
    reply.resolve({ success: true, followUp: { action: 'pay' } });
    await sent;
    await flush();

    expect(controller.currentAction.value).toBeNull();
    expect(controller.lastActionResult.value?.seat).toBe(1);
  });

  it("does not show the sending seat's error to the next seat", async () => {
    const { controller, playerSeat, reply } = seatedController();

    const sent = controller.execute('buy');
    playerSeat.value = 2;
    await flush();
    reply.resolve({ success: false, error: 'Not enough gold' });

    expect(await sent).toEqual({ success: false, error: 'Not enough gold' });
    expect(controller.lastError.value).toBeNull();
    expect(controller.lastActionResult.value?.seat).toBe(1);
  });
});

describe('a pick is refused while its own choices are still loading (#1959)', () => {
  const loading = 'Still loading the choices for "Pick a card". Try again once they appear.';
  const metadata: Record<string, EnrichedActionMetadata> = {
    take: { name: 'take', prompt: 'Take', selections: [{ name: 'card', type: 'element', prompt: 'Pick a card' }] },
    keep: {
      name: 'keep',
      prompt: 'Keep',
      selections: [{ name: 'card', type: 'choice', prompt: 'Pick a card', multiSelect: { min: 1, max: 1 } }],
    },
  };

  function controllerWith(action: string) {
    const choices = deferred<{ success: true; choices?: { value: unknown; display: string }[]; validElements?: { id: number }[] }>();
    const sendAction = vi.fn(async (): Promise<ControllerActionResult> => ({ success: true }));
    const controller = useActionController({
      sendAction,
      availableActions: ref([action]),
      actionMetadata: ref(metadata),
      isMyTurn: ref(true),
      autoFill: false,
      playerSeat: ref(0),
      fetchPickChoices: vi.fn(() => choices.promise),
    });
    return { controller, sendAction, choices, started: controller.start(action) };
  }

  it('fill refuses the pick, and checks it against the choices once they land', async () => {
    const { controller, choices, started } = controllerWith('take');

    expect(await controller.fill('card', 99)).toEqual({ valid: false, error: loading });
    expect(controller.lastError.value).toBe(loading);
    expect(controller.currentArgs.value.card).toBeUndefined();

    choices.resolve({ success: true, validElements: [{ id: 1 }] });
    await started;

    expect((await controller.fill('card', 99)).valid).toBe(false);
    expect(await controller.fill('card', 1)).toEqual({ valid: true });
  });

  it('a toggle that completes the selection does not send it before the choices land', async () => {
    const { controller, sendAction, choices, started } = controllerWith('keep');

    await controller.toggleMultiSelect('card', 'joker');
    expect(controller.lastError.value).toBe(loading);
    expect(controller.multiSelectDraft.value?.values ?? []).toEqual([]);

    choices.resolve({ success: true, choices: [{ value: 'ace', display: 'Ace' }] });
    await started;
    await flush();
    expect(sendAction).not.toHaveBeenCalled();
  });

  it('fill refuses a pick whose choices could not be fetched, with nothing else to check it against', async () => {
    const { controller, choices, started } = controllerWith('take');
    choices.resolve({ success: false, error: 'The server is busy.' } as never);
    await started;

    const couldNot = 'Could not find out what "Pick a card" may be, so nothing has been sent. Try the action again.';
    expect(await controller.fill('card', 99)).toEqual({ valid: false, error: couldNot });
    expect(controller.currentArgs.value.card).toBeUndefined();
  });

  it('fill does not check a pick against choices fetched for an earlier answer that has since changed', async () => {
    const replies = heldCalls<PickChoicesResult>();
    const controller = useActionController({
      sendAction: vi.fn(async (): Promise<ControllerActionResult> => ({ success: true })),
      availableActions: ref(['give']),
      actionMetadata: ref<Record<string, EnrichedActionMetadata>>({
        give: {
          name: 'give',
          prompt: 'Give',
          selections: [
            { name: 'to', type: 'choice', prompt: 'To whom', choices: [{ value: 'ann', display: 'Ann' }, { value: 'bo', display: 'Bo' }] },
            { name: 'card', type: 'element', prompt: 'Pick a card' },
          ],
        },
      }),
      isMyTurn: ref(true),
      autoExecute: false,
      autoFill: false,
      playerSeat: ref(0),
      fetchPickChoices: replies.fn,
    });
    const started = controller.start('give');
    replies.reply(0, { success: true, choices: [{ value: 'ann', display: 'Ann' }, { value: 'bo', display: 'Bo' }] });
    await started;
    const toAnn = controller.fill('to', 'ann');
    await flush();
    replies.reply(1, { success: true, validElements: [{ id: 1 }, { id: 2 }] });
    await toAnn;

    void controller.fill('to', 'bo');
    await flush();

    expect(await controller.fill('card', 1)).toEqual({ valid: false, error: loading });
  });

  it('a draft for a later pick survives an earlier answer given again, when the refetched list still offers it', async () => {
    const replies = heldCalls<PickChoicesResult>();
    const controller = useActionController({
      sendAction: vi.fn(async (): Promise<ControllerActionResult> => ({ success: true })),
      availableActions: ref(['deal']),
      actionMetadata: ref<Record<string, EnrichedActionMetadata>>({
        deal: {
          name: 'deal',
          prompt: 'Deal',
          selections: [
            { name: 'to', type: 'choice', prompt: 'To whom', choices: [{ value: 'ann', display: 'Ann' }] },
            { name: 'cards', type: 'choice', prompt: 'Cards', multiSelect: { min: 1, max: 3 } },
          ],
        },
      }),
      isMyTurn: ref(true),
      autoExecute: false,
      autoFill: false,
      playerSeat: ref(0),
      fetchPickChoices: replies.fn,
    });
    const offered = { success: true, choices: [{ value: 'ace', display: 'Ace' }], multiSelect: { min: 1, max: 3 } };
    const started = controller.start('deal');
    replies.reply(0, { success: true, choices: [{ value: 'ann', display: 'Ann' }] });
    await started;
    const toAnn = controller.fill('to', 'ann');
    await flush();
    replies.reply(1, offered);
    await toAnn;
    await controller.toggleMultiSelect('cards', 'ace');

    const again = controller.fill('to', 'ann');
    await flush();
    replies.reply(2, offered);
    await again;

    expect(controller.multiSelectDraft.value?.values).toEqual(['ace']);
  });

  it('a pick the server checks step by step still goes to the server while its choices load', async () => {
    const choices = deferred<PickChoicesResult>();
    const pickStep = vi.fn(async (): Promise<PickStepResponse> => ({ success: false, error: 'Not that card.' }));
    const heldFollowUp = ref<{ action: string } | undefined>({ action: 'take' });
    const controller = useActionController({
      sendAction: vi.fn(async (): Promise<ControllerActionResult> => ({ success: true })),
      availableActions: ref(['take']),
      actionMetadata: ref(metadata),
      isMyTurn: ref(true),
      autoFill: false,
      playerSeat: ref(0),
      fetchPickChoices: vi.fn(() => choices.promise),
      pickStep,
      heldFollowUp,
    });
    const resumed = controller.resumeFollowUp();
    await flush();

    expect(await controller.fill('card', 99)).toEqual({ valid: false, error: 'Not that card.' });
    expect(pickStep).toHaveBeenCalledTimes(1);

    choices.resolve({ success: true, validElements: [{ id: 1 }] });
    await resumed;
  });
});

describe('a pick opened while another action is being sent (#2009)', () => {
  const metadata: Record<string, EnrichedActionMetadata> = {
    form: { name: 'form', prompt: 'Form a squad', selections: [] },
    freeCard: {
      name: 'freeCard',
      prompt: 'Take a free card',
      selections: [{ name: 'merc', type: 'choice', prompt: 'Who takes a free card?', choices: [{ value: 'Ace', display: 'Ace' }] }],
    },
  };

  it('fills its one answer once the send finishes', async () => {
    const reply = deferred<ControllerActionResult>();
    const controller = useActionController({
      sendAction: vi.fn(() => reply.promise),
      availableActions: ref(['form', 'freeCard']),
      actionMetadata: ref(metadata),
      isMyTurn: ref(true),
      fetchPickChoices: vi.fn(async (): Promise<PickChoicesResult> => ({ success: true, choices: [{ value: 'Ace', display: 'Ace' }] })),
      autoExecute: false,
    });

    const formed = controller.execute('form');
    await controller.start('freeCard');
    await flush();
    expect(controller.currentArgs.value.merc).toBeUndefined();

    reply.resolve({ success: true });
    await formed;
    await flush();

    expect(controller.currentAction.value).toBe('freeCard');
    expect(controller.currentArgs.value.merc).toBe('Ace');
  });

  function controllerWhileSending(choicesDuringSend: string[], choicesAfter: string[], autoExecute = false) {
    const reply = deferred<ControllerActionResult>();
    let sent = false;
    const playerSeat = ref(1);
    const sendAction = vi.fn(async (action: string): Promise<ControllerActionResult> => {
      if (action !== 'form') return { success: true };
      const result = await reply.promise;
      sent = true;
      return result;
    });
    const fetchPickChoices = vi.fn(async (_action: string, _pick: string, _player: number): Promise<PickChoicesResult> => ({
      success: true,
      choices: (sent ? choicesAfter : choicesDuringSend).map((value) => ({ value, display: value })),
    }));
    const controller = useActionController({
      sendAction,
      availableActions: ref(['form', 'freeCard', 'next']),
      actionMetadata: ref(metadata),
      isMyTurn: ref(true),
      playerSeat,
      fetchPickChoices,
      autoExecute,
    });
    return { controller, reply, playerSeat, sendAction, fetchPickChoices };
  }

  it('fills from the choices the send left, not the ones fetched while it was out', async () => {
    const { controller, reply } = controllerWhileSending(['Ace', 'Bo'], ['Bo']);
    const formed = controller.execute('form');
    await controller.start('freeCard');
    await flush();

    reply.resolve({ success: true });
    await formed;
    await flush();

    expect(controller.currentArgs.value.merc).toBe('Bo');
  });

  it('leaves the pick alone when the send brings a follow-up, which replaces it', async () => {
    const { controller, reply, sendAction, fetchPickChoices } = controllerWhileSending(['Ace'], ['Ace'], true);
    const formed = controller.execute('form');
    await controller.start('freeCard');
    await flush();
    fetchPickChoices.mockClear();

    reply.resolve({ success: true, followUp: { action: 'next' } });
    await formed;
    await flush();

    expect(fetchPickChoices.mock.calls.map(([action]) => action)).not.toContain('freeCard');
    expect(sendAction.mock.calls.map(([action]) => action)).not.toContain('freeCard');
  });

  it('asks nothing as the new seat when a hotseat switch leaves the seat whose send is out', async () => {
    const { controller, playerSeat, fetchPickChoices } = controllerWhileSending(['Ace'], ['Ace']);
    void controller.execute('form');
    await controller.start('freeCard');
    await flush();

    playerSeat.value = 2;
    await flush();

    expect(fetchPickChoices.mock.calls.map(([, , player]) => player)).not.toContain(2);
  });
});
