import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ref, nextTick } from 'vue';
import {
  Game,
  Space,
  Piece,
  Player,
  Action,
  type FlowDefinition,
  loop,
  eachPlayer,
  actionStep,
  type FlowContext,
} from '../engine/index.js';
import { createPlayerView } from '../engine/utils/snapshot.js';
import { GameRunner } from '../runtime/runner.js';
import { createHeadlessSession } from '../testing/headless-session.js';
import { initialProgress, nextProgress } from '../engine/tutorial/progress.js';
import { buildPlayerState, buildActionMetadata } from './utils.js';
import { buildSingleActionMetadata } from '../engine/element/action-metadata.js';
import type { TutorialDefinition } from '../engine/tutorial/types.js';
import { useActionController, type EnrichedActionMetadata } from '../ui/composables/useActionController.js';

class TestGame extends Game<TestGame, Player> {
  board!: Board;
  hands!: Hand[];

  constructor(options: { playerCount: number; playerNames?: string[]; seed?: string }) {
    super(options);

    this.registerElements([Card, Hand, Board]);

    this.board = this.create(Board, 'board');

    this.hands = [];
    for (const player of this.all(Player)) {
      const hand = this.create(Hand, `hand-${player.seat}`);
      hand.player = player;
      hand.contentsVisibleToOwner();
      this.hands.push(hand);
    }

    for (const [i, hand] of this.hands.entries()) {
      hand.create(Card, `secret-${i + 1}`, { value: (i + 1) * 10 });
    }

    const animateAction = Action.create('strike')
      .prompt('Strike')
      .execute((_args, ctx) => {
        ctx.game.animate('combat', { damage: 5 });
      });

    const multiAnimateAction = Action.create('combo')
      .prompt('Combo')
      .execute((_args, ctx) => {
        ctx.game.animate('slash', { target: 'a' });
        ctx.game.animate('thrust', { target: 'b' });
        ctx.game.animate('finisher', { target: 'c' });
      });

    const passAction = Action.create('pass')
      .prompt('Pass turn')
      .execute(() => {});

    this.registerActions(animateAction, multiAnimateAction, passAction);

    const gameFlow: FlowDefinition = {
      root: loop({
        while: (ctx: FlowContext) => (ctx.get<number>('round') ?? 1) <= 3,
        maxIterations: 10,
        do: eachPlayer({
          do: actionStep({
            actions: ['strike', 'combo', 'pass'],
          }),
        }),
      }),
      setup: (ctx) => ctx.set('round', 1),
    };
    this.setFlow(gameFlow);
  }
}

class Card extends Piece<TestGame> {
  value!: number;
}

class Hand extends Space<TestGame> {}
class Board extends Space<TestGame> {}

describe('buildPlayerState - single truth view (SES-01)', () => {
  let runner: GameRunner<TestGame>;

  beforeEach(() => {
    runner = new GameRunner({
      GameClass: TestGame,
      gameType: 'test-game',
      gameOptions: { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'test' },
    });
    runner.start();
  });

  it('returns view field with truth state and no currentView field', () => {
    const state = buildPlayerState(runner, 1);

    expect(state.view).toBeDefined();
    expect(typeof state.view).toBe('object');

    expect('currentView' in state).toBe(false);

    const directView = runner.getPlayerView(1).state;
    expect(state.view).toEqual(directView);
  });

  it('preserves per-player visibility filtering', () => {
    const stateP1 = buildPlayerState(runner, 1);
    const stateP2 = buildPlayerState(runner, 2);

    expect(stateP1.view).not.toEqual(stateP2.view);
  });
});

describe('buildPlayerState - availableActions scoped to current player', () => {
  let runner: GameRunner<TestGame>;

  beforeEach(() => {
    runner = new GameRunner({
      GameClass: TestGame,
      gameType: 'test-game',
      gameOptions: { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'test' },
    });
    runner.start();
  });

  it('current player sees available actions', () => {
    const state = buildPlayerState(runner, 1);
    expect(state.isMyTurn).toBe(true);
    expect(state.availableActions).toBeDefined();
    expect(state.availableActions!.length).toBeGreaterThan(0);
  });

  it('non-current player sees empty available actions', () => {
    const state = buildPlayerState(runner, 2);
    expect(state.isMyTurn).toBe(false);
    expect(state.availableActions).toEqual([]);
  });

  it('non-current player gets no action metadata even when requested', () => {
    const state = buildPlayerState(runner, 2, { includeActionMetadata: true });
    expect(state.isMyTurn).toBe(false);
    expect(state.availableActions).toEqual([]);
    expect(state.actionMetadata).toBeUndefined();
  });
});

