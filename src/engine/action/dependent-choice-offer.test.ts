import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Game, Player, Action } from '../index.js';
import { ActionExecutor } from './action.js';
import type { ActionDefinition } from '../index.js';
import { _clearShownWarnings } from '../../utils/dev.js';

class EquipGame extends Game<EquipGame, Player> {}

type Item = { name: string; slot: string };

const INVENTORY: Item[] = [
  { name: 'Iron Helm', slot: 'head' },
  { name: 'Oak Shield', slot: 'hand' },
  { name: 'Short Sword', slot: 'hand' },
];

function equipAction() {
  return Action.create('equip')
    .chooseFrom('slot', { choices: ['head', 'hand'] })
    .chooseFrom('item', {
      choices: ({ args }) => {
        const slot = args.slot as string | undefined;
        if (slot === undefined) return [];
        return INVENTORY.filter((item) => item.slot === slot).map((item) => item.name);
      },
    })
    .execute(() => {});
}

describe('#270 — a dependent choice does not take the verb off the panel', () => {
  let game: EquipGame;
  let executor: ActionExecutor;

  beforeEach(() => {
    game = new EquipGame({ playerCount: 2 });
    executor = new ActionExecutor(game);
    _clearShownWarnings();
  });

  it('offers the two-step equip verb on the strength of its first question', () => {
    expect(executor.isActionAvailable(equipAction(), game.getPlayer(1)!)).toBe(true);
  });

  it('keeps it beside the single-step verbs in a seat\'s own action list', () => {
    game.registerActions(Action.create('look').execute(() => {}), equipAction());

    const offered = game.getAvailableActions(game.getPlayer(1)!).map((a) => a.name);
    expect(offered).toEqual(['look', 'equip']);
  });

  it('answers the item step from the slot the player chose, and nothing wider', () => {
    const action = equipAction();
    const player = game.getPlayer(1)!;
    const item = action.selections[1];

    const forHand = executor.getChoices(item, player, { slot: 'hand' });
    expect(forHand.map((c) => c.value)).toEqual(['Oak Shield', 'Short Sword']);

    const forHead = executor.getChoices(item, player, { slot: 'head' });
    expect(forHead.map((c) => c.value)).toEqual(['Iron Helm']);
  });

  it('still refuses a submission the narrowed list does not contain', () => {
    const action = equipAction();
    const player = game.getPlayer(1)!;

    const wrongSlot = executor.validateAction(action, player, { slot: 'head', item: 'Oak Shield' });
    expect(wrongSlot.valid).toBe(false);

    const rightSlot = executor.validateAction(action, player, { slot: 'head', item: 'Iron Helm' });
    expect(rightSlot.valid).toBe(true);
  });
});

describe('#270 — the pruning that remains is observable', () => {
  let game: EquipGame;
  let executor: ActionExecutor;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    game = new EquipGame({ playerCount: 2 });
    executor = new ActionExecutor(game);
    _clearShownWarnings();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
  });

  const dropped = (action: ActionDefinition): string => {
    expect(executor.isActionAvailable(action, game.getPlayer(1)!)).toBe(false);
    return warn.mock.calls.map((call) => String(call[0])).join('\n');
  };

  it('still drops an action whose FIRST question has no answer, and says which', () => {
    const said = dropped(
      Action.create('equip')
        .chooseFrom('slot', { choices: [] as string[] })
        .chooseFrom('item', { choices: ['Iron Helm'] })
        .execute(() => {}),
    );

    expect(said).toContain("'equip'");
    expect(said).toContain("'slot'");
  });

  it('still drops a DECLARED dependency no first answer can satisfy, and says so', () => {
    const said = dropped(
      Action.create('equip')
        .chooseFrom('slot', { choices: ['head', 'hand'] })
        .chooseFrom('item', { dependsOn: 'slot', choices: () => [] as string[] })
        .execute(() => {}),
    );

    expect(said).toContain("'equip'");
    expect(said).toContain("'item'");
  });

  it('says nothing about a ONE-QUESTION verb, whose absence is its own explanation', () => {
    // A one-question verb with no answer is ordinary play, so warning here would fire on every seat.
    const said = dropped(
      Action.create('draw')
        .chooseFrom('card', { choices: [] as string[] })
        .execute(() => {}),
    );

    expect(said).toBe('');
  });

  it('says nothing at all about a verb it offers', () => {
    expect(executor.isActionAvailable(equipAction(), game.getPlayer(1)!)).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });
});
