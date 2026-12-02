import { describe, it, expect } from 'vitest';
import {
  Game,
  Space,
  Player,
  Action,
  loop,
  eachPlayer,
  actionStep,
  type GameOptions,
} from '../engine/index.js';
import { createHeadlessSession } from '../testing/headless-session.js';
import type { TutorialDefinition } from '../engine/tutorial/types.js';

class AutoAdvanceSpace extends Space<AutoAdvanceGame> {}

class AutoAdvanceGame extends Game<AutoAdvanceGame, Player> {
  actionCount = 0;

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([AutoAdvanceSpace]);

    const moveAction = Action.create('move')
      .prompt('Move')
      .chooseFrom('target', { choices: ['a', 'b', 'c'] })
      .execute((_args, ctx) => {
        (ctx.game as AutoAdvanceGame).actionCount++;
      });

    const passAction = Action.create('pass')
      .prompt('Pass')
      .execute((_args, ctx) => {
        (ctx.game as AutoAdvanceGame).actionCount++;
      });

    this.registerActions(moveAction, passAction);

    this.setFlow({
      root: loop({
        while: () => true,
        maxIterations: 20,
        do: eachPlayer({
          do: actionStep({ actions: ['move', 'pass'] }),
        }),
      }),
    });
  }
}

const ADVANCE_AFTER_ONE_ACTION: TutorialDefinition = {
  learnerSeat: 1,
  steps: [
    {
      id: 'intro',
      gate: { action: 'move' },
      advanceWhen: {
        'first action complete': (ctx) => (ctx.game as AutoAdvanceGame).actionCount >= 1,
      },
    },
    {
      id: 'done',
      gate: { action: 'pass' },
    },
  ],
};

const ADVANCE_AFTER_OPPONENT: TutorialDefinition = {
  learnerSeat: 1,
  steps: [
    {
      id: 'wait-for-opponent',
      gate: { action: 'move' },
      advanceWhen: {
        'opponent also acted': (ctx) => (ctx.game as AutoAdvanceGame).actionCount >= 2,
      },
    },
    {
      id: 'done',
      gate: { action: 'pass' },
    },
  ],
};

const ZERO_STEPS: TutorialDefinition = { learnerSeat: 1, steps: [] };

async function makeSession(tutorial: TutorialDefinition) {
  const session = createHeadlessSession(
    { gameClass: AutoAdvanceGame, gameType: 'auto-advance-test', minPlayers: 2, maxPlayers: 2, tutorial },
    { playerCount: 2, seed: 'test-seed', playerNames: ['Learner', 'Opponent'] },
  );
  await session.start();
  return session;
}

type Session = Awaited<ReturnType<typeof makeSession>>;

async function startTutorial(session: Session) {
  const started = await session.send(1, { type: 'startTutorial', player: 1 });
  if (!started.success) throw new Error(started.error);
}

async function act(session: Session, seat: number, actionName: 'move' | 'pass') {
  const args = actionName === 'move' ? { target: 'a' } : {};
  const result = await session.send(seat, { type: 'action', actionName, player: seat, args });
  if (!result.success) throw new Error(result.error);
}

const learnerStep = (session: Session) => session.readGame().tutorialProgress.get(1)?.stepId;

describe('server-side auto-advance — post-action', () => {
  it('advances the learner to the next step after a qualifying action', async () => {
    const session = await makeSession(ADVANCE_AFTER_ONE_ACTION);
    await startTutorial(session);
    expect(learnerStep(session)).toBe('intro');

    await act(session, 1, 'move');

    expect(learnerStep(session)).toBe('done');
  });
});

describe('server-side auto-advance — opponent-triggered advance', () => {
  it('advances the learner tutorial when the OPPONENT performs an action', async () => {
    const session = await makeSession(ADVANCE_AFTER_OPPONENT);
    await startTutorial(session);

    await act(session, 1, 'move');
    expect(learnerStep(session)).toBe('wait-for-opponent');

    await act(session, 2, 'pass');
    expect(learnerStep(session)).toBe('done');
  });
});

describe('MR-03 — fail-loud lifecycle', () => {
  it('startTutorial on a tutorial with zero steps is refused with an actionable error naming TutorialDefinition.steps', async () => {
    const session = await makeSession(ZERO_STEPS);

    const result = await session.send(1, { type: 'startTutorial', player: 1 });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toMatch(/TutorialDefinition\.steps/);
    expect(session.readGame().tutorialProgress.get(1)).toBeUndefined();
  });
});