describe('buildPlayerState - animation events (SES-02)', () => {
  let runner: GameRunner<TestGame>;

  beforeEach(() => {
    runner = new GameRunner({
      GameClass: TestGame,
      gameType: 'test-game',
      gameOptions: { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'test' },
    });
    runner.start();
  });

  it('includes animationEvents when game has pending events', () => {
    runner.performAction('strike', 1, {});

    const state = buildPlayerState(runner, 1);

    expect(state.animationEvents).toBeDefined();
    expect(state.animationEvents!.length).toBeGreaterThan(0);
    expect(state.animationEvents![0].type).toBe('combat');
    expect(state.lastAnimationEventId).toBe(state.animationEvents![state.animationEvents!.length - 1].id);
  });

  it('omits animationEvents when buffer is empty', () => {
    const state = buildPlayerState(runner, 1);

    expect(state.animationEvents).toBeUndefined();
    expect(state.lastAnimationEventId).toBeUndefined();
  });

  it('includes all animation events from a single action', () => {
    runner.performAction('combo', 1, {});

    const state = buildPlayerState(runner, 1);

    expect(state.animationEvents).toHaveLength(3);
    expect(state.animationEvents![0].id).toBe(1);
    expect(state.animationEvents![1].id).toBe(2);
    expect(state.animationEvents![2].id).toBe(3);
    expect(state.lastAnimationEventId).toBe(3);
  });
});

class TutorialParityGame extends Game<TutorialParityGame, Player> {
  moves = 0;

  constructor(options: { playerCount: number; playerNames?: string[]; seed?: string }) {
    super(options);
    this.registerElements([ParitySpace]);

    const moveAction = Action.create('move')
      .prompt('Move a piece')
      .chooseFrom('piece', { choices: ['a', 'b', 'c'] })
      .execute(() => {
        this.moves += 1;
      });

    const passAction = Action.create('pass')
      .prompt('Pass')
      .execute(() => {});

    this.registerActions(moveAction, passAction);

    const flow: FlowDefinition = {
      root: loop({
        while: () => true,
        maxIterations: 20,
        do: eachPlayer({
          do: actionStep({ actions: ['move', 'pass'] }),
        }),
      }),
    };
    this.setFlow(flow);
  }
}

class ParitySpace extends Space<TutorialParityGame> {}

const PARITY_TUTORIAL: TutorialDefinition = {
  learnerSeat: 1,
  steps: [
    { id: 'intro', gate: { action: 'move' }, suppressAutoFill: true },
    { id: 'next', gate: { action: 'pass' } },
  ],
};

const SUPPRESS_TUTORIAL: TutorialDefinition = {
  learnerSeat: 1,
  steps: [
    { id: 'teach-move', gate: { action: 'move' }, suppressAutoFill: true },
  ],
};

function tutorialOf(game: Game, def: TutorialDefinition) {
  return {
    start: (seat: number) => game.tutorialProgress.set(seat, initialProgress(def)),
    advance: (seat: number) =>
      game.tutorialProgress.set(seat, nextProgress(def, game.tutorialProgress.get(seat)?.stepId ?? null)),
    exit: (seat: number) =>
      game.tutorialProgress.set(seat, { stepId: game.tutorialProgress.get(seat)?.stepId ?? null, status: 'exited' }),
  };
}

