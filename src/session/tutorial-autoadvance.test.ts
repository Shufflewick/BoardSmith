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

function makeSession(tutorial: TutorialDefinition) {
  return createHeadlessSession(
    { gameClass: AutoAdvanceGame, gameType: 'auto-advance-test', minPlayers: 2, maxPlayers: 2, tutorial, bot: {} },
    { playerCount: 2, seed: 'test-seed', playerNames: ['Learner', 'Opponent'], tutorial: true },
  );
}

async function startedSession(tutorial: TutorialDefinition) {
  const session = makeSession(tutorial);
  await session.start();
  return session;
}

type Session = Awaited<ReturnType<typeof startedSession>>;

async function learnerMoves(session: Session) {
  const result = await session.send(1, { type: 'action', actionName: 'move', player: 1, args: { target: 'a' } });
  if (!result.success) throw new Error(result.error);
}

const learnerStep = (session: Session) => session.readGame().tutorialProgress.get(1)?.stepId;

describe('server-side auto-advance — post-action', () => {
  it('advances the learner to the next step after a qualifying action', async () => {
    const session = await startedSession(ADVANCE_AFTER_ONE_ACTION);
    expect(learnerStep(session)).toBe('intro');

    await learnerMoves(session);

    expect(learnerStep(session)).toBe('done');
  });
});

describe('server-side auto-advance — opponent-triggered advance', () => {
  it("advances the learner's tutorial when the bot opponent acts", async () => {
    const session = await startedSession(ADVANCE_AFTER_OPPONENT);

    await learnerMoves(session);

    expect(session.readGame().actionCount).toBe(2);
    expect(learnerStep(session)).toBe('done');
  });
});

describe('MR-03 — fail-loud lifecycle', () => {
  it('a tutorial with zero steps is refused at creation with an actionable error naming TutorialDefinition.steps', async () => {
    await expect(makeSession(ZERO_STEPS).start()).rejects.toThrow(/TutorialDefinition\.steps/);
  });
});
