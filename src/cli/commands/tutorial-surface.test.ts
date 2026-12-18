import { compileFunction } from 'node:vm';

import { describe, expect, it } from 'vitest';

import { rulesProject } from '../dev-host/rules-project.test-helper.js';
import { buildTutorialSurface, loadGameDefinition } from './game-runtime.js';
import { serveTutorial, type TutorialWorkerCommand, type TutorialWorkerMessage } from '../tutorial-host/worker.js';
import { executeOp } from '../../session/index.js';
import { toCloneablePayload } from '../../ui/components/platformRequestClone.js';
import { TABLE_HOST_SOURCE, TABLE_PAGE_SOURCE, type TablePageMessage } from '../../ui/tableProtocol.js';
import { applyViewPatch, type ViewPatch } from '../../session/view-patch.js';
import { themeCSS } from '../../ui/theme.js';
import type { BoundaryKeyState } from '../../engine/flow/boundary-key.js';
import type { GameStateSnapshot } from '../../engine/utils/snapshot.js';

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

const BATTLE_RULES = [
  "import { Game, Player, Action, loop, sequence, simultaneousActionStep, externalResult, externalWork } from 'boardsmith';",
  'type Input = { strengths: number[] };',
  'type Result = { winner: number };',
  'const winner = (input: Input) => ({ winner: input.strengths[0] >= input.strengths[1] ? 1 : 2 });',
  'const battle = externalWork<Input, Result, never>({',
  "  name: 'battle', version: 1,",
  '  validate: (report) => ({ result: report as Result }),',
  '  advance: (input) => ({ result: winner(input) }),',
  '  report: winner,',
  '});',
  'export class BattleGame extends Game<BattleGame, Player> {',
  '  round = 1;',
  '  deployed: Record<string, number> = {};',
  '  battles: number[] = [];',
  '  constructor(options: ConstructorParameters<typeof Game>[0]) {',
  '    super(options);',
  "    this.registerAction(Action.create<BattleGame>('deploy').chooseFrom('strength', { choices: [1, 2, 3] })",
  '      .execute((args, ctx) => { ctx.game.deployed = { ...ctx.game.deployed, [ctx.player.seat]: args.strength as number }; }));',
  '    this.setFlow({ root: loop<BattleGame>({ maxIterations: 3, while: (ctx) => ctx.game.round <= 2, do: sequence<BattleGame>(',
  "      simultaneousActionStep<BattleGame>({ name: 'deployment', actions: ['deploy'], playerDone: (ctx, player) => ctx.game.deployed[player.seat] !== undefined }),",
  '      externalResult<BattleGame, Input, Result, never>({',
  '        work: battle,',
  '        input: (ctx) => ({ strengths: [ctx.game.deployed[1], ctx.game.deployed[2]] }),',
  '        apply: (ctx, result) => { ctx.game.battles.push(result.winner); ctx.game.deployed = {}; ctx.game.round += 1; },',
  '      }),',
  '    ) }) });',
  '  }',
  '}',
  'const fought = (game: Game) => (game as BattleGame).battles.length;',
  'const tutorial = {',
  '  lessons: [',
  "    { id: 'battle', title: 'Your first battle', learnerSeat: 1, steps: [",
  "      { id: 'deploy', gate: { action: 'deploy' }, advanceWhen: { 'the battle was fought': (ctx: { game: Game }) => fought(ctx.game) >= 1 } },",
  "      { id: 'deploy-again', gate: { action: 'deploy' }, advanceWhen: { 'the second battle was fought': (ctx: { game: Game }) => fought(ctx.game) >= 2 } },",
  '    ] },',
  '  ],',
  '};',
  "export const gameDefinition = { gameClass: BattleGame, gameType: 'battle', minPlayers: 2, maxPlayers: 2, bot: {}, externalWork: [battle], tutorial };",
  '',
].join('\n');

const NO_TUTORIAL_RULES = [
  GAME,
  "export const gameDefinition = { gameClass: LessonGame, gameType: 'lesson', minPlayers: 2, maxPlayers: 2, bot: {} };",
  '',
].join('\n');

const GAME_THEME = 'html[data-theme=dark]{--bsg-accent:#e0b04a}';

async function surface(prefix: string, rules: string, gameTheme?: string) {
  const project = rulesProject(prefix, rules);
  const definition = await loadGameDefinition(project.rulesPath, project.tempDir, 'standalone', undefined);
  return { project, definition, files: await buildTutorialSurface({ ...project, context: 'standalone', backend: 'table', config: {}, definition, gameTheme }) };
}

