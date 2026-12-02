import { describe, it, expect, vi } from 'vitest';
import { ref } from 'vue';
import {
  Game,
  Player,
  Piece,
  Space,
  Action,
  loop,
  eachPlayer,
  actionStep,
  type GameOptions,
} from '../index.js';
import { buildActionMetadata, buildPickMetadata } from './action-metadata.js';
import { worldAction } from '../../world/action.js';
import { resolveMultiSelect } from '../utils/resolve-multiselect.js';
import { useActionController, type EnrichedActionMetadata } from '../../ui/composables/useActionController.js';
import type { ChoiceSelection, ElementsSelection } from '../action/types.js';
import { GameRunner } from '../../runtime/index.js';
import { buildPlayerState } from '../../session/utils.js';

class MultiSelectMetadataGame extends Game<MultiSelectMetadataGame, Player> {
  board!: Space<MultiSelectMetadataGame>;

  constructor(options: GameOptions) {
    super(options);
    this.board = this.create(Space<MultiSelectMetadataGame>, 'board');
    this.board.create(Piece<MultiSelectMetadataGame>, 'token-a');
    this.board.create(Piece<MultiSelectMetadataGame>, 'token-b');
    this.board.create(Piece<MultiSelectMetadataGame>, 'token-c');

    this.registerAction(
      Action.create<MultiSelectMetadataGame>('pickChoice')
        .chooseFrom('flavor', {
          prompt: 'Choose flavors',
          choices: ['vanilla', 'chocolate', 'mint'],
          multiSelect: () => ({ min: 2, max: 2 }),
        })
        .execute(() => ({ success: true })),
    );

    this.registerAction(
      Action.create<MultiSelectMetadataGame>('pickChoiceUndefined')
        .chooseFrom('flavor', {
          prompt: 'Choose a flavor',
          choices: ['vanilla', 'chocolate', 'mint'],
          // @ts-expect-error - a function-valued multiSelect must return a count (#509).
          multiSelect: () => undefined,
        })
        .execute(() => ({ success: true })),
    );

    this.registerAction(
      Action.create<MultiSelectMetadataGame>('pickChoiceStaticNumber')
        .chooseFrom('flavor', {
          prompt: 'Choose flavors',
          choices: ['vanilla', 'chocolate', 'mint'],
          multiSelect: 2,
        })
        .execute(() => ({ success: true })),
    );

    this.registerAction(
      Action.create<MultiSelectMetadataGame>('pickElements')
        .chooseElements('items', {
          prompt: 'Choose one to three tokens',
          elements: (ctx) => [...(ctx.game as MultiSelectMetadataGame).board.all(Piece)],
          multiSelect: () => ({ min: 1, max: 3 }),
        })
        .execute(() => ({ success: true })),
    );

    this.registerAction(
      Action.create<MultiSelectMetadataGame>('pickElementsStaticConfig')
        .chooseElements('items', {
          prompt: 'Choose tokens',
          elements: (ctx) => [...(ctx.game as MultiSelectMetadataGame).board.all(Piece)],
          multiSelect: { min: 1, max: 2 },
        })
        .execute(() => ({ success: true })),
    );

    this.setFlow({
      root: loop({
        maxIterations: 10,
        do: eachPlayer({
          do: actionStep({ actions: ['pickChoice'] }),
        }),
      }),
    });
  }
}

function makeGame(): { game: MultiSelectMetadataGame; player: Player } {
  const game = new MultiSelectMetadataGame({
    playerCount: 2,
    playerNames: ['Alice', 'Bob'],
    seed: 'metadata-multiselect-test',
  });
  game.startFlow();
  const player = game.getPlayer(1)!;
  return { game, player };
}

function getSelection(
  game: MultiSelectMetadataGame,
  actionName: string,
): ChoiceSelection | ElementsSelection {
  const actions = (game as any)._actions as Map<string, { selections: unknown[] }>;
  const actionDef = actions.get(actionName);
  if (!actionDef) throw new Error(`action "${actionName}" not registered`);
  return actionDef.selections[0] as ChoiceSelection | ElementsSelection;
}

