import { compileFunction } from 'node:vm';

import { describe, expect, it } from 'vitest';

import { rulesProject } from '../dev-host/rules-project.test-helper.js';
import { buildTutorialSurface, loadGameDefinition } from './game-runtime.js';
import { serveTutorial, type TutorialWorkerMessage } from '../tutorial-host/worker.js';
import { toCloneablePayload } from '../../ui/components/platformRequestClone.js';
import { TABLE_HOST_SOURCE, TABLE_PAGE_SOURCE, type TablePageMessage } from '../../ui/tableProtocol.js';
import { applyViewPatch, type ViewPatch } from '../../session/view-patch.js';
import type { BoundaryKeyState } from '../../engine/flow/boundary-key.js';

// The bundles build these entry points by path; this links these tests to it, loading nothing (#1415).
import.meta.glob('../tutorial-host/*.ts');

const GAME = [
  "import { Game, Player, Action, loop, eachPlayer, actionStep } from 'boardsmith';",
  'export class LessonGame extends Game<LessonGame, Player> {',
  '  log: string[] = [];',
  '  constructor(options: ConstructorParameters<typeof Game>[0]) {',
  '    super(options);',
  '    this.registerActions(',
  "      Action.create('move').prompt('Move').chooseFrom('target', { choices: ['a', 'b', 'c'] })",
  '        .execute((args, ctx) => { (ctx.game as LessonGame).log.push(`${ctx.player.seat}:${String(args.target)}`); }),',
  '    );',
  '    this.setFlow({ root: loop({ while: () => true, maxIterations: 20, do: eachPlayer({ do: actionStep({ actions: [\'move\'] }) }) }) });',
  '  }',
  '}',
  'const moves = (game: Game) => (game as LessonGame).log.length;',
].join('\n');

const TUTORIAL_RULES = [
  GAME,
  'const tutorial = {',
  '  learnerSeat: 1,',
  '  steps: [',
  "    { id: 'first-move', gate: { action: 'move' }, advanceWhen: { 'learner moved': (ctx: { game: Game }) => moves(ctx.game) >= 1 } },",
  "    { id: 'bot-reply', gate: { action: 'move' }, advanceWhen: { 'bot replied': (ctx: { game: Game }) => moves(ctx.game) >= 2 } },",
  "    { id: 'last-move', gate: { action: 'move' }, advanceWhen: { 'learner moved again': (ctx: { game: Game }) => moves(ctx.game) >= 3 } },",
  '  ],',
  '};',
  "export const gameDefinition = { gameClass: LessonGame, gameType: 'lesson', minPlayers: 2, maxPlayers: 2, bot: {}, tutorial };",
  '',
].join('\n');

const COURSE_RULES = [
  GAME,
  'const tutorial = {',
  '  lessons: [',
  "    { id: 'basics', title: 'Your first move', chapter: 'Moving', learnerSeat: 1, steps: [",
  "      { id: 'go', gate: { action: 'move' }, advanceWhen: { 'moved': (ctx: { game: Game }) => moves(ctx.game) >= 1 } },",
  '    ] },',
  "    { id: 'second-seat', title: 'Moving second', chapter: 'Moving', learnerSeat: 2, steps: [",
  "      { id: 'go', gate: { action: 'move' }, advanceWhen: { 'moved': (ctx: { game: Game }) => moves(ctx.game) >= 2 } },",
  '    ] },',
  '  ],',
  '};',
  "export const gameDefinition = { gameClass: LessonGame, gameType: 'lesson', minPlayers: 2, maxPlayers: 2, bot: {}, tutorial };",
  '',
].join('\n');

const NO_TUTORIAL_RULES = [
  GAME,
  "export const gameDefinition = { gameClass: LessonGame, gameType: 'lesson', minPlayers: 2, maxPlayers: 2, bot: {} };",
  '',
].join('\n');

async function surface(prefix: string, rules: string) {
  const project = rulesProject(prefix, rules);
  const definition = await loadGameDefinition(project.rulesPath, project.tempDir, 'standalone', undefined);
  return { project, definition, files: await buildTutorialSurface({ ...project, context: 'standalone', backend: 'table', config: {}, definition }) };
}

// Bundled once here, at collection, where no test timeout applies; bundling is the slow part (#363).
const lesson = await surface('bs-tutorial-surface-', TUTORIAL_RULES);
const built = lesson.files;
if (built === undefined) throw new Error('The tutorial surface was not built for a game with a tutorial.');
const workerCode = built['tutorial-worker.js'];
const noTutorialFiles = (await surface('bs-tutorial-surface-none-', NO_TUTORIAL_RULES)).files;
const course = await surface('bs-tutorial-surface-course-', COURSE_RULES);
const courseFiles = course.files;
const courseDefinition = course.definition;
if (courseFiles === undefined) throw new Error('The tutorial surface was not built for a game with a course of lessons.');

type Posted = { type: string; [key: string]: unknown };
type View = { flowState?: BoundaryKeyState; state: { phase: string; tutorial?: { stepId: string } } };

