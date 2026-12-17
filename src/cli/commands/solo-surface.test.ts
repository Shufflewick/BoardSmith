import { compileFunction } from 'node:vm';

import { describe, expect, it } from 'vitest';

import { rulesProject } from '../dev-host/rules-project.test-helper.js';
import { buildSoloSurface, loadGameDefinition } from './game-runtime.js';
import { executeOp } from '../../session/index.js';
import { toCloneablePayload } from '../../ui/components/platformRequestClone.js';
import { TABLE_HOST_SOURCE, TABLE_PAGE_SOURCE, type TablePageMessage } from '../../ui/tableProtocol.js';
import { applyViewPatch, type ViewPatch } from '../../session/view-patch.js';
import { themeCSS } from '../../ui/theme.js';
import type { BoundaryKeyState } from '../../engine/flow/boundary-key.js';
import type { GameStateSnapshot } from '../../engine/utils/snapshot.js';

// The bundles build these entry points by path; this links these tests to them, loading nothing (#1415).
import.meta.glob(['../solo-host/*.ts', '../browser-host/*.ts']);

const SOLO_RULES = [
  "import { Game, Player, Action, loop, sequence, execute, actionStep } from 'boardsmith';",
  'export class SoloDiceGame extends Game<SoloDiceGame, Player> {',
  '  rolls: number[] = [];',
  '  marks = 0;',
  '  turnEnded = false;',
  '  target = 2;',
  '  drawOnEnd = false;',
  '  constructor(options: ConstructorParameters<typeof Game>[0]) {',
  '    super(options);',
  '    this.registerActions(',
  "      Action.create('mark').prompt('Mark').execute((_args, ctx) => { (ctx.game as SoloDiceGame).marks += 1; }),",
  "      Action.create('roll').prompt('Roll')",
  "        .chooseFrom('mode', { choices: ['win', 'lose', 'draw'] })",
  "        .chooseFrom('step', { choices: ['go', 'stop'] })",
  '        .execute((args, ctx) => {',
  '          const game = ctx.game as SoloDiceGame;',
  '          const rolled = Math.floor(game.random() * 1000);',
  '          game.rolls.push(rolled);',
  '          game.turnEnded = true;',
  "          if (args.step === 'stop' || game.rolls.length >= game.target) {",
  '            const total = game.rolls.reduce((sum, n) => sum + n, 0);',
  "            if (args.mode === 'draw') {",
  '              game.drawOnEnd = true;',
  '              game.finish([]);',
  "            } else if (args.mode === 'lose') {",
  '              game.finish([], { score: total, summary: `Lost with ${total}` });',
  '            } else {',
  '              game.finish([ctx.player], { score: total, summary: `Scored ${total} in ${game.rolls.length} rolls` });',
  '            }',
  '          }',
  '        }),',
  '    );',
  '    this.setFlow({',
  '      root: loop({',
  '        while: (ctx) => !ctx.game.isFinished(),',
  '        maxIterations: 20,',
  '        do: sequence(',
  '          execute((ctx) => { (ctx.game as SoloDiceGame).turnEnded = false; }),',
  "          actionStep({ actions: ['roll', 'mark'], turnScope: 'restart', repeatUntil: (ctx) => (ctx.game as SoloDiceGame).turnEnded }),",
  '        ),',
  '      }),',
  '    });',
  '  }',
  '  override isDraw(): boolean { return this.drawOnEnd; }',
  '}',
  "export const gameDefinition = { gameClass: SoloDiceGame, gameType: 'solo-dice', minPlayers: 1, maxPlayers: 1 };",
  '',
].join('\n');

const BOT_SOLO_RULES = [
  "import { Game, Player, Action, loop, eachPlayer, actionStep } from 'boardsmith';",
  'export class DuelGame extends Game<DuelGame, Player> {',
  '  log: string[] = [];',
  '  constructor(options: ConstructorParameters<typeof Game>[0]) {',
  '    super(options);',
  '    this.registerActions(',
  "      Action.create('move').prompt('Move').chooseFrom('target', { choices: ['a', 'b'] })",
  '        .execute((args, ctx) => {',
  '          const game = ctx.game as DuelGame;',
  '          game.log.push(`${ctx.player.seat}:${String(args.target)}`);',
  '          if (game.log.length >= 2) game.finish([ctx.player]);',
  '        }),',
  '    );',
  "    this.setFlow({ root: loop({ while: (ctx) => !ctx.game.isFinished(), maxIterations: 10, do: eachPlayer({ do: actionStep({ actions: ['move'] }) }) }) });",
  '  }',
  '}',
  'const tutorial = {',
  '  learnerSeat: 1,',
  "  steps: [{ id: 'go', gate: { action: 'move' }, advanceWhen: { moved: (ctx: { game: Game }) => (ctx.game as DuelGame).log.length >= 1 } }],",
  '};',
  "export const gameDefinition = { gameClass: DuelGame, gameType: 'duel', minPlayers: 2, maxPlayers: 2, bot: {}, tutorial };",
  '',
].join('\n');