describe('buildPickMetadata: function-valued multiSelect (bot-01 / C.2)', () => {
  it('resolves a function-valued multiSelect to a concrete {min,max} on a choice selection', () => {
    const { game, player } = makeGame();
    const selection = getSelection(game, 'pickChoice');

    const meta = buildPickMetadata(game, player, 'pickChoice', selection);

    expect(meta.multiSelect).toEqual({ min: 2, max: 2 });
  });

  it('resolves a function-valued multiSelect to a concrete {min,max} on an elements selection', () => {
    const { game, player } = makeGame();
    const selection = getSelection(game, 'pickElements');

    const meta = buildPickMetadata(game, player, 'pickElements', selection);

    expect(meta.multiSelect).toEqual({ min: 1, max: 3 });
  });

  it('refuses a multiSelect function that returns undefined, naming the selection (#509)', () => {
    const { game, player } = makeGame();
    const selection = getSelection(game, 'pickChoiceUndefined');

    expect(() => buildPickMetadata(game, player, 'pickChoiceUndefined', selection)).toThrow(
      'Selection "flavor": its multiSelect function returned undefined',
    );
  });

  it('still emits a static number multiSelect on a choice selection (negative control)', () => {
    const { game, player } = makeGame();
    const selection = getSelection(game, 'pickChoiceStaticNumber');

    const meta = buildPickMetadata(game, player, 'pickChoiceStaticNumber', selection);

    expect(meta.multiSelect).toEqual({ min: 1, max: 2 });
  });

  it('still emits a static {min,max} multiSelect on an elements selection (negative control)', () => {
    const { game, player } = makeGame();
    const selection = getSelection(game, 'pickElementsStaticConfig');

    const meta = buildPickMetadata(game, player, 'pickElementsStaticConfig', selection);

    expect(meta.multiSelect).toEqual({ min: 1, max: 2 });
  });

  it('parity: buildPickMetadata (panel) and resolveMultiSelect (enumeration) agree on the resolved config', () => {
    const { game, player } = makeGame();
    const selection = getSelection(game, 'pickElements');
    const ctx = { game, player, args: {} };

    const panelResolved = buildPickMetadata(game, player, 'pickElements', selection).multiSelect;
    const enumerationResolved = resolveMultiSelect(selection, ctx);

    expect(panelResolved).toEqual(enumerationResolved);
    expect(panelResolved).toEqual({ min: 1, max: 3 });
  });

  it('parity holds for a choice selection too', () => {
    const { game, player } = makeGame();
    const selection = getSelection(game, 'pickChoice');
    const ctx = { game, player, args: {} };

    const panelResolved = buildPickMetadata(game, player, 'pickChoice', selection).multiSelect;
    const enumerationResolved = resolveMultiSelect(selection, ctx);

    expect(panelResolved).toEqual(enumerationResolved);
    expect(panelResolved).toEqual({ min: 2, max: 2 });
  });

  describe('panel completion (C.2): the controller drives a dynamic multiSelect natively', () => {
    it('toggleMultiSelect accepts values for a dynamic-multiSelect pick instead of falling back to single-select', async () => {
      const { game, player } = makeGame();
      const selection = getSelection(game, 'pickElements');
      const pickMeta = buildPickMetadata(game, player, 'pickElements', selection);

      expect(pickMeta.multiSelect).toEqual({ min: 1, max: 3 });

      const actionMetadata = ref<Record<string, EnrichedActionMetadata> | undefined>({
        pickElements: {
          name: 'pickElements',
          prompt: 'Choose one to three tokens',
          selections: [pickMeta],
        },
      });
      const availableActions = ref<string[]>(['pickElements']);
      const isMyTurn = ref(true);
      const sendAction = vi.fn().mockResolvedValue({ success: true });

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('pickElements');
      await controller.toggleMultiSelect('items', 1);

      expect(controller.multiSelectDraft.value).toEqual({
        selectionName: 'items',
        values: [1],
        copies: [0],
      });
    });
  });
});

describe('every action is in the Action Panel (#1643)', () => {
  it('gives an action builder no way to hide the action from the panel', () => {
    expect('suppressFromActionPanel' in Action.create('anything')).toBe(false);
    expect('suppressFromActionPanel' in worldAction('anything')).toBe(false);
  });
});

class DivergenceGame extends Game<DivergenceGame, Player> {
  board!: Space<DivergenceGame>;
  conditionOpen = true;

  constructor(options: GameOptions) {
    super(options);
    this.board = this.create(Space<DivergenceGame>, 'board');

    this.registerAction(
      Action.create<DivergenceGame>('conditional')
        .condition({ 'condition open': (ctx) => (ctx.game as DivergenceGame).conditionOpen })
        .execute(() => ({ success: true })),
    );

    this.registerAction(
      Action.create<DivergenceGame>('always')
        .execute(() => ({ success: true })),
    );

    this.setFlow({
      root: loop({
        maxIterations: 5,
        do: eachPlayer({
          do: actionStep({ actions: ['conditional', 'always'] }),
        }),
      }),
    });
  }
}

