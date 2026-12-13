import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Action,
  loop,
  eachPlayer,
  actionStep,
  type GameOptions,
  type TutorialCourse,
} from '../engine/index.js';
import { createHeadlessSession } from '../testing/headless-session.js';
import { executeOp, type GameDefinitionLike, type OpResultFor } from './stateless-ops.js';
import { boundaryKeyOf } from './testing/boundary-stamp.js';

const learnerOnly = { 'only the learner deploys': (ctx: { player: Player }) => ctx.player.seat === 1 };

class DeployGame extends Game<DeployGame, Player> {
  log: string[] = [];
  reinforced = false;

  constructor(options: GameOptions) {
    super(options);
    const record = (entry: string) => (_args: unknown, ctx: { game: Game; player: Player }) => {
      (ctx.game as DeployGame).log.push(`${ctx.player.seat}:${entry}`);
    };
    this.registerActions(
      Action.create('place')
        .condition(learnerOnly)
        .chooseFrom('piece', { choices: ['scout', 'tank'] })
        .execute((args, ctx) => {
          (ctx.game as DeployGame).log.push(`${ctx.player.seat}:place:${String(args.piece)}`);
        }),
      Action.create('reposition').condition(learnerOnly).execute(record('reposition')),
      Action.create('checkIn').condition(learnerOnly).execute(record('checkIn')),
      Action.create('attack').condition(learnerOnly).execute(record('attack')),
      Action.create('surrender').condition(learnerOnly).execute((_args, ctx) => ctx.game.finish([ctx.game.getPlayer(2)!])),
      Action.create('wait')
        .condition({ 'only the opponent waits': (ctx) => ctx.player.seat === 2 })
        .chooseFrom('how', { choices: ['calmly', 'nervously'] })
        .execute((args, ctx) => {
          (ctx.game as DeployGame).log.push(`${ctx.player.seat}:wait:${String(args.how)}`);
        }),
    );
    this.setFlow({
      root: loop({
        while: () => true,
        maxIterations: 50,
        do: eachPlayer({ do: actionStep({ actions: ['place', 'reposition', 'checkIn', 'attack', 'surrender', 'wait'] }) }),
      }),
    });
  }
}

const logOf = (game: Game) => (game as DeployGame).log;

const COURSE: TutorialCourse = {
  lessons: [
    {
      id: 'first-piece',
      title: 'Placing a piece',
      chapter: 'Deployment',
      learnerSeat: 1,
      steps: [
        {
          id: 'go',
          gate: { action: 'place', selections: { piece: { value: 'scout' } } },
          content: [{ text: 'Place your scout.' }],
          advanceWhen: { 'placed a piece': (ctx) => logOf(ctx.game).includes('1:place:scout') },
        },
      ],
    },
    {
      id: 'full-deployment',
      title: 'A full deployment',
      chapter: 'Deployment',
      learnerSeat: 1,
      steps: [
        {
          id: 'go',
          gate: { actions: { place: { selections: { piece: { value: 'tank' } } }, reposition: {}, checkIn: {} } },
          content: [{ text: 'Deploy, then check in.' }],
          advanceWhen: { 'checked in': (ctx) => logOf(ctx.game).includes('1:checkIn') },
        },
      ],
    },
    {
      id: 'hold-the-line',
      title: 'Holding the line',
      chapter: 'Battle',
      learnerSeat: 1,
      setup: (game) => {
        (game as DeployGame).reinforced = true;
      },
      steps: [
        {
          id: 'go',
          gate: { actions: { attack: {}, surrender: {} } },
          scriptedMove: () => ({ action: 'wait', args: { how: 'nervously' } }),
          advanceWhen: { 'the opponent replied': (ctx) => logOf(ctx.game).some((e) => e.startsWith('2:')) },
        },
        {
          id: 'again',
          gate: { actions: { attack: {}, surrender: {} } },
          advanceWhen: { 'attacked three times': (ctx) => logOf(ctx.game).filter((e) => e === '1:attack').length >= 3 },
        },
      ],
    },
  ],
};