// Bundled once here, at collection, where no test timeout applies; bundling is the slow part (#363).
const lesson = await surface('bs-tutorial-surface-', TUTORIAL_RULES);
const built = lesson.files;
if (built === undefined) throw new Error('The tutorial surface was not built for a game with a tutorial.');
const workerCode = built['tutorial-worker.js'];
const noTutorialFiles = (await surface('bs-tutorial-surface-none-', NO_TUTORIAL_RULES)).files;
const course = await surface('bs-tutorial-surface-course-', COURSE_RULES, GAME_THEME);
const courseFiles = course.files;
const courseDefinition = course.definition;
if (courseFiles === undefined) throw new Error('The tutorial surface was not built for a game with a course of lessons.');
const battleFiles = (await surface('bs-tutorial-surface-battle-', BATTLE_RULES)).files;
if (battleFiles === undefined) throw new Error('The tutorial surface was not built for a game whose rounds wait on external work.');

type Posted = { type: string; [key: string]: unknown };
type View = { flowState?: BoundaryKeyState; state: { phase: string; tutorial?: { stepId: string } } };

// Runs the worker bundle as a browser runs a worker script: `self` is the only way in and out.
function startWorker(code: string, start?: { lesson?: string; snapshot?: unknown }) {
  const posted: Posted[] = [];
  let view: View | undefined;
  const waiters: Array<() => void> = [];
  const scope: { postMessage(message: unknown): void; onmessage: ((event: { data: unknown }) => void) | null } = {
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
  const send = (message: TablePageMessage | TutorialWorkerCommand) => scope.onmessage!({ data: structuredClone(message) });
  if (start !== undefined) send({ type: 'tutorial-start', ...start });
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
  return { posted, send, message, viewWhere, until };
}

describe('a browser-hosted tutorial (#1954)', () => {
  it('plays the tutorial from the first move to the end of the game, the bot replying in the worker', async () => {
    const worker = startWorker(workerCode, {});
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
    const worker = startWorker(workerCode, {});
    worker.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    await worker.viewWhere(() => true);

    expect(worker.posted.find((m) => m.source === TABLE_HOST_SOURCE)).toMatchObject({ type: 'init', seat: 1 });
  });

  it('refuses every op but play, so nothing outside the lesson runs in the page', async () => {
    const worker = startWorker(workerCode, {});
    worker.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    await worker.viewWhere(() => true);

    for (const op of ['debug:history', 'hint', 'demo-start']) {
      worker.send({ source: TABLE_PAGE_SOURCE, type: 'server_request', requestId: op, op, payload: {} });
      expect(await worker.message('server_response', op)).toMatchObject({ result: { success: false, errorCode: 'UNKNOWN_OP' } });
    }
  });

  it('lists a course\'s lessons by chapter, and starts no game until the page names one', () => {
    const worker = startWorker(courseFiles['tutorial-worker.js']);

    expect(worker.posted).toEqual([{
      type: 'tutorial-course',
      lessons: [{ id: 'basics', title: 'Your first move', chapter: 'Moving' }, { id: 'second-seat', title: 'Moving second', chapter: 'Moving' }],
    }]);
  });

  it('says a single tutorial has no lessons to list', () => {
    expect(startWorker(workerCode).posted).toEqual([{ type: 'tutorial-course', lessons: null }]);
  });

  it('tells the page how the lesson ended once the tutorial is done', async () => {
    const worker = startWorker(courseFiles['tutorial-worker.js'], { lesson: 'basics' });
    worker.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    const view = await worker.viewWhere((v) => v.state.tutorial?.stepId === 'go');

    worker.send({
      source: TABLE_PAGE_SOURCE,
      type: 'server_request',
      requestId: 'go',
      op: 'action',
      payload: toCloneablePayload('action', { actionName: 'move', args: { target: 'a' } }, view.flowState),
    });

    expect(await worker.message('tutorial-outcome')).toEqual({ type: 'tutorial-outcome', outcome: 'completed' });
  });

  it('computes a round\'s external work itself, so a lesson plays on through the battle to the next deployment', async () => {
    const worker = startWorker(battleFiles['tutorial-worker.js'], { lesson: 'battle' });
    worker.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    const deploy = async (stepId: string) => {
      const view = await worker.viewWhere((v) => v.state.tutorial?.stepId === stepId);
      worker.send({
        source: TABLE_PAGE_SOURCE,
        type: 'server_request',
        requestId: stepId,
        op: 'action',
        payload: toCloneablePayload('action', { actionName: 'deploy', args: { strength: 3 } }, view.flowState),
      });
      expect(await worker.message('server_response', stepId)).toMatchObject({ result: { success: true } });
    };

    await deploy('deploy');
    await deploy('deploy-again');

    expect(await worker.message('tutorial-outcome')).toMatchObject({ outcome: 'completed' });
  });

  it('plays the lesson the page names, at that lesson\'s own learner seat', async () => {
    const worker = startWorker(courseFiles['tutorial-worker.js'], { lesson: 'second-seat' });
    worker.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });

    expect(await worker.message('init')).toMatchObject({ seat: 2 });
    expect((await worker.viewWhere((v) => v.state.tutorial?.stepId === 'go')).state.tutorial?.stepId).toBe('go');
  });

  it('says which lessons there are when the page names one the course lacks', async () => {
    const worker = startWorker(courseFiles['tutorial-worker.js'], { lesson: 'nope' });

    expect(await worker.message('tutorial-failed')).toMatchObject({ message: expect.stringContaining('basics, second-seat') });
  });

  it('refuses the ops a host keeps to itself, such as computing external work', async () => {
    const worker = startWorker(battleFiles['tutorial-worker.js'], { lesson: 'battle' });
    worker.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    await worker.viewWhere(() => true);

    for (const op of ['external_advance', 'externalAdvance', 'exitTutorial']) {
      worker.send({ source: TABLE_PAGE_SOURCE, type: 'server_request', requestId: op, op, payload: {} });
      expect(await worker.message('server_response', op)).toMatchObject({ result: { success: false, errorCode: 'UNKNOWN_OP' } });
    }
  });

  it('says what is wrong with a broken course rather than listing its lessons', () => {
    const lesson = { title: 'Twice', learnerSeat: 1, steps: [{ id: 'go', gate: { action: 'move' } }] };
    const posted: TutorialWorkerMessage[] = [];
    const definition = { ...courseDefinition, tutorial: { lessons: [{ ...lesson, id: 'same' }, { ...lesson, id: 'same' }] } };

    serveTutorial(definition, {}, { postMessage: (message) => posted.push(message), onmessage: null });

    expect(posted).toEqual([{ type: 'tutorial-failed', message: expect.stringMatching(/lesson id 'same' is used by more than one lesson/) }]);
  });

  it('paints the game shell\'s own opaque page and ink, from theme tokens the page itself defines, so no host page shows through', () => {
    const html = built['tutorial.html'];
    const pageRule = /html,body\{[^}]*\}/.exec(html)?.[0] ?? '';
    expect(pageRule).toContain('background:var(--bsg-bg)');
    expect(pageRule).toContain('color:var(--bsg-ink)');
    const undefinedTokens = [...html.matchAll(/var\((--bsg-[a-z0-9-]+)/g)].map(([, name]) => name).filter((name) => !html.includes(`${name}:`));
    expect(undefinedTokens).toEqual([]);
  });

  it('paints with the game\'s own theme.css over Slate, before the page\'s own rules, so the lesson list wears the game\'s colours (#2001)', () => {
    const html = courseFiles['tutorial.html'];
    const slate = html.indexOf(themeCSS);
    const game = html.indexOf(GAME_THEME);

    expect(slate).toBeGreaterThan(-1);
    expect(game).toBeGreaterThan(slate);
    expect(html.indexOf('html,body{')).toBeGreaterThan(game);
    expect(built['tutorial.html']).not.toContain(GAME_THEME);
  });

  it('sets its own colour-scheme before the game\'s theme.css, so a game that fixes its scheme keeps it (#2002)', () => {
    const html = courseFiles['tutorial.html'];
    const game = html.indexOf(GAME_THEME);
    const schemeRules = [...html.matchAll(/(?<!-)color-scheme:/g)].map(({ index }) => index);

    expect(schemeRules.length).toBeGreaterThan(0);
    expect(schemeRules.filter((index) => index > game)).toEqual([]);
  });

  it('marks its Slate tokens as the ones applyTheme injects, so a host\'s theme adds no second copy (#2001)', () => {
    expect(built['tutorial.html']).toContain(`<style id="bsg-tokens">\n${themeCSS}\n</style>`);
  });

  it('is not built for a game with no tutorial, so no page can play one outside tutorial mode', () => {
    expect(noTutorialFiles).toBeUndefined();
  });

  it('is not built for a world game, whose rules a table host cannot run', async () => {
    const files = await buildTutorialSurface({ ...lesson.project, context: 'standalone', backend: 'world', config: {}, definition: lesson.definition, gameTheme: undefined });

    expect(files).toBeUndefined();
  });

  it('refuses at build time a tutorial whose learner has no seat at the table it seats', async () => {
    const definition = { ...lesson.definition, tutorial: { ...lesson.definition.tutorial!, learnerSeat: 3 } };

    await expect(buildTutorialSurface({ ...lesson.project, context: 'standalone', backend: 'table', config: {}, definition, gameTheme: undefined })).rejects.toThrow(
      /seat 3.*2 players/,
    );
  });
});

