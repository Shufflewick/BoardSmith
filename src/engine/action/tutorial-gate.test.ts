import { describe, it, expect, beforeEach } from 'vitest';
import { Game, Player, Action, simultaneousActionStep } from '../index.js';
import { ActionExecutor } from './action.js';
import type { TutorialDefinition, TutorialProgress } from '../tutorial/types.js';

class TutorialTestGame extends Game<TutorialTestGame, Player> {}

function makeMoveAction() {
  return Action.create('move')
    .chooseFrom('piece', { choices: ['c3', 'e5'] })
    .chooseFrom('destination', { choices: ['d4', 'f6'] })
    .execute(() => {});
}

function makePassAction() {
  return Action.create('pass')
    .execute(() => {});
}

const tutorialDef: TutorialDefinition = {
  learnerSeat: 1,
  steps: [
    {
      id: 'step1',
      gate: { action: 'move' },
    },
  ],
};

const runningProgress: TutorialProgress = { stepId: 'step1', status: 'running' };

function offerMoveAndPass(game: TutorialTestGame): void {
  game.setFlow({ root: simultaneousActionStep({ actions: ['move', 'pass'] }) });
  game.startFlow();
}

function makeGame(withTutorial: boolean): TutorialTestGame {
  const game = new TutorialTestGame({ playerCount: 2 });
  game.registerActions(makeMoveAction(), makePassAction());
  offerMoveAndPass(game);

  if (withTutorial) {
    game.tutorialDefinition = tutorialDef;
    game.tutorialProgress.set(1, runningProgress);
  }

  return game;
}