const definition = {
  gameClass: DeployGame,
  gameType: 'tutorial-lessons-test',
  minPlayers: 2,
  maxPlayers: 2,
  tutorial: COURSE,
  bot: {},
} satisfies GameDefinitionLike;

const gameOptions = { playerCount: 2 };

async function startLesson(lesson: string) {
  const session = createHeadlessSession(definition, { playerCount: 2, seed: 'lessons', tutorial: { lesson } });
  await session.start();
  return session;
}

type Session = Awaited<ReturnType<typeof startLesson>>;

async function act(session: Session, actionName: string, args: Record<string, unknown> = {}) {
  return session.send(1, { type: 'action', actionName, player: 1, args });
}

describe('a game whose tutorial is a course of lessons', () => {
  it('starts the last lesson first, with its own setup and steps, and finishes it as a success', async () => {
    const session = await startLesson('hold-the-line');

    expect(session.readGame().reinforced).toBe(true);
    expect(session.host.status?.tutorial).toEqual({ lesson: 'hold-the-line', outcome: 'running' });

    for (let i = 0; i < 3; i++) expect((await act(session, 'attack')).success).toBe(true);

    expect(session.host.isComplete).toBe(true);
    expect(session.host.status?.tutorial).toEqual({ lesson: 'hold-the-line', outcome: 'completed' });
  });

  it('plays the lesson scripted move, then hands the opponent back to the regular bot', async () => {
    const session = await startLesson('hold-the-line');

    await act(session, 'attack');
    expect(logOf(session.readGame())).toEqual(['1:attack', '2:wait:nervously']);
    expect(session.playerState(1).tutorial?.stepId).toBe('again');

    await act(session, 'attack');
    expect(logOf(session.readGame())[3]).toMatch(/^2:wait:/);
  });

  it('reports a game that ends before the steps do as a defeat, never a success', async () => {
    const session = await startLesson('hold-the-line');

    await act(session, 'surrender');

    expect(session.host.isComplete).toBe(true);
    expect(session.host.status?.tutorial).toEqual({ lesson: 'hold-the-line', outcome: 'defeated' });
  });

  it('retries a defeated lesson from a fresh game, and an exit is not a success either', async () => {
    const defeated = await startLesson('hold-the-line');
    await act(defeated, 'attack');
    await act(defeated, 'surrender');

    const retry = await startLesson('hold-the-line');
    expect(logOf(retry.readGame())).toEqual([]);
    expect(retry.playerState(1).tutorial?.stepId).toBe('go');
    expect(retry.host.status?.tutorial).toEqual({ lesson: 'hold-the-line', outcome: 'running' });

    expect((await retry.send(1, { type: 'exitTutorial', player: 1 })).success).toBe(true);
    expect(retry.host.isComplete).toBe(true);
    expect(retry.host.status?.tutorial).toEqual({ lesson: 'hold-the-line', outcome: 'exited' });
  });

  it('keeps the chosen lesson through an action and a snapshot restore when two lessons share a step id', async () => {
    const started = await executeOp(definition, gameOptions, null, null, { type: 'start', tutorial: { lesson: 'full-deployment' } });
    if (!started.success) throw new Error(started.error);
    const moved = await executeOp(definition, gameOptions, started.snapshot, null, {
      type: 'action', actionName: 'reposition', player: 1, args: {}, boundaryKey: boundaryKeyOf(started.snapshot),
    });
    if (!moved.success) throw new Error(moved.error);

    const learner = learnerView(moved);
    expect(learner.tutorial).toEqual({ stepId: 'go', content: [{ text: 'Deploy, then check in.' }] });
    expect(moved.status.tutorial).toEqual({ lesson: 'full-deployment', outcome: 'running' });
  });
  it('fails loud when a game is restored onto a course that lacks its lesson, rather than dropping the gates', async () => {
    const started = await executeOp(definition, gameOptions, null, null, { type: 'start', tutorial: { lesson: 'full-deployment' } });
    if (!started.success) throw new Error(started.error);
    const renamed = { ...definition, tutorial: { lessons: COURSE.lessons.filter((l) => l.id !== 'full-deployment') } };

    const moved = await executeOp(renamed, gameOptions, started.snapshot, null, {
      type: 'action', actionName: 'attack', player: 1, args: {}, boundaryKey: boundaryKeyOf(started.snapshot),
    });

    expect(moved.success).toBe(false);
    if (moved.success) return;
    expect(moved.error).toContain("lesson 'full-deployment'");
  });
});