describe('resuming a browser-hosted lesson part way through (#2025)', () => {
  const move = async (worker: ReturnType<typeof startWorker>, stepId: string) => {
    const view = await worker.viewWhere((v) => v.state.tutorial?.stepId === stepId);
    worker.send({
      source: TABLE_PAGE_SOURCE,
      type: 'server_request',
      requestId: stepId,
      op: 'action',
      payload: toCloneablePayload('action', { actionName: 'move', args: { target: 'a' } }, view.flowState),
    });
    expect(await worker.message('server_response', stepId)).toMatchObject({ result: { success: true } });
  };
  const snapshots = (worker: ReturnType<typeof startWorker>) => worker.posted.filter((m) => m.type === 'tutorial-snapshot');

  it('sends a snapshot after each move, and a fresh worker given the last one plays on from the step it reached', async () => {
    const first = startWorker(workerCode, {});
    first.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    expect(await first.message('tutorial-snapshot')).toMatchObject({ actionCount: 0 });
    await move(first, 'first-move');
    const latest = await first.until(() => snapshots(first).find((m) => m.actionCount === 2));

    // Stored as a host would store it, in localStorage.
    const stored = JSON.parse(JSON.stringify(latest.snapshot)) as GameStateSnapshot;
    const resumed = startWorker(workerCode, { snapshot: stored });
    resumed.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });

    expect(await resumed.message('init')).toMatchObject({ seat: 1 });
    await move(resumed, 'last-move');
    expect(await resumed.message('tutorial-outcome')).toEqual({ type: 'tutorial-outcome', outcome: 'completed' });
  });

  it('sends no snapshot of a lesson that has ended, since there is nothing left in it to resume', async () => {
    const worker = startWorker(courseFiles['tutorial-worker.js'], { lesson: 'basics' });
    worker.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    await worker.message('tutorial-snapshot');
    await move(worker, 'go');
    await worker.message('tutorial-outcome');

    expect(snapshots(worker).map((m) => m.actionCount)).toEqual([0]);
  });

  it('resumes a course lesson at that lesson\'s own learner seat', async () => {
    const first = startWorker(courseFiles['tutorial-worker.js'], { lesson: 'second-seat' });
    first.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    const saved = await first.message('tutorial-snapshot');

    const resumed = startWorker(courseFiles['tutorial-worker.js'], { lesson: 'second-seat', snapshot: saved.snapshot });
    resumed.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });

    expect(await resumed.message('init')).toMatchObject({ seat: 2 });
    expect((await resumed.viewWhere((v) => v.state.tutorial?.stepId === 'go')).state.tutorial?.stepId).toBe('go');
  });

  it('refuses a snapshot that is not of the lesson it is asked to resume, saying whose it is', async () => {
    const basics = startWorker(courseFiles['tutorial-worker.js'], { lesson: 'basics' });
    const basicsSnapshot = (await basics.message('tutorial-snapshot')).snapshot as GameStateSnapshot;
    const plain = await executeOp(courseDefinition, { playerCount: 2, seed: 'plain' }, null, null, { type: 'start' });
    if (!plain.success) throw new Error(plain.error);
    const ended = await executeOp(courseDefinition, { playerCount: 2, seed: 'ended' }, null, null, { type: 'start', tutorial: { lesson: 'basics' } });
    if (!ended.success) throw new Error(ended.error);
    const exited = await executeOp(courseDefinition, { playerCount: 2 }, ended.snapshot, null, { type: 'exitTutorial', player: 1 });
    if (!exited.success) throw new Error(exited.error);

    const cases: Array<[{ lesson?: string; snapshot: unknown }, RegExp, string]> = [
      [{ lesson: 'second-seat', snapshot: basicsSnapshot }, /lesson 'basics', not 'second-seat'/, courseFiles['tutorial-worker.js']],
      [{ snapshot: basicsSnapshot }, /lesson 'basics'/, workerCode],
      [{ lesson: 'basics', snapshot: plain.snapshot }, /not a tutorial/, courseFiles['tutorial-worker.js']],
      [{ lesson: 'basics', snapshot: exited.snapshot }, /already ended/, courseFiles['tutorial-worker.js']],
      [{ lesson: 'basics', snapshot: { not: 'a snapshot' } }, /missing/, courseFiles['tutorial-worker.js']],
      [{ snapshot: { ...basicsSnapshot, gameType: 'other' } }, /"other"/, workerCode],
    ];
    for (const [start, reason, code] of cases) {
      expect(await startWorker(code, start).message('tutorial-failed'), JSON.stringify(start).slice(0, 60)).toMatchObject({ message: expect.stringMatching(reason) });
    }
  });
});