// Runs the worker bundle as a browser runs a worker script: `self` is the only way in and out.
function startWorker(code: string, search = '') {
  const posted: Posted[] = [];
  let view: View | undefined;
  const waiters: Array<() => void> = [];
  const scope: { postMessage(message: unknown): void; onmessage: ((event: { data: unknown }) => void) | null; location: { search: string } } = {
    location: { search },
    postMessage(message) {
      const copy = structuredClone(message) as Posted;
      posted.push(copy);
      // Held and patched as GameShell holds it, so a test reads the view the page would show.
      if (copy.type === 'game_state') view = (copy.view ?? applyViewPatch(view, copy.patch as ViewPatch)) as View;
      for (const wake of waiters.splice(0)) wake();
    },
    onmessage: null,
  };
  compileFunction(code, ['self'])(scope);
  const send = (message: TablePageMessage) => scope.onmessage!({ data: structuredClone(message) });
  async function until<T>(read: () => T | undefined): Promise<T> {
    for (;;) {
      const found = read();
      if (found !== undefined) return found;
      await new Promise<void>((wake) => waiters.push(wake));
    }
  }
  const message = (type: string, requestId?: string) =>
    until(() => posted.find((m) => m.type === type && (requestId === undefined || m.requestId === requestId)));
  const viewWhere = (test: (view: View) => boolean) => until(() => (view !== undefined && test(view) ? view : undefined));
  return { posted, send, message, viewWhere };
}

describe('a browser-hosted tutorial (#1954)', () => {
  it('plays the tutorial from the first move to the end of the game, the bot replying in the worker', async () => {
    const worker = startWorker(workerCode);
    worker.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });

    expect(await worker.message('init')).toMatchObject({ source: TABLE_HOST_SOURCE, seat: 1 });
    let view = await worker.viewWhere((v) => v.state.tutorial?.stepId === 'first-move');

    const move = async (requestId: string) => {
      worker.send({
        source: TABLE_PAGE_SOURCE,
        type: 'server_request',
        requestId,
        op: 'action',
        payload: toCloneablePayload('action', { actionName: 'move', args: { target: 'a' } }, view.flowState),
      });
      expect(await worker.message('server_response', requestId)).toMatchObject({ result: { success: true } });
    };

    await move('first');
    view = await worker.viewWhere((v) => v.state.tutorial?.stepId === 'last-move');
    await move('last');

    expect((await worker.viewWhere((v) => v.state.phase === 'finished')).state.phase).toBe('finished');
  });

  it('names the learner\'s seat before it shows the page any view, so no view is drawn for no seat', async () => {
    const worker = startWorker(workerCode);
    worker.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    await worker.viewWhere(() => true);

    expect(worker.posted[0]).toMatchObject({ type: 'init', seat: 1 });
  });

  it('refuses every op but play, so nothing outside the lesson runs in the page', async () => {
    const worker = startWorker(workerCode);
    worker.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    await worker.viewWhere(() => true);

    for (const op of ['debug:history', 'hint', 'demo-start']) {
      worker.send({ source: TABLE_PAGE_SOURCE, type: 'server_request', requestId: op, op, payload: {} });
      expect(await worker.message('server_response', op)).toMatchObject({ result: { success: false, errorCode: 'UNKNOWN_OP' } });
    }
  });

  it('lists a course\'s lessons by chapter when the page names no lesson, and starts no game', () => {
    const worker = startWorker(courseFiles['tutorial-worker.js']);

    expect(worker.posted).toEqual([{
      type: 'tutorial-lessons',
      lessons: [{ id: 'basics', title: 'Your first move', chapter: 'Moving' }, { id: 'second-seat', title: 'Moving second', chapter: 'Moving' }],
    }]);
  });

  it('plays the lesson the page names, at that lesson\'s own learner seat', async () => {
    const worker = startWorker(courseFiles['tutorial-worker.js'], '?lesson=second-seat');
    worker.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });

    expect(await worker.message('init')).toMatchObject({ seat: 2 });
    expect((await worker.viewWhere((v) => v.state.tutorial?.stepId === 'go')).state.tutorial?.stepId).toBe('go');
  });

  it('says which lessons there are when the page names one the course lacks', async () => {
    const worker = startWorker(courseFiles['tutorial-worker.js'], '?lesson=nope');

    expect(await worker.message('tutorial-failed')).toMatchObject({ message: expect.stringContaining('basics, second-seat') });
  });

  it('says what is wrong with a broken course rather than listing its lessons', () => {
    const lesson = { title: 'Twice', learnerSeat: 1, steps: [{ id: 'go', gate: { action: 'move' } }] };
    const posted: TutorialWorkerMessage[] = [];
    const definition = { ...courseDefinition, tutorial: { lessons: [{ ...lesson, id: 'same' }, { ...lesson, id: 'same' }] } };

    serveTutorial(definition, {}, { postMessage: (message) => posted.push(message), onmessage: null });

    expect(posted).toEqual([{ type: 'tutorial-failed', message: expect.stringMatching(/lesson id 'same' is used by more than one lesson/) }]);
  });

  it('is not built for a game with no tutorial, so no page can play one outside tutorial mode', () => {
    expect(noTutorialFiles).toBeUndefined();
  });

  it('is not built for a world game, whose rules a table host cannot run', async () => {
    const files = await buildTutorialSurface({ ...lesson.project, context: 'standalone', backend: 'world', config: {}, definition: lesson.definition });

    expect(files).toBeUndefined();
  });

  it('refuses at build time a tutorial whose learner has no seat at the table it seats', async () => {
    const definition = { ...lesson.definition, tutorial: { ...lesson.definition.tutorial!, learnerSeat: 3 } };

    await expect(buildTutorialSurface({ ...lesson.project, context: 'standalone', backend: 'table', config: {}, definition })).rejects.toThrow(
      /seat 3.*2 players/,
    );
  });
});