function makeDivergenceRunner(): GameRunner<DivergenceGame> {
  const runner = new GameRunner<DivergenceGame>({
    GameClass: DivergenceGame,
    gameType: 'divergence-test',
    gameOptions: { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'divergence-test' },
  });
  runner.start();
  return runner;
}

function seatOneActionSets(runner: GameRunner<DivergenceGame>): { available: string[]; metadataKeys: string[] } {
  const state = buildPlayerState(runner, 1, { includeActionMetadata: true });
  if (!state.availableActions) throw new Error('buildPlayerState returned no availableActions for the seat');
  return { available: state.availableActions, metadataKeys: Object.keys(state.actionMetadata ?? {}) };
}

describe('SPACE-05 (D26): availableActions and actionMetadata cannot diverge', () => {
  it('drops a now-false-condition action from BOTH availableActions and actionMetadata (no divergence)', () => {
    const runner = makeDivergenceRunner();

    const preFlip = runner.getFlowState();
    expect(preFlip?.availableActions).toContain('conditional');

    runner.game.conditionOpen = false;

    const { available, metadataKeys } = seatOneActionSets(runner);

    expect(available).not.toContain('conditional');
    expect(metadataKeys).not.toContain('conditional');
    expect(available.slice().sort()).toEqual(metadataKeys.slice().sort());
  });

  it('negative control: a condition-true action appears in both sets', () => {
    const { available, metadataKeys } = seatOneActionSets(makeDivergenceRunner());

    expect(available).toContain('conditional');
    expect(metadataKeys).toContain('conditional');
    expect(available).toContain('always');
    expect(metadataKeys).toContain('always');
    expect(available.slice().sort()).toEqual(metadataKeys.slice().sort());
  });

  it('UI defense-in-depth: start() on a metadata-missing action does not throw and does not strand the board', async () => {
    const actionMetadata = ref<Record<string, EnrichedActionMetadata> | undefined>({});
    const availableActions = ref<string[]>(['ghostAction']);
    const isMyTurn = ref(true);
    const sendAction = vi.fn().mockResolvedValue({ success: true });

    const controller = useActionController({
      sendAction,
      availableActions,
      actionMetadata,
      isMyTurn,
      autoExecute: false,
    });

    let thrown: unknown = null;
    let result: { success: boolean; error?: string } | undefined;
    try {
      result = await controller.start('ghostAction');
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeNull();
    expect(result?.success).toBe(false);
    expect(controller.currentAction.value).toBeNull();
  });
});

class DestructiveEmphasisGame extends Game<DestructiveEmphasisGame, Player> {
  board!: Space<DestructiveEmphasisGame>;

  constructor(options: GameOptions) {
    super(options);
    this.board = this.create(Space<DestructiveEmphasisGame>, 'board');

    this.registerAction(
      Action.create<DestructiveEmphasisGame>('endSurvivor')
        .prompt('Careful: end this survivor, scattering everything you carry across the map')
        .destructive()
        .execute(() => ({ success: true })),
    );

    this.registerAction(
      Action.create<DestructiveEmphasisGame>('lookAround')
        .prompt('Look around the sector you are standing in')
        .execute(() => ({ success: true })),
    );

    this.setFlow({
      root: loop({
        maxIterations: 5,
        do: eachPlayer({
          name: 'turn',
          do: actionStep({ actions: ['endSurvivor', 'lookAround'] }),
        }),
      }),
    });
  }
}

describe('buildActionMetadata: destructive (#268)', () => {
  it('emits destructive:true for an action built with .destructive(), and omits the key otherwise', () => {
    const game = new DestructiveEmphasisGame({
      playerCount: 2,
      playerNames: ['Alice', 'Bob'],
      seed: 'destructive-emphasis-test',
    });
    game.startFlow();
    const player = game.getPlayer(1)!;

    const metadata = buildActionMetadata(game, player, ['endSurvivor', 'lookAround']);

    expect(metadata.endSurvivor.destructive).toBe(true);
    // Absent rather than undefined: this record is sent as JSON, where an undefined key vanishes.
    expect('destructive' in metadata.lookAround).toBe(false);
  });
});