describe('tutorial projection parity (buildPlayerState vs createPlayerView)', () => {
  let runner: GameRunner<TutorialParityGame>;
  let controller: ReturnType<typeof tutorialOf>;

  beforeEach(() => {
    runner = new GameRunner<TutorialParityGame>({
      GameClass: TutorialParityGame,
      gameType: 'parity-test',
      gameOptions: {
        playerCount: 2,
        playerNames: ['Alice', 'Bob'],
        seed: 'parity',
        tutorial: PARITY_TUTORIAL,
      },
    });
    runner.start();
    controller = tutorialOf(runner.game, PARITY_TUTORIAL);
  });

  it('omits tutorial + disabledActions when no tutorial running', () => {
    const pgs = buildPlayerState(runner, 1);
    const psv = createPlayerView(runner.game, 1);

    expect(pgs.tutorial).toBeUndefined();
    expect(pgs.disabledActions).toBeUndefined();
    expect(psv.tutorial).toBeUndefined();
    expect(psv.disabledActions).toBeUndefined();
  });

  it('both projections surface identical tutorial + disabledActions when running', () => {
    controller.start(1);

    const pgs = buildPlayerState(runner, 1);
    const psv = createPlayerView(runner.game, 1);

    expect(pgs.tutorial).toBeDefined();
    expect(psv.tutorial).toBeDefined();
    expect(pgs.tutorial).toEqual(psv.tutorial);

    expect(pgs.disabledActions).toBeDefined();
    expect(psv.disabledActions).toBeDefined();
    expect(pgs.disabledActions).toEqual(psv.disabledActions);
  });

  it('tutorial field carries stepId and suppressAutoFill from the step', () => {
    controller.start(1);

    const pgs = buildPlayerState(runner, 1);

    expect(pgs.tutorial?.stepId).toBe('intro');
    expect(pgs.tutorial?.suppressAutoFill).toBe(true);
  });

  it('disabledActions names actions gated by the step', () => {
    controller.start(1);

    const pgs = buildPlayerState(runner, 1);

    expect(pgs.disabledActions?.['pass']).toBeDefined();
    expect(pgs.disabledActions?.['move']).toBeUndefined();
  });

  it('omits tutorial for seat 2 when only seat 1 has started', () => {
    controller.start(1);

    const pgs2 = buildPlayerState(runner, 2);
    const psv2 = createPlayerView(runner.game, 2);

    expect(pgs2.tutorial).toBeUndefined();
    expect(psv2.tutorial).toBeUndefined();
  });

  it('omits tutorial + disabledActions for spectator (position 0)', () => {
    controller.start(1);

    const pgs0 = buildPlayerState(runner, 0);

    expect(pgs0.tutorial).toBeUndefined();
    expect(pgs0.disabledActions).toBeUndefined();

    const psv0 = createPlayerView(runner.game, 0);
    expect(psv0.tutorial).toBeUndefined();
    expect(psv0.disabledActions).toBeUndefined();
  });

  it('tutorial absent after exit (status exited)', () => {
    controller.start(1);
    controller.exit(1);

    const pgs = buildPlayerState(runner, 1);
    const psv = createPlayerView(runner.game, 1);

    expect(pgs.tutorial).toBeUndefined();
    expect(psv.tutorial).toBeUndefined();
  });

  it('tutorial absent after completion (status completed)', () => {
    controller.start(1);
    controller.advance(1);
    controller.advance(1);

    const pgs = buildPlayerState(runner, 1);
    const psv = createPlayerView(runner.game, 1);

    expect(pgs.tutorial).toBeUndefined();
    expect(psv.tutorial).toBeUndefined();
  });

  it('parity holds across step advance', () => {
    controller.start(1);
    controller.advance(1);

    const pgs = buildPlayerState(runner, 1);
    const psv = createPlayerView(runner.game, 1);

    expect(pgs.tutorial).toEqual(psv.tutorial);
    expect(pgs.disabledActions).toEqual(psv.disabledActions);
    expect(pgs.tutorial?.stepId).toBe('next');
  });
});

const CROSS_LAYER_TUTORIAL: TutorialDefinition = {
  learnerSeat: 1,
  steps: [
    {
      id: 'intro',
      gate: { action: 'move' },
      suppressAutoFill: true,
      advanceWhen: { 'a piece has moved': ({ game }) => (game as TutorialParityGame).moves > 0 },
    },
    { id: 'next', gate: { action: 'pass' } },
  ],
};

