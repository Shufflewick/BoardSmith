import { describe, it, expect, vi } from 'vitest';
import { Game, Player, Piece, Space, Action, actionStep, type GameOptions } from '../engine/index.js';
import { deserializeAction } from '../engine/utils/index.js';
import { recordedAction } from './testing/history-labels.js';
import { GameRunner } from '../runtime/index.js';
import { PendingActionManager } from './pending-action-manager.js';
import { ErrorCode } from './types.js';

class Equipment extends Piece<EquipGame> {
  slot!: string;
}
class Stash extends Space<EquipGame> {}

class TwoStepGame extends Game<TwoStepGame, Player> {
  constructor(options: GameOptions) {
    super(options);

    this.registerAction(
      Action.create('pick')
        .chooseFrom('color', { choices: ['red', 'blue', 'green'] })
        .chooseFrom('size', { choices: ['S', 'M', 'L'] })
        .execute(() => {})
    );

    this.setFlow({
      root: actionStep({
        actions: ['pick'],
        player: (ctx) => ctx.game.getPlayer(1)!,
      }),
    });
  }
}

class EquipGame extends Game<EquipGame, Player> {
  stash!: Stash;

  constructor(options: GameOptions) {
    super(options);

    this.stash = this.create(Stash, 'stash');
    this.stash.create(Equipment, 'Sword', { slot: 'weapon' });
    this.stash.create(Equipment, 'Shield', { slot: 'armor' });
    this.stash.create(Equipment, 'Bow', { slot: 'weapon' });

    this.registerAction(
      Action.create('reEquip')
        .chooseFrom('unit', { choices: ['warrior', 'archer'] })
        .chooseElement('equipment', {
          elementClass: Equipment,
          filter: (element) => (element as Equipment).slot === 'weapon',
        })
        .execute(() => {
          return {
            success: true,
            followUp: { action: 'reEquipContinue', args: { unitId: 1 } },
          };
        })
    );

    this.registerAction(
      Action.create('reEquipContinue')
        .chooseFrom('slot', { choices: ['weapon', 'armor'] })
        .execute(() => {})
    );

    this.setFlow({
      root: actionStep({
        actions: ['reEquip', 'reEquipContinue'],
        player: (ctx) => ctx.game.getPlayer(1)!,
      }),
    });
  }
}

class OptionalGame extends Game<OptionalGame, Player> {
  stash!: Stash;

  constructor(options: GameOptions) {
    super(options);

    this.stash = this.create(Stash, 'stash');
    this.stash.create(Equipment, 'Sword', { slot: 'weapon' });

    this.registerAction(
      Action.create('collect')
        .chooseElement('item', {
          optional: true,
          elementClass: Equipment,
        })
        .execute(() => {})
    );

    this.setFlow({
      root: actionStep({
        actions: ['collect'],
        player: (ctx) => ctx.game.getPlayer(1)!,
      }),
    });
  }
}

function createOptionalManager() {
  const gameOptions = { playerCount: 1, playerNames: ['Alice'], seed: 'test' };

  const runner = new GameRunner({
    GameClass: OptionalGame,
    gameType: 'optional',
    gameOptions,
  });
  runner.start();

  const manager = new PendingActionManager(runner);
  return { manager, game: runner.game };
}

function createEquipManager() {
  const gameOptions = {
    playerCount: 2,
    playerNames: ['Alice', 'Bob'],
    seed: 'test',
  };

  const runner = new GameRunner({
    GameClass: EquipGame,
    gameType: 'equip',
    gameOptions,
  });
  runner.start();

  const manager = new PendingActionManager(runner);
  return { manager, game: runner.game, runner };
}

function createManager() {
  const gameOptions = {
    playerCount: 2,
    playerNames: ['Alice', 'Bob'],
    seed: 'test',
  };

  const runner = new GameRunner({
    GameClass: TwoStepGame,
    gameType: 'two-step',
    gameOptions,
  });
  runner.start();

  const manager = new PendingActionManager(runner);
  return { manager, game: runner.game, runner };
}