const BOT_FIRST_RULES = [
  "import { Game, Player, Action, sequence, actionStep } from 'boardsmith';",
  'export class BotFirstGame extends Game<BotFirstGame, Player> {',
  '  log: string[] = [];',
  '  constructor(options: ConstructorParameters<typeof Game>[0]) {',
  '    super(options);',
  '    this.registerActions(',
  "      Action.create('move').prompt('Move').chooseFrom('target', { choices: ['a'] })",
  '        .execute((args, ctx) => { (ctx.game as BotFirstGame).log.push(`${ctx.player.seat}:${String(args.target)}`); }),',
  '    );',
  '    this.setFlow({',
  '      root: sequence(',
  "        actionStep({ player: (ctx) => ctx.game.getPlayer(2)!, actions: ['move'] }),",
  "        actionStep({ player: (ctx) => ctx.game.getPlayer(1)!, actions: ['move'] }),",
  '      ),',
  '    });',
  '  }',
  '}',
  "export const gameDefinition = { gameClass: BotFirstGame, gameType: 'bot-first', minPlayers: 2, maxPlayers: 2, bot: {} };",
  '',
].join('\n');

const NO_BOT_MULTIPLAYER_RULES = [
  "import { Game, Player, Action, actionStep } from 'boardsmith';",
  'export class HumanOnlyGame extends Game<HumanOnlyGame, Player> {',
  '  constructor(options: ConstructorParameters<typeof Game>[0]) {',
  '    super(options);',
  "    this.registerActions(Action.create('pass').execute(() => {}));",
  "    this.setFlow({ root: actionStep({ actions: ['pass'] }) });",
  '  }',
  '}',
  "export const gameDefinition = { gameClass: HumanOnlyGame, gameType: 'human-only', minPlayers: 2, maxPlayers: 4 };",
  '',
].join('\n');

const EXTERNAL_WORK_RULES = [
  "import { Game, Player, Action, sequence, actionStep, externalResult, externalWork } from 'boardsmith';",
  'type Input = { bid: number };',
  'type Result = { bonus: number };',
  'const resolve = (input: Input) => ({ bonus: input.bid * 10 });',
  'const battle = externalWork<Input, Result, never>({',
  "  name: 'battle', version: 1,",
  '  validate: (report) => ({ result: report as Result }),',
  '  advance: (input) => ({ result: resolve(input) }),',
  '  report: resolve,',
  '});',
  'export class SoloBattleGame extends Game<SoloBattleGame, Player> {',
  '  bid = 0;',
  '  bonus = 0;',
  '  constructor(options: ConstructorParameters<typeof Game>[0]) {',
  '    super(options);',
  "    this.registerAction(Action.create<SoloBattleGame>('bid').chooseFrom('amount', { choices: [2, 3] })",
  '      .execute((args, ctx) => { ctx.game.bid = args.amount as number; }));',
  '    this.setFlow({ root: sequence<SoloBattleGame>(',
  "      actionStep<SoloBattleGame>({ actions: ['bid'] }),",
  '      externalResult<SoloBattleGame, Input, Result, never>({',
  '        work: battle,',
  '        input: (ctx) => ({ bid: ctx.game.bid }),',
  '        apply: (ctx, result) => { ctx.game.bonus = result.bonus; ctx.game.finish([ctx.game.getPlayer(1)!], { score: result.bonus }); },',
  '      }),',
  '    ) });',
  '  }',
  '}',
  "export const gameDefinition = { gameClass: SoloBattleGame, gameType: 'solo-battle', minPlayers: 1, maxPlayers: 1, externalWork: [battle] };",
  '',
].join('\n');