describe('Tutorial gate — TUT-02', () => {
  let game: TutorialTestGame;
  let executor: ActionExecutor;
  let player1: Player;
  let player2: Player;

  describe('with tutorial running for seat 1', () => {
    beforeEach(() => {
      game = makeGame(true);
      executor = game.getActionExecutor();
      player1 = game.getPlayer(1)!;
      player2 = game.getPlayer(2)!;
    });

    it('getDisabledActions names the out-of-step action with a reason', () => {
      const disabled = game.getDisabledActions(1);

      expect(typeof disabled).toBe('object');
      expect('pass' in disabled).toBe(true);
      expect(disabled['pass']).toBeTruthy();
      expect(disabled['pass'].length).toBeGreaterThan(0);
    });

    it('getDisabledActions does NOT include the allowed action', () => {
      const disabled = game.getDisabledActions(1);

      expect('move' in disabled).toBe(false);
    });

    it('getChoices: piece selection — all choices enabled (action-only gate, no selections map)', () => {
      const moveAction = game.getAction('move')!;
      const pieceSel = moveAction.selections[0];

      const choices = executor.getChoices(pieceSel, player1, {}, 'move');

      expect(choices.every(c => c.disabled === false)).toBe(true);
    });

    it('getChoices: destination selection — all choices enabled (action-only gate, no selections map)', () => {
      const moveAction = game.getAction('move')!;
      const destSel = moveAction.selections[1];

      const choices = executor.getChoices(destSel, player1, {}, 'move');

      expect(choices.every(c => c.disabled === false)).toBe(true);
    });

    it('move action remains available despite target gating (hasValidSelectionPath)', () => {
      const available = game.getAvailableActions(player1);
      const names = available.map(a => a.name);

      expect(names).toContain('move');
    });

    it('pass action also remains available (it is not value-gated, just action-level flagged)', () => {
      const available = game.getAvailableActions(player1);
      const names = available.map(a => a.name);

      expect(names).toContain('pass');
    });

    it('validateSelection accepts any destination within the allowed action (no per-value gate)', () => {
      const moveAction = game.getAction('move')!;
      const destSel = moveAction.selections[1];

      const d4Result = executor.validateSelection(destSel, 'd4', player1, {}, 'move');
      const f6Result = executor.validateSelection(destSel, 'f6', player1, {}, 'move');

      expect(d4Result.valid).toBe(true);
      expect(d4Result.errors).toHaveLength(0);
      expect(f6Result.valid).toBe(true);
      expect(f6Result.errors).toHaveLength(0);
    });

    it('player 2 (no tutorial progress) sees all destinations enabled', () => {
      const moveAction = game.getAction('move')!;
      const destSel = moveAction.selections[1];

      const choices = executor.getChoices(destSel, player2, {}, 'move');

      expect(choices.every(c => c.disabled === false)).toBe(true);
    });

    it('getDisabledActions returns {} for seat 2 (no tutorial running)', () => {
      const disabled = game.getDisabledActions(2);

      expect(disabled).toEqual({});
    });
  });

  describe('per-selection gate flows through the action pipeline', () => {
    function makeObjectMoveAction() {
      return Action.create('move')
        .chooseFrom('piece', {
          choices: [{ notation: 'c3' }, { notation: 'e5' }],
        })
        .chooseFrom('destination', {
          choices: [{ toNotation: 'd4' }, { toNotation: 'f6' }],
        })
        .execute(() => {});
    }

    const perSelectionDef: TutorialDefinition = {
      learnerSeat: 1,
      steps: [{
        id: 'step-sel',
        gate: {
          action: 'move',
          selections: {
            piece: { notation: 'c3' },
            destination: { toNotation: 'd4' },
          },
        },
      }],
    };

    let selGame: TutorialTestGame;
    let selExecutor: ActionExecutor;
    let selPlayer1: Player;
    let selPlayer2: Player;

    beforeEach(() => {
      selGame = new TutorialTestGame({ playerCount: 2 });
      selGame.registerActions(makeObjectMoveAction(), makePassAction());
      selGame.tutorialDefinition = perSelectionDef;
      selGame.tutorialProgress.set(1, { stepId: 'step-sel', status: 'running' });
      selExecutor = selGame.getActionExecutor();
      selPlayer1 = selGame.getPlayer(1)!;
      selPlayer2 = selGame.getPlayer(2)!;
    });

    it('piece c3 is enabled, piece e5 carries a disabled reason (per-selection gate)', () => {
      const moveAction = selGame.getAction('move')!;
      const pieceSel = moveAction.selections[0];

      const choices = selExecutor.getChoices(pieceSel, selPlayer1, {}, 'move');

      const c3Entry = choices.find(c => (c.value as any).notation === 'c3');
      const e5Entry = choices.find(c => (c.value as any).notation === 'e5');

      expect(c3Entry).toBeDefined();
      expect(c3Entry!.disabled).toBe(false);

      expect(e5Entry).toBeDefined();
      expect(typeof e5Entry!.disabled).toBe('string');
      expect((e5Entry!.disabled as string).length).toBeGreaterThan(0);
    });

    it('destination d4 is enabled, destination f6 carries a disabled reason (per-selection gate)', () => {
      const moveAction = selGame.getAction('move')!;
      const destSel = moveAction.selections[1];

      const choices = selExecutor.getChoices(destSel, selPlayer1, {}, 'move');

      const d4Entry = choices.find(c => (c.value as any).toNotation === 'd4');
      const f6Entry = choices.find(c => (c.value as any).toNotation === 'f6');

      expect(d4Entry).toBeDefined();
      expect(d4Entry!.disabled).toBe(false);

      expect(f6Entry).toBeDefined();
      expect(typeof f6Entry!.disabled).toBe('string');
      expect((f6Entry!.disabled as string).length).toBeGreaterThan(0);
    });

    it('disabled reason names the selection and the required matcher', () => {
      const moveAction = selGame.getAction('move')!;
      const destSel = moveAction.selections[1];

      const choices = selExecutor.getChoices(destSel, selPlayer1, {}, 'move');
      const f6Entry = choices.find(c => (c.value as any).toNotation === 'f6')!;

      const reason = f6Entry.disabled as string;
      expect(reason).toMatch(/destination/i);
    });

    it('each selection is gated independently: piece gate does not affect destination choices', () => {
      const moveAction = selGame.getAction('move')!;
      const destSel = moveAction.selections[1];
      const choices = selExecutor.getChoices(destSel, selPlayer1, {}, 'move');

      expect(choices.some(c => c.disabled === false)).toBe(true);
      expect(choices.some(c => typeof c.disabled === 'string')).toBe(true);
    });

    it('player 2 (no tutorial progress) sees all per-selection choices enabled', () => {
      const moveAction = selGame.getAction('move')!;
      const destSel = moveAction.selections[1];

      const choices = selExecutor.getChoices(destSel, selPlayer2, {}, 'move');

      expect(choices.every(c => c.disabled === false)).toBe(true);
    });

    it('validateSelection rejects the non-matching destination (Selection disabled:)', () => {
      const moveAction = selGame.getAction('move')!;
      const destSel = moveAction.selections[1];

      const result = selExecutor.validateSelection(
        destSel,
        { toNotation: 'f6' },
        selPlayer1,
        {},
        'move',
      );

      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.startsWith('Selection disabled:'))).toBe(true);
    });

    it('validateSelection accepts the matching destination', () => {
      const moveAction = selGame.getAction('move')!;
      const destSel = moveAction.selections[1];

      const result = selExecutor.validateSelection(
        destSel,
        { toNotation: 'd4' },
        selPlayer1,
        {},
        'move',
      );

      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });
  });

  describe('without tutorial (normal play)', () => {
    beforeEach(() => {
      game = makeGame(false);
      executor = game.getActionExecutor();
      player1 = game.getPlayer(1)!;
    });

    it('getChoices for destination selection: all choices enabled (no gate)', () => {
      const moveAction = game.getAction('move')!;
      const destSel = moveAction.selections[1];

      const choices = executor.getChoices(destSel, player1, {}, 'move');

      expect(choices).toEqual([
        { value: 'd4', disabled: false },
        { value: 'f6', disabled: false },
      ]);
    });

    it('getChoices for piece selection: all choices enabled (no gate)', () => {
      const moveAction = game.getAction('move')!;
      const pieceSel = moveAction.selections[0];

      const choices = executor.getChoices(pieceSel, player1, {}, 'move');

      expect(choices).toEqual([
        { value: 'c3', disabled: false },
        { value: 'e5', disabled: false },
      ]);
    });

    it('getDisabledActions returns {} (no tutorial)', () => {
      const disabled = game.getDisabledActions(1);

      expect(disabled).toEqual({});
    });

    it('both move and pass are available in normal play', () => {
      const available = game.getAvailableActions(player1);
      const names = available.map(a => a.name);

      expect(names).toContain('move');
      expect(names).toContain('pass');
    });

    it('validateSelection on any destination is valid (no gate)', () => {
      const moveAction = game.getAction('move')!;
      const destSel = moveAction.selections[1];

      const result = executor.validateSelection(destSel, 'f6', player1, {}, 'move');

      expect(result.valid).toBe(true);
    });
  });

  describe('predicate gate (labeled condition escape hatch)', () => {
    it('blocks all available actions when labeled predicate returns false', () => {
      const predicateGame = makeGame(false);
      predicateGame.tutorialDefinition = {
        learnerSeat: 1,
        steps: [
          {
            id: 'pred-step',
            gate: { 'must be player turn': (_ctx) => false },
          },
        ],
      };
      predicateGame.tutorialProgress.set(1, { stepId: 'pred-step', status: 'running' });
      predicateGame.registerActions(makeMoveAction(), makePassAction());

      const disabled = predicateGame.getDisabledActions(1);

      expect('move' in disabled).toBe(true);
      expect('pass' in disabled).toBe(true);
    });

    it('permits all actions when labeled predicate returns true', () => {
      const predicateGame = makeGame(false);
      predicateGame.tutorialDefinition = {
        learnerSeat: 1,
        steps: [
          {
            id: 'pred-step',
            gate: { 'must be player turn': (_ctx) => true },
          },
        ],
      };
      predicateGame.tutorialProgress.set(1, { stepId: 'pred-step', status: 'running' });
      predicateGame.registerActions(makeMoveAction(), makePassAction());

      const disabled = predicateGame.getDisabledActions(1);

      expect(disabled).toEqual({});
    });

    it('surfaces the failing label in the disabled reason', () => {
      const predicateGame = makeGame(false);
      predicateGame.tutorialDefinition = {
        learnerSeat: 1,
        steps: [
          {
            id: 'pred-step',
            gate: { 'must be player turn': (_ctx) => false },
          },
        ],
      };
      predicateGame.tutorialProgress.set(1, { stepId: 'pred-step', status: 'running' });
      predicateGame.registerActions(makeMoveAction(), makePassAction());

      const disabled = predicateGame.getDisabledActions(1);

      expect(disabled['move']).toContain('must be player turn');
      expect(disabled['pass']).toContain('must be player turn');
    });

    it('does not apply per-value gating for labeled-condition gates', () => {
      const predicateGame = makeGame(false);
      predicateGame.tutorialDefinition = {
        learnerSeat: 1,
        steps: [
          {
            id: 'pred-step',
            gate: { 'always block': (_ctx) => false },
          },
        ],
      };
      predicateGame.tutorialProgress.set(1, { stepId: 'pred-step', status: 'running' });
      predicateGame.registerActions(makeMoveAction(), makePassAction());

      const pred1Executor = predicateGame.getActionExecutor();
      const pred1Player1 = predicateGame.getPlayer(1)!;
      const moveAction = predicateGame.getAction('move')!;
      const destSel = moveAction.selections[1];

      const choices = pred1Executor.getChoices(destSel, pred1Player1, {}, 'move');

      expect(choices.every(c => c.disabled === false)).toBe(true);
    });
  });

  describe('when tutorial is completed or exited', () => {
    it('completed status: gating is inert', () => {
      game = makeGame(false);
      game.tutorialDefinition = tutorialDef;
      game.tutorialProgress.set(1, { stepId: 'step1', status: 'completed' });
      game.registerActions(makeMoveAction(), makePassAction());

      const disabled = game.getDisabledActions(1);
      expect(disabled).toEqual({});
    });

    it('exited status: gating is inert', () => {
      game = makeGame(false);
      game.tutorialDefinition = tutorialDef;
      game.tutorialProgress.set(1, { stepId: 'step1', status: 'exited' });
      game.registerActions(makeMoveAction(), makePassAction());

      const disabled = game.getDisabledActions(1);
      expect(disabled).toEqual({});
    });
  });
});