describe('PendingActionManager', () => {
  it('builds no seat view during a pick step: the caller builds every view once (#813)', async () => {
    const { manager, runner } = createManager();
    const views = vi.spyOn(runner.game, 'toJSONForPlayers');

    await manager.processSelectionStep(1, 'color', 'red', 'pick');
    const done = await manager.processSelectionStep(1, 'size', 'M');

    expect(done.actionComplete).toBe(true);
    expect(views).not.toHaveBeenCalled();
  });

  it('processes chooseElement step after chooseFrom (element ID resolution)', async () => {
    const { manager, game } = createEquipManager();

    const step1 = await manager.processSelectionStep(1, 'unit', 'warrior', 'reEquip');
    expect(step1.success).toBe(true);
    expect(step1.actionComplete).toBe(false);

    // The client sends a raw element id, not a GameElement, when pendingOnServer is true.
    const sword = game.all(Equipment).find(e => e.name === 'Sword')!;
    const step2 = await manager.processSelectionStep(1, 'equipment', sword.id);
    expect(step2.success).toBe(true);
    expect(step2.actionComplete).toBe(true);
  });

  it('treats a null value on an optional selection as a skip that completes the action', async () => {
    const { manager } = createOptionalManager();

    const result = await manager.processSelectionStep(1, 'item', null, 'collect');

    expect(result.success).toBe(true);
    expect(result.actionComplete).toBe(true);
  });

  describe('errorCode threading', () => {
    it('returns PICK_NOT_FOUND when there is no pending action and no actionName to auto-create', async () => {
      const { manager } = createManager();

      const result = await manager.processSelectionStep(1, 'color', 'red');

      expect(result.success).toBe(false);
      expect(result.errorCode).toBe(ErrorCode.PICK_NOT_FOUND);
    });

    it('returns ACTION_NOT_FOUND when auto-create is attempted with an unknown actionName', async () => {
      const { manager } = createManager();

      const result = await manager.processSelectionStep(1, 'color', 'red', 'bogus-action');

      expect(result.success).toBe(false);
      expect(result.errorCode).toBe(ErrorCode.ACTION_NOT_FOUND);
    });

    it('returns PICK_NOT_FOUND when the selectionName does not match the expected current selection', async () => {
      const { manager } = createManager();

      expect((await manager.processSelectionStep(1, 'color', 'red', 'pick')).success).toBe(true);
      const result = await manager.processSelectionStep(1, 'color', 'blue');

      expect(result.success).toBe(false);
      expect(result.errorCode).toBe(ErrorCode.PICK_NOT_FOUND);
    });

    it('returns INVALID_PICK when a regular (non-repeating) selection step fails validation', async () => {
      const { manager } = createManager();

      const result = await manager.processSelectionStep(1, 'color', null, 'pick');

      expect(result.success).toBe(false);
      expect(result.errorCode).toBe(ErrorCode.INVALID_PICK);
    });
  });

  it('returns followUp when action execute returns one through processSelectionStep', async () => {
    const { manager, game } = createEquipManager();

    await manager.processSelectionStep(1, 'unit', 'warrior', 'reEquip');

    const sword = game.all(Equipment).find(e => e.name === 'Sword')!;
    const step2 = await manager.processSelectionStep(1, 'equipment', sword.id);

    expect(step2.success).toBe(true);
    expect(step2.actionComplete).toBe(true);
    expect(step2.followUp).toBeDefined();
    expect(step2.followUp!.action).toBe('reEquipContinue');
    expect(step2.followUp!.args).toEqual({ unitId: 1 });
    expect(step2.followUp!.metadata?.name).toBe('reEquipContinue');
  });

  describe('F43: records completed multi-step actions in actionHistory', () => {
    it('appends a serialized entry (name, player, fully-collected args) after a multi-step action completes', async () => {
      const { manager, runner } = createManager();

      expect(runner.actionHistory).toHaveLength(0);

      await manager.processSelectionStep(1, 'color', 'red', 'pick');
      expect(runner.actionHistory).toHaveLength(0);

      const result = await manager.processSelectionStep(1, 'size', 'M');
      expect(result.actionComplete).toBe(true);

      expect(runner.actionHistory).toHaveLength(1);
      const entry = recordedAction(runner.actionHistory, 0);
      expect(entry.name).toBe('pick');
      expect(entry.player).toBe(1);
      expect(entry.args).toEqual({ color: 'red', size: 'M' });
    });

    it('serializes element-reference args so they survive restoration', async () => {
      const { manager, game, runner } = createEquipManager();

      await manager.processSelectionStep(1, 'unit', 'warrior', 'reEquip');
      const sword = game.all(Equipment).find(e => e.name === 'Sword')!;
      const step2 = await manager.processSelectionStep(1, 'equipment', sword.id);
      expect(step2.actionComplete).toBe(true);

      expect(runner.actionHistory).toHaveLength(1);
      const entry = recordedAction(runner.actionHistory, 0);
      expect(entry.name).toBe('reEquip');
      expect(entry.player).toBe(1);
      expect(entry.args.unit).toBe('warrior');
      expect(entry.args.equipment).not.toBe(sword.id);
      expect(typeof entry.args.equipment).toBe('object');
    });

    it('does not record a turn that only had a failed/cancelled pending action', async () => {
      const { manager, runner } = createManager();

      await manager.processSelectionStep(1, 'color', 'red', 'pick');
      expect(runner.actionHistory).toHaveLength(0);
    });

    it('records a completed multi-step action in actionHistory (not lost mid-selection)', async () => {
      const { manager, runner } = createManager();

      expect(runner.actionHistory).toHaveLength(0);

      await manager.processSelectionStep(1, 'color', 'red', 'pick');
      await manager.processSelectionStep(1, 'size', 'M');

      // The flow ends with this action, so moveCount is undefined; actionHistory is what shows it counted.
      expect(runner.actionHistory).toHaveLength(1);
      expect(runner.actionHistory[0]).toMatchObject({ name: 'pick' });
    });

    it('replay/clone from actionHistory reproduces the completed multi-step action', async () => {
      const { manager, game, runner } = createEquipManager();

      await manager.processSelectionStep(1, 'unit', 'warrior', 'reEquip');
      const sword = game.all(Equipment).find(e => e.name === 'Sword')!;
      await manager.processSelectionStep(1, 'equipment', sword.id);

      expect(runner.actionHistory).toHaveLength(1);

      const replayRunner = new GameRunner({
        GameClass: EquipGame,
        gameType: 'equip',
        gameOptions: { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'test' },
      });
      replayRunner.start();

      for (let i = 0; i < runner.actionHistory.length; i++) {
        const { actionName, player, args } = deserializeAction(recordedAction(runner.actionHistory, i), replayRunner.game);
        const replayResult = replayRunner.performAction(actionName, player.seat, args);
        expect(replayResult.success).toBe(true);
      }

      expect(replayRunner.actionHistory).toHaveLength(runner.actionHistory.length);
      const { name, player, args } = recordedAction(runner.actionHistory, 0);
      const replayed = recordedAction(replayRunner.actionHistory, 0);
      expect({ name: replayed.name, player: replayed.player, args: replayed.args })
        .toEqual({ name, player, args });
    });
  });
});