const SIMUL_RULES = [
  "import { Game, Player, Action, simultaneousActionStep } from 'boardsmith';",
  'export class SimulRaceGame extends Game<SimulRaceGame, Player> {',
  '  done: Record<number, boolean> = {};',
  '  opens = 0;',
  '  constructor(options: ConstructorParameters<typeof Game>[0]) {',
  '    super(options);',
  '    this.registerActions(',
  "      Action.create('open').condition({ 'seat 1': (ctx) => ctx.player.seat === 1 && (ctx.game as SimulRaceGame).opens === 0 })",
  '        .execute((_args, ctx) => { (ctx.game as SimulRaceGame).opens = 1; }),',
  "      Action.create('humanMove').condition({ 'seat 1': (ctx) => ctx.player.seat === 1 && (ctx.game as SimulRaceGame).opens === 1 })",
  "        .chooseFrom('a', { choices: ['x', 'y'] }).chooseFrom('b', { choices: ['1', '2'] })",
  '        .execute((_args, ctx) => { (ctx.game as SimulRaceGame).done[ctx.player.seat] = true; }),',
  "      Action.create('botFinish').condition({ 'seat 2': (ctx) => ctx.player.seat === 2 && (ctx.game as SimulRaceGame).opens === 1 })",
  '        .execute((_args, ctx) => { (ctx.game as SimulRaceGame).done[ctx.player.seat] = true; ctx.game.finish([ctx.player]); }),',
  '    );',
  '    this.setFlow({',
  "      root: simultaneousActionStep({ name: 'race', actions: ['open', 'humanMove', 'botFinish'], playerDone: (ctx, p) => (ctx.game as SimulRaceGame).done[p.seat] === true }),",
  '    });',
  '  }',
  '}',
  "export const gameDefinition = { gameClass: SimulRaceGame, gameType: 'simul-race', minPlayers: 2, maxPlayers: 2, bot: {} };",
  '',
].join('\n');

const GAME_THEME = 'html[data-theme=dark]{--bsg-accent:#e0b04a}';

async function surface(prefix: string, rules: string, gameTheme?: string) {
  const project = rulesProject(prefix, rules);
  const definition = await loadGameDefinition(project.rulesPath, project.tempDir, 'standalone', undefined);
  return { project, definition, files: await buildSoloSurface({ ...project, context: 'standalone', backend: 'table', config: {}, definition, gameTheme }) };
}

// Bundled once here, at collection, where no test timeout applies (#363).
const solo = await surface('bs-solo-surface-', SOLO_RULES, GAME_THEME);
if (solo.files === undefined) throw new Error('The solo surface was not built for a 1-player game.');
const soloWorker = solo.files['solo-worker.js'];

const botSolo = await surface('bs-solo-surface-bot-', BOT_SOLO_RULES);
if (botSolo.files === undefined) throw new Error('The solo surface was not built for a 2-player game with a bot.');

const botFirst = await surface('bs-solo-surface-bot-first-', BOT_FIRST_RULES);
if (botFirst.files === undefined) throw new Error('The solo surface was not built for a bot-first game.');

const noBotMultiplayer = await surface('bs-solo-surface-nobot-', NO_BOT_MULTIPLAYER_RULES);
const externalSolo = await surface('bs-solo-surface-ext-', EXTERNAL_WORK_RULES);
if (externalSolo.files === undefined) throw new Error('The solo surface was not built for an external-work solo game.');
const simulSolo = await surface('bs-solo-surface-simul-', SIMUL_RULES);
if (simulSolo.files === undefined) throw new Error('The solo surface was not built for a simultaneous solo game.');

type Posted = { type: string; [key: string]: unknown };
type View = {
  flowState?: BoundaryKeyState;
  state: {
    phase: string;
    teachingDisabled?: boolean;
    pendingAction?: { actionName: string };
    view?: { attributes?: { rolls?: number[]; marks?: number; log?: string[] } };
  };
};