describe('HR-01: Tutorial action-level gate enforced at execution', () => {
  const moveOnlyTutorial: TutorialDefinition = {
    learnerSeat: 1,
    steps: [
      { id: 'step-move', gate: { action: 'move' } },
    ],
  };

  function makeEnforcementGame(): TutorialTestGame {
    const g = new TutorialTestGame({ playerCount: 2 });
    g.registerActions(makeMoveAction(), makePassAction());
    offerMoveAndPass(g);
    g.tutorialDefinition = moveOnlyTutorial;
    g.tutorialProgress.set(1, { stepId: 'step-move', status: 'running' });
    return g;
  }

  it('performAction rejects an out-of-step action for the tutorialized seat', () => {
    const g = makeEnforcementGame();
    const p1 = g.getPlayer(1)!;

    const result = g.performAction('pass', p1, {});

    expect(result.success).toBe(false);
    expect(result.error).toBeDefined();
    expect(result.error!.length).toBeGreaterThan(0);
    expect(result.error).toMatch(/pass/i);
  });

  it('rejection error contains the gate reason from getActionLevelDisabledReasons', () => {
    const g = makeEnforcementGame();
    const p1 = g.getPlayer(1)!;

    const gateReasons = g.getDisabledActions(1);
    const expectedReason = gateReasons['pass'];
    expect(expectedReason).toBeTruthy();

    const result = g.performAction('pass', p1, {});

    expect(result.success).toBe(false);
    expect(result.error).toContain(expectedReason);
  });

  it('performAction allows the in-step action for the tutorialized seat', () => {
    const g = makeEnforcementGame();
    const p1 = g.getPlayer(1)!;

    const result = g.performAction('move', p1, { piece: 'c3', destination: 'd4' });

    expect(result.success).toBe(true);
  });

  it('performAction is unaffected for a non-tutorialized seat', () => {
    const g = makeEnforcementGame();
    const p2 = g.getPlayer(2)!;

    const result = g.performAction('pass', p2, {});

    expect(result.success).toBe(true);
  });

  it('performAction is unaffected when no tutorial is active (normal play)', () => {
    const g = new TutorialTestGame({ playerCount: 2 });
    g.registerActions(makeMoveAction(), makePassAction());
    const p1 = g.getPlayer(1)!;

    const result = g.performAction('pass', p1, {});

    expect(result.success).toBe(true);
  });

  it('performAction unblocks `pass` once the tutorial step advances to pass', () => {
    const twoStepTutorial: TutorialDefinition = {
      learnerSeat: 1,
      steps: [
        { id: 'step-move', gate: { action: 'move' } },
        { id: 'step-pass', gate: { action: 'pass' } },
      ],
    };
    const g = new TutorialTestGame({ playerCount: 2 });
    g.registerActions(makeMoveAction(), makePassAction());
    g.tutorialDefinition = twoStepTutorial;
    g.tutorialProgress.set(1, { stepId: 'step-pass', status: 'running' });
    const p1 = g.getPlayer(1)!;

    const passResult = g.performAction('pass', p1, {});
    expect(passResult.success).toBe(true);

    const moveResult = g.performAction('move', p1, { piece: 'c3', destination: 'd4' });
    expect(moveResult.success).toBe(false);
    expect(moveResult.error).toMatch(/move/i);
  });
});