describe('cross-layer integration: engine progress → live session host → projection', () => {
  async function newSession() {
    const session = createHeadlessSession(
      { gameClass: TutorialParityGame, gameType: 'parity-test', minPlayers: 2, maxPlayers: 2, tutorial: CROSS_LAYER_TUTORIAL },
      // Full history: the rewind below reaches behind the current turn.
      { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'cross-layer', fullHistory: true },
    );
    await session.start();
    expect((await session.send(1, { type: 'startTutorial', player: 1 })).success).toBe(true);
    return session;
  }

  it('startTutorial → projection shows step + gated action reason', async () => {
    const session = await newSession();

    const state = session.playerState(1);

    expect(state.tutorial?.stepId).toBe('intro');
    expect(state.disabledActions?.['pass']).toBeDefined();
  });

  it('rewind rewinds the active step in lockstep (tutorialProgress is serialized state)', async () => {
    const session = await newSession();
    expect(session.playerState(1).tutorial?.stepId).toBe('intro');

    const result = await session.send(1, { type: 'action', actionName: 'move', player: 1, args: { piece: 'a' } });
    expect(result.success).toBe(true);
    expect(session.playerState(1).tutorial?.stepId).toBe('next');

    const rewindResult = await session.send(1, { type: 'debugRewind', actionIndex: 0 });
    expect(rewindResult.success).toBe(true);

    expect(session.playerState(1).tutorial?.stepId).toBe('intro');
  });

  it('gating is inert after exit — all available actions enabled', async () => {
    const session = await newSession();
    expect((await session.send(1, { type: 'exitTutorial', player: 1 })).success).toBe(true);

    const state = session.playerState(1);
    expect(state.tutorial).toBeUndefined();
    expect(state.disabledActions).toBeUndefined();
  });
});

describe('end-to-end suppressAutoFill: buildPlayerState projection → useActionController', () => {
  it('auto-fill is suppressed when the projection carries suppressAutoFill:true', async () => {
    const runner = new GameRunner<TutorialParityGame>({
      GameClass: TutorialParityGame,
      gameType: 'suppress-test',
      gameOptions: {
        playerCount: 2,
        playerNames: ['Alice', 'Bob'],
        seed: 'suppress',
        tutorial: SUPPRESS_TUTORIAL,
      },
    });
    runner.start();

    tutorialOf(runner.game, SUPPRESS_TUTORIAL).start(1);

    const pgs = buildPlayerState(runner, 1);

    expect(pgs.tutorial?.suppressAutoFill).toBe(true);
    expect(pgs.tutorial?.stepId).toBe('teach-move');

    const tutorialStep = ref(pgs.tutorial);
    const fetchChoices = vi.fn().mockResolvedValue({
      success: true,
      choices: [{ value: 'a', display: 'A' }],
    });

    const actionMeta: EnrichedActionMetadata = {
      name: 'move',
      prompt: 'Move a piece',
      selections: [
        {
          name: 'piece',
          type: 'choice',
          prompt: 'Select a piece',
          choices: [{ value: 'a', display: 'A' }],
        },
      ],
    };

    const controller2 = useActionController({
      sendAction: vi.fn().mockResolvedValue({ success: true }),
      availableActions: ref(['move']),
      actionMetadata: ref({ move: actionMeta }),
      isMyTurn: ref(true),
      autoExecute: false,
      playerSeat: ref(1),
      fetchPickChoices: fetchChoices,
      tutorialStep,
    });

    await controller2.start('move');
    await nextTick();

    const currentArgs = controller2.currentArgs.value;
    expect(currentArgs['piece']).toBeUndefined();
  });

  it('auto-fill fires normally when no tutorial step is active', async () => {
    const fetchChoices = vi.fn().mockResolvedValue({
      success: true,
      choices: [{ value: 'a', display: 'A' }],
    });

    const actionMeta: EnrichedActionMetadata = {
      name: 'move',
      prompt: 'Move a piece',
      selections: [
        {
          name: 'piece',
          type: 'choice',
          prompt: 'Select a piece',
          choices: [{ value: 'a', display: 'A' }],
        },
      ],
    };

    const controller = useActionController({
      sendAction: vi.fn().mockResolvedValue({ success: true }),
      availableActions: ref(['move']),
      actionMetadata: ref({ move: actionMeta }),
      isMyTurn: ref(true),
      autoExecute: false,
      playerSeat: ref(1),
      fetchPickChoices: fetchChoices,
    });

    await controller.start('move');
    await nextTick();

    const currentArgs = controller.currentArgs.value;
    expect(currentArgs['piece']).toBe('a');
  });
});