function startWorker(code: string, start?: { seed?: unknown; snapshot?: unknown }) {
  const posted: Posted[] = [];
  let view: View | undefined;
  const waiters: Array<() => void> = [];
  const scope: { postMessage(message: unknown): void; onmessage: ((event: { data: unknown }) => void) | null } = {
    postMessage(message) {
      const copy = structuredClone(message) as Posted;
      posted.push(copy);
      if (copy.type === 'game_state') view = (copy.view ?? applyViewPatch(view, copy.patch as ViewPatch)) as View;
      for (const wake of waiters.splice(0)) wake();
    },
    onmessage: null,
  };
  compileFunction(code, ['self'])(scope);
  const send = (message: TablePageMessage | { type: 'solo-start'; seed?: unknown; snapshot?: unknown }) =>
    scope.onmessage!({ data: structuredClone(message) });
  if (start !== undefined) send({ type: 'solo-start', ...start });
  async function until<T>(read: () => T | undefined): Promise<T> {
    for (;;) {
      const found = read();
      if (found !== undefined) return found;
      await new Promise<void>((wake) => waiters.push(wake));
    }
  }
  const message = (type: string, match?: (m: Posted) => boolean) =>
    until(() => posted.find((m) => m.type === type && (match === undefined || match(m))));
  const viewWhere = (test: (v: View) => boolean) => until(() => (view !== undefined && test(view) ? view : undefined));
  return { posted, send, message, viewWhere };
}

async function takeRoll(worker: ReturnType<typeof startWorker>, requestId: string, mode: 'win' | 'lose' | 'draw', step: 'go' | 'stop') {
  const view = await worker.viewWhere((v) => v.flowState !== undefined);
  worker.send({
    source: TABLE_PAGE_SOURCE,
    type: 'server_request',
    requestId,
    op: 'action',
    payload: toCloneablePayload('action', { actionName: 'roll', args: { mode, step } }, view.flowState),
  });
  expect(await worker.message('server_response', (m) => m.requestId === requestId)).toMatchObject({ result: { success: true } });
}

