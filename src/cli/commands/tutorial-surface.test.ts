import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { compileFunction } from 'node:vm';

import { describe, expect, it } from 'vitest';

import { rulesProject } from '../dev-host/rules-project.test-helper.js';
import { buildTutorialSurface, loadGameDefinition } from './game-runtime.js';
import { serveTutorial, type TutorialWorkerCommand, type TutorialWorkerMessage } from '../tutorial-host/worker.js';
import { toCloneablePayload } from '../../ui/components/platformRequestClone.js';
import { TABLE_HOST_SOURCE, TABLE_PAGE_SOURCE, type TablePageMessage } from '../../ui/tableProtocol.js';
import { applyViewPatch, type ViewPatch } from '../../session/view-patch.js';
import { themeCSS } from '../../ui/theme.js';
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

// A relative url and a closing tag in a comment are what a stylesheet pasted into the page as written would break on.
const GAME_THEME = '/* never </style> here */ html[data-theme="dark"] { --bsg-accent: #e0b04a; --game-card-back: url(./back.png); }';
// The smallest PNG there is: a 1x1 transparent pixel.
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

async function surface(prefix: string, rules: string, gameTheme?: string) {
  const { rulesPath, tempDir } = rulesProject(prefix, rules);
  const project = { rulesPath, tempDir, cwd: dirname(dirname(rulesPath)) };
  if (gameTheme !== undefined) {
    mkdirSync(join(project.cwd, 'src', 'ui'), { recursive: true });
    writeFileSync(join(project.cwd, 'src', 'ui', 'theme.css'), gameTheme);
    writeFileSync(join(project.cwd, 'src', 'ui', 'back.png'), PIXEL);
  }
  const definition = await loadGameDefinition(project.rulesPath, project.tempDir, 'standalone', undefined);
  return { project, definition, files: await buildTutorialSurface({ ...project, context: 'standalone', backend: 'table', config: {}, definition }) };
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
function startWorker(code: string, start?: { lesson?: string }) {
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
  return { posted, send, message, viewWhere };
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
    const game = html.indexOf('#e0b04a');

    expect(slate).toBeGreaterThan(-1);
    expect(game).toBeGreaterThan(slate);
    expect(html.indexOf('html,body{')).toBeGreaterThan(game);
    expect(built['tutorial.html']).not.toContain('#e0b04a');
  });

  it('carries the files theme.css names inside the page, and nothing in it can close the page\'s style early (#2001 review F3)', () => {
    const html = courseFiles['tutorial.html'];

    expect(html).toContain(`url(data:image/png;base64,${PIXEL.toString('base64')})`);
    expect(html.match(/<\/style/gi)).toHaveLength(html.match(/<style/gi)!.length);
  });

  it('marks its Slate tokens as the ones applyTheme injects, so a host\'s theme adds no second copy (#2001)', () => {
    expect(built['tutorial.html']).toContain(`<style id="bsg-tokens">\n${themeCSS}\n</style>`);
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