describe('buildPlayerState - hasTutorial field', () => {
  let runner: GameRunner<TestGame>;

  beforeEach(() => {
    runner = new GameRunner({
      GameClass: TestGame,
      gameType: 'test-game',
      gameOptions: { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'tutorial-test' },
    });
    runner.start();
  });

  it('hasTutorial is true for the learner seat when runner.game has a tutorialDefinition', () => {
    (runner.game as any).tutorialDefinition = {
      learnerSeat: 1,
      steps: [{ id: 'intro', gate: { action: 'pass' }, content: [{ text: 'Test.' }] }],
    };

    const state = buildPlayerState(runner, 1);
    expect(state.hasTutorial).toBe(true);
  });

  it('hasTutorial is absent when game has no tutorialDefinition', () => {
    expect((runner.game as any).tutorialDefinition).toBeUndefined();

    const state = buildPlayerState(runner, 1);
    expect(state.hasTutorial).toBeUndefined();
  });

  it('hasTutorial is absent for every seat but the learner seat, and for spectators (#678)', () => {
    (runner.game as any).tutorialDefinition = {
      learnerSeat: 2,
      steps: [{ id: 'intro', gate: { action: 'pass' }, content: [{ text: 'Test.' }] }],
    };

    expect(buildPlayerState(runner, 2).hasTutorial).toBe(true);
    expect(buildPlayerState(runner, 1).hasTutorial).toBeUndefined();
    expect(buildPlayerState(runner, 0).hasTutorial).toBeUndefined();
  });

  it('sends no seat or spectator a global action count or history index (#449)', () => {
    for (const position of [1, 2, 0]) {
      const state = buildPlayerState(runner, position) as unknown as Record<string, unknown>;
      expect(state).not.toHaveProperty('actionCount');
      expect(state).not.toHaveProperty('turnStartActionIndex');
    }
  });
});

// manual must reach the client through both metadata builders, unlike undoable, which is server-only.

describe('manual propagation through session build functions (AUTOEXEC-01)', () => {
  function makeManualPropagationGame(): { game: TestManualGame; player: Player } {
    const game = new TestManualGame({ playerCount: 1 });

    const drawAction = Action.create<TestManualGame>('draw')
      .manual()
      .execute(() => {});

    const passAction = Action.create<TestManualGame>('pass')
      .prompt('Pass')
      .execute(() => {});

    (game as any)._actions = new Map([
      ['draw', drawAction],
      ['pass', passAction],
    ]);

    const player = game.getPlayer(1)!;
    return { game, player };
  }

  describe('buildActionMetadata (available-actions path)', () => {
    it('carries manual: true for a .manual() action', () => {
      const { game, player } = makeManualPropagationGame();
      const metadata = buildActionMetadata(game, player, ['draw']);
      expect(metadata['draw']?.manual).toBe(true);
    });

    it('omits manual for a plain action', () => {
      const { game, player } = makeManualPropagationGame();
      const metadata = buildActionMetadata(game, player, ['pass']);
      expect(metadata['pass']?.manual).toBeUndefined();
    });
  });

  describe('buildSingleActionMetadata (followUp path)', () => {
    it('carries manual: true for a .manual() action reached as a followUp', () => {
      const { game, player } = makeManualPropagationGame();
      const metadata = buildSingleActionMetadata(game, player, 'draw');
      expect(metadata?.manual).toBe(true);
    });

    it('omits manual for a plain action reached as a followUp', () => {
      const { game, player } = makeManualPropagationGame();
      const metadata = buildSingleActionMetadata(game, player, 'pass');
      expect(metadata?.manual).toBeUndefined();
    });
  });
});

class TestManualGame extends Game<TestManualGame, Player> {}

describe('buildPlayerState - a seat with no name (#906, #1044)', () => {
  it('names it by its seat, as the shell, the lobby and the dev host do', () => {
    const runner = new GameRunner({
      GameClass: TestGame,
      gameType: 'test-game',
      gameOptions: { playerCount: 2, playerNames: ['', 'Bob'], seed: 'test' },
    });
    runner.start();
    const state = buildPlayerState(runner, 1);
    expect(state.players.map((p) => p.name)).toEqual(['Player 1', 'Bob']);
  });
});