describe('a deployment step that allows a subset of actions', () => {
  it('lets the learner place, reposition and check in, and blocks the rest in both the panel and the rules', async () => {
    const session = await startLesson('full-deployment');

    const state = session.playerState(1);
    expect(Object.keys(state.disabledActions ?? {}).sort()).toEqual(['attack', 'surrender']);
    const resolved = await session.send(1, { type: 'resolveChoices', actionName: 'place', player: 1, selectionName: 'piece', args: {} });
    if (!resolved.success) throw new Error(resolved.error);
    const pieces = resolved.choices ?? [];
    expect(pieces.find((c) => c.value === 'tank')?.disabled).toBeUndefined();
    expect(pieces.find((c) => c.value === 'scout')?.disabled).toEqual(expect.any(String));

    expect((await act(session, 'attack')).success).toBe(false);
    expect((await act(session, 'place', { piece: 'scout' })).success).toBe(false);
    expect((await act(session, 'place', { piece: 'tank' })).success).toBe(true);
    expect((await act(session, 'reposition')).success).toBe(true);
    expect((await act(session, 'checkIn')).success).toBe(true);

    expect(session.host.status?.tutorial).toEqual({ lesson: 'full-deployment', outcome: 'completed' });
  });
});

describe('choosing a lesson', () => {
  it('refuses a start that names no lesson, listing the lessons it could name', async () => {
    const result = await executeOp(definition, gameOptions, null, null, { type: 'start', tutorial: true });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toContain('first-piece, full-deployment, hold-the-line');
  });

  it('refuses a lesson the course does not have', async () => {
    const result = await executeOp(definition, gameOptions, null, null, { type: 'start', tutorial: { lesson: 'nope' } });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toContain("'nope'");
  });

  it('refuses a course with two lessons of one id', async () => {
    const twice = { ...definition, tutorial: { lessons: [COURSE.lessons[0], { ...COURSE.lessons[1], id: 'first-piece' }] } };

    const result = await executeOp(twice, gameOptions, null, null, { type: 'start', tutorial: { lesson: 'first-piece' } });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toMatch(/lesson id 'first-piece' is used by more than one lesson/i);
  });

  it('refuses a course whose chapter is split by another chapter', async () => {
    const split = { ...definition, tutorial: { lessons: [COURSE.lessons[0], COURSE.lessons[2], COURSE.lessons[1]] } };

    const result = await executeOp(split, gameOptions, null, null, { type: 'start', tutorial: { lesson: 'first-piece' } });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toMatch(/chapter 'Deployment'/);
  });
});

describe('a gate that allows a set of actions', () => {
  it('is refused when it also names a single action, since only one of the two could apply', async () => {
    const both = { ...definition, tutorial: { learnerSeat: 1, steps: [{ id: 'both', gate: { action: 'place', actions: { place: {}, checkIn: {} } } }] } };

    const result = await executeOp(both, gameOptions, null, null, { type: 'start', tutorial: true });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toMatch(/both action and actions/);
  });

  it('is refused when it names no action, since the learner could do nothing', async () => {
    const empty = { ...definition, tutorial: { learnerSeat: 1, steps: [{ id: 'stuck', gate: { actions: {} } }] } };

    const result = await executeOp(empty, gameOptions, null, null, { type: 'start', tutorial: true });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toMatch(/gate\.actions names no action/);
  });
});

function learnerView(result: Extract<OpResultFor<'action'>, { success: true }>) {
  return (result.playerViews[0] as { state: { tutorial?: unknown } }).state;
}