describe('a browser-hosted solo run (#2022)', () => {
  it('plays deterministically with a caller-supplied seed and reports winners, isDraw, places and outcome', async () => {
    const playWithSeed = async (seed: string) => {
      const worker = startWorker(soloWorker, { seed });
      worker.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
      expect(await worker.message('solo-started')).toEqual({ type: 'solo-started', seed, restored: false });
      expect(await worker.message('init')).toMatchObject({ source: TABLE_HOST_SOURCE, seat: 1 });
      await takeRoll(worker, 'r1', 'win', 'go');
      await worker.viewWhere((v) => (v.state.view?.attributes?.rolls?.length ?? 0) === 1);
      await takeRoll(worker, 'r2', 'win', 'go');
      return worker.message('solo-ended');
    };

    const runA = await playWithSeed('daily-2026-12-17');
    const runB = await playWithSeed('daily-2026-12-17');
    const runC = await playWithSeed('different-seed');

    expect(runA).toEqual(runB);
    expect(runA).toMatchObject({
      type: 'solo-ended',
      seed: 'daily-2026-12-17',
      winners: [1],
      isDraw: false,
      places: [[1]],
      outcome: { score: expect.any(Number), summary: expect.stringMatching(/^Scored \d+ in 2 rolls$/) },
    });
    expect((runA.outcome as { score: number }).score).not.toBe((runC.outcome as { score: number }).score);
  });

  it('mints a seed when none is supplied and reports it so the same run can be replayed', async () => {
    const first = startWorker(soloWorker, {});
    first.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    const started = await first.message('solo-started');
    const mintedSeed = started.seed as string;
    expect(typeof mintedSeed).toBe('string');
    expect(mintedSeed.length).toBeGreaterThan(0);

    await takeRoll(first, 'r1', 'win', 'stop');
    const firstEnd = await first.message('solo-ended');

    const replay = startWorker(soloWorker, { seed: mintedSeed });
    replay.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    await replay.message('solo-started');
    await takeRoll(replay, 'r1', 'win', 'stop');
    const replayEnd = await replay.message('solo-ended');

    expect(replayEnd).toEqual(firstEnd);
  });

  it('emits JSON-serializable snapshots after each completed action, skips mid-selection steps, and resumes seamlessly', async () => {
    // Baseline uninterrupted run for the same seed.
    const baseline = startWorker(soloWorker, { seed: 'resume-seed' });
    baseline.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    await baseline.message('solo-started');
    await takeRoll(baseline, 'b1', 'win', 'go');
    await baseline.viewWhere((v) => (v.state.view?.attributes?.rolls?.length ?? 0) === 1);
    await takeRoll(baseline, 'b2', 'win', 'go');
    const baselineEnd = await baseline.message('solo-ended');

    // Interrupted run: take first action via multi-step selection_step, verify snapshot emitted only when completed.
    const first = startWorker(soloWorker, { seed: 'resume-seed' });
    first.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    const snap0 = await first.message('solo-snapshot', (m) => m.actionCount === 0);
    expect(snap0.seed).toBe('resume-seed');

    const v0 = await first.viewWhere((v) => v.flowState !== undefined);
    first.send({
      source: TABLE_PAGE_SOURCE,
      type: 'server_request',
      requestId: 'step-1',
      op: 'selection_step',
      payload: toCloneablePayload('selection_step', { actionName: 'roll', selectionName: 'mode', value: 'win' }, v0.flowState),
    });
    expect(await first.message('server_response', (m) => m.requestId === 'step-1')).toMatchObject({ result: { success: true, actionComplete: false } });
    // Mid-selection must not overwrite the saved snapshot.
    expect(first.posted.filter((m) => m.type === 'solo-snapshot')).toHaveLength(1);

    const vMid = await first.viewWhere((v) => v.state.pendingAction?.actionName === 'roll');
    first.send({
      source: TABLE_PAGE_SOURCE,
      type: 'server_request',
      requestId: 'step-2',
      op: 'selection_step',
      payload: toCloneablePayload('selection_step', { actionName: 'roll', selectionName: 'step', value: 'go' }, vMid.flowState),
    });
    expect(await first.message('server_response', (m) => m.requestId === 'step-2')).toMatchObject({ result: { success: true, actionComplete: true } });
    const vMark = await first.viewWhere((v) => (v.state.view?.attributes?.rolls?.length ?? 0) === 1);
    first.send({
      source: TABLE_PAGE_SOURCE,
      type: 'server_request',
      requestId: 'm1',
      op: 'action',
      payload: toCloneablePayload('action', { actionName: 'mark', args: {} }, vMark.flowState),
    });
    expect(await first.message('server_response', (m) => m.requestId === 'm1')).toMatchObject({ result: { success: true } });
    const snap2 = await first.message('solo-snapshot', (m) => m.actionCount === 2);

    // Round-trip through JSON like localStorage, then restore in a brand-new worker.
    const stored = JSON.parse(JSON.stringify(snap2.snapshot)) as GameStateSnapshot;
    const resumed = startWorker(soloWorker, { snapshot: stored });
    resumed.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    expect(await resumed.message('solo-started')).toEqual({ type: 'solo-started', seed: 'resume-seed', restored: true });
    const restoredView = await resumed.viewWhere((v) => v.state.view?.attributes?.marks === 1);
    expect(restoredView.state.view?.attributes?.rolls).toHaveLength(1);

    // Undo of the non-random mark works across restore (checkpoints survived), and rolling reproduces the baseline outcome.
    resumed.send({ source: TABLE_PAGE_SOURCE, type: 'server_request', requestId: 'u1', op: 'undo', payload: {} });
    expect(await resumed.message('server_response', (m) => m.requestId === 'u1')).toMatchObject({ result: { success: true } });
    await resumed.viewWhere((v) => v.state.view?.attributes?.marks === 0);
    await takeRoll(resumed, 'r2', 'win', 'go');
    const resumedEnd = await resumed.message('solo-ended');
    expect(resumedEnd).toEqual(baselineEnd);

    // Restoring an already-finished snapshot reports solo-started and renders the finished view, without re-emitting solo-ended (#2022 review F1).
    const latestSnap = resumed.posted.filter((m) => m.type === 'solo-snapshot').at(-1);
    const finalSnap = JSON.parse(JSON.stringify(latestSnap!.snapshot)) as GameStateSnapshot;
    const reopened = startWorker(soloWorker, { snapshot: finalSnap });
    reopened.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    expect(await reopened.message('solo-started')).toEqual({ type: 'solo-started', seed: 'resume-seed', restored: true });
    expect((await reopened.viewWhere((v) => v.state.phase === 'finished')).state.phase).toBe('finished');
    expect(reopened.posted.filter((m) => m.type === 'solo-ended')).toEqual([]);
  });

  it('distinguishes loss and draw on game completion and omits outcome when the game reports none', async () => {
    const lossWorker = startWorker(soloWorker, { seed: 'loss-seed' });
    lossWorker.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    await takeRoll(lossWorker, 'l1', 'lose', 'stop');
    expect(await lossWorker.message('solo-ended')).toMatchObject({
      type: 'solo-ended',
      seed: 'loss-seed',
      winners: [],
      isDraw: false,
      outcome: { summary: expect.stringMatching(/^Lost with \d+$/) },
    });

    const drawWorker = startWorker(soloWorker, { seed: 'draw-seed' });
    drawWorker.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    await takeRoll(drawWorker, 'd1', 'draw', 'stop');
    const drawEnd = await drawWorker.message('solo-ended');
    expect(drawEnd).toMatchObject({ type: 'solo-ended', seed: 'draw-seed', winners: [], isDraw: true });
    expect('outcome' in drawEnd).toBe(false);
  });

  it('plays a 2-player game with the bot replying in the worker, including when the bot moves first', async () => {
    const duel = startWorker(botSolo.files!['solo-worker.js'], { seed: 'duel-seed' });
    duel.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    expect(await duel.message('init')).toMatchObject({ seat: 1 });
    const v0 = await duel.viewWhere((v) => v.flowState !== undefined);
    expect(v0.state.teachingDisabled).toBe(true);

    duel.send({
      source: TABLE_PAGE_SOURCE,
      type: 'server_request',
      requestId: 'm1',
      op: 'action',
      payload: toCloneablePayload('action', { actionName: 'move', args: { target: 'a' } }, v0.flowState),
    });
    expect(await duel.message('server_response', (m) => m.requestId === 'm1')).toMatchObject({ result: { success: true } });
    // Bot takes seat 2's turn and ends the game.
    expect(await duel.message('solo-ended')).toMatchObject({ type: 'solo-ended', seed: 'duel-seed', winners: [2], isDraw: false });

    // Bot-first game: bot moves automatically on startup without waiting for a human op.
    const botOpens = startWorker(botFirst.files!['solo-worker.js'], { seed: 'bot-opens' });
    botOpens.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    const afterBot = await botOpens.viewWhere((v) => (v.state.view?.attributes?.log?.length ?? 0) === 1);
    expect(afterBot.state.view?.attributes?.log).toEqual(['2:a']);
  });

  it('computes external work automatically in a solo run', async () => {
    const worker = startWorker(externalSolo.files!['solo-worker.js'], { seed: 'ext-seed' });
    worker.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    const v0 = await worker.viewWhere((v) => v.flowState !== undefined);
    worker.send({
      source: TABLE_PAGE_SOURCE,
      type: 'server_request',
      requestId: 'b1',
      op: 'action',
      payload: toCloneablePayload('action', { actionName: 'bid', args: { amount: 3 } }, v0.flowState),
    });
    expect(await worker.message('solo-ended')).toMatchObject({
      type: 'solo-ended',
      seed: 'ext-seed',
      winners: [1],
      isDraw: false,
      outcome: { score: 30 },
    });
  });

  it('refuses invalid seeds, corrupt snapshots, mismatched seeds, wrong games, and tutorial snapshots', async () => {
    const emptySeed = startWorker(soloWorker, { seed: '' });
    expect(await emptySeed.message('solo-failed')).toMatchObject({ message: expect.stringContaining('non-empty string') });

    const corrupt = startWorker(soloWorker, { snapshot: { not: 'a snapshot' } });
    expect(await corrupt.message('solo-failed')).toMatchObject({ message: expect.stringContaining('missing required game state') });

    const live = startWorker(soloWorker, { seed: 'seed-a' });
    const snapA = (await live.message('solo-snapshot', (m) => m.actionCount === 0)).snapshot as GameStateSnapshot;

    const wrongSeed = startWorker(soloWorker, { seed: 'seed-b', snapshot: snapA });
    expect(await wrongSeed.message('solo-failed')).toMatchObject({ message: expect.stringContaining('seed-a') });

    const wrongGame = startWorker(botSolo.files!['solo-worker.js'], { snapshot: snapA });
    expect(await wrongGame.message('solo-failed')).toMatchObject({ message: expect.stringContaining('solo-dice') });

    // A snapshot with the right gameType but wrong playerCount is refused.
    const wrongCount = startWorker(soloWorker, { snapshot: { ...snapA, gameOptions: { ...snapA.gameOptions, playerCount: 2 } } });
    expect(await wrongCount.message('solo-failed')).toMatchObject({ message: expect.stringContaining('2-player') });

    // A real tutorial snapshot cannot be loaded as a solo run.
    const startedTutorial = await executeOp(botSolo.definition, { playerCount: 2, seed: 'tut-seed' }, null, null, { type: 'start', tutorial: true });
    if (!startedTutorial.success) throw new Error(startedTutorial.error);
    const fromTutorial = startWorker(botSolo.files!['solo-worker.js'], { snapshot: startedTutorial.snapshot });
    expect(await fromTutorial.message('solo-failed')).toMatchObject({ message: expect.stringContaining('tutorial') });
  });

  it('refuses every op except play ops', async () => {
    const worker = startWorker(soloWorker, { seed: 'ops-seed' });
    worker.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    await worker.viewWhere(() => true);

    for (const op of ['debug:history', 'hint', 'demo-start', 'external_advance', 'exitTutorial']) {
      worker.send({ source: TABLE_PAGE_SOURCE, type: 'server_request', requestId: op, op, payload: {} });
      expect(await worker.message('server_response', (m) => m.requestId === op)).toMatchObject({ result: { success: false, errorCode: 'UNKNOWN_OP' } });
    }
  });

  it('is not built for a multiplayer game without bots or for a world game, and warns rather than failing build when solo start options are refused (#2022 review F2)', async () => {
    expect(noBotMultiplayer.files).toBeUndefined();
    const worldFiles = await buildSoloSurface({ ...solo.project, context: 'standalone', backend: 'world', config: {}, definition: solo.definition, gameTheme: undefined });
    expect(worldFiles).toBeUndefined();

    const warnings: string[] = [];
    const mismatchedPalette = {
      ...solo.definition,
      colorPalette: [{ id: 'gold', hex: '#d4af37', label: 'Gold' }],
    };
    const skipped = await buildSoloSurface({
      ...solo.project,
      context: 'standalone',
      backend: 'table',
      config: {},
      definition: mismatchedPalette,
      gameTheme: undefined,
      onSkipped: (warning) => warnings.push(warning),
    });
    expect(skipped).toBeUndefined();
    expect(warnings).toEqual([expect.stringMatching(/Skipping solo\.html:.*colorPalette/)]);
  });

  it('still saves and reports solo-ended when a bot finishes the game while the human has a pending selection (#2022 review F4)', async () => {
    const worker = startWorker(simulSolo.files!['solo-worker.js'], { seed: 'race-seed' });
    worker.send({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true });
    const v0 = await worker.viewWhere((v) => v.flowState !== undefined);
    // Human opens the simultaneous step, waking seat 2's bot search outside opChain, then starts a pending selection.
    worker.send({
      source: TABLE_PAGE_SOURCE,
      type: 'server_request',
      requestId: 'open-1',
      op: 'action',
      payload: toCloneablePayload('action', { actionName: 'open', args: {} }, v0.flowState),
    });
    worker.send({
      source: TABLE_PAGE_SOURCE,
      type: 'server_request',
      requestId: 's1',
      op: 'selection_step',
      payload: toCloneablePayload('selection_step', { actionName: 'humanMove', selectionName: 'a', value: 'x' }, v0.flowState),
    });
    expect(await worker.message('server_response', (m) => m.requestId === 'open-1')).toMatchObject({ result: { success: true } });
    expect(await worker.message('server_response', (m) => m.requestId === 's1')).toMatchObject({ result: { success: true, actionComplete: false } });

    expect(await worker.message('solo-ended')).toMatchObject({
      type: 'solo-ended',
      seed: 'race-seed',
      winners: [2],
      isDraw: false,
    });
    expect(worker.posted.filter((m) => m.type === 'solo-snapshot').at(-1)?.actionCount).toBe(2);
  });

  it('paints solo.html with opaque Slate tokens, color-scheme before theme.css, and theme.css before page rules', () => {
    const html = solo.files!['solo.html'];
    const pageRule = /html,body\{[^}]*\}/.exec(html)?.[0] ?? '';
    expect(pageRule).toContain('background:var(--bsg-bg)');
    expect(pageRule).toContain('color:var(--bsg-ink)');
    const undefinedTokens = [...html.matchAll(/var\((--bsg-[a-z0-9-]+)/g)].map(([, name]) => name).filter((name) => !html.includes(`${name}:`));
    expect(undefinedTokens).toEqual([]);
    expect(html).toContain(`<style id="bsg-tokens">\n${themeCSS}\n</style>`);
    const slate = html.indexOf(themeCSS);
    const game = html.indexOf(GAME_THEME);
    expect(game).toBeGreaterThan(slate);
    expect(html.indexOf('html,body{')).toBeGreaterThan(game);
    const schemeRules = [...html.matchAll(/(?<!-)color-scheme:/g)].map(({ index }) => index);
    expect(schemeRules.filter((index) => index > game)).toEqual([]);
  });
});
