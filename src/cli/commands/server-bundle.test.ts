import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildFailure, rulesProject } from '../dev-host/rules-project.test-helper.js';
import { buildServerBundle, evaluateServerBundle } from './game-runtime.js';
import { runOp } from './run-op.js';
import { projectRules, validateServerBundle } from './validate.js';
import { MAX_TABLE_RULES_ENCODED_BYTES } from '../lib/bundle-limits.js';

// The bundle builds these entry points by path; this links these tests to them, loading nothing (#1415).
import.meta.glob('../../server/*.ts');
import { TEST_WORLD_ELEMENT_ID_KEY } from '../../engine/element/world-element-id-key.test-helper.js';

const TABLE_RULES = [
  "import { Game, Player, Space, Action, loop, eachPlayer, actionStep } from 'boardsmith';",
  // A class bound to a name rather than naming itself, which a minifier renames with the binding.
  'const Pile = class extends Space<TallyGame> { count = 0; };',
  'export class TallyGame extends Game<TallyGame, Player> {',
  '  constructor(options: ConstructorParameters<typeof Game>[0]) {',
  '    super(options);',
  "    this.create(Pile, 'pile');",
  '    this.registerAction(',
  "      Action.create<TallyGame>('add')",
  "        .chooseFrom('amount', { choices: [1, 2] })",
  '        .execute((args, ctx) => {',
  '          ctx.game.first(Pile)!.count += args.amount as number;',
  '          return { success: true };',
  '        }),',
  '    );',
  '    this.setFlow({',
  '      root: loop({',
  '        while: (ctx) => ctx.game.first(Pile)!.count < 5,',
  '        maxIterations: 20,',
  "        do: eachPlayer({ do: actionStep({ actions: ['add'] }) }),",
  '      }),',
  '    });',
  '  }',
  '}',
  "export const gameDefinition = { gameClass: TallyGame, gameType: 'tally', minPlayers: 2, maxPlayers: 2 };",
  'export class LeftOver extends Space<TallyGame> {}',
  '',
].join('\n');

const WORLD_RULES = [
  "import { Game, Space } from 'boardsmith';",
  "import { worldAction, worldClockAction } from 'boardsmith/world';",
  'class Yard extends Space {}',
  'class YardGame extends Game {',
  '  constructor(options: ConstructorParameters<typeof Game>[0]) {',
  '    super(options);',
  '    this.registerElements([Yard]);',
  '  }',
  '}',
  'export const gameDefinition = {',
  '  gameClass: YardGame,',
  "  gameType: 'yard',",
  '  world: {',
  '    maxPlayers: 2,',
  '    actions: [',
  "      worldAction('look')",
  "        .chooseFrom('always', { choices: [1, 2], optional: true })",
  "        .chooseFrom('labelled', { choices: [1, 2], optional: 'Skip' })",
  "        .chooseFrom('sometimes', { choices: [1, 2], optional: () => true })",
  "        .chooseFrom('never', { choices: [1, 2] })",
  "        .needs(() => ['yard']).execute(() => {}),",
  "      worldAction('leave').needs(() => []).execute(() => {}),",
  "      worldClockAction('tick').needs(() => []).execute(() => {}),",
  '    ],',
  "    vacate: 'leave',",
  "    presence: { onDepart: 'tick' },",
  "    view: () => ['yard'],",
  "    genesis: (game: YardGame) => ({ yard: game.create(Yard, 'yard') }),",
  '  },',
  '};',
  '',
].join('\n');

type Execute = (body: unknown) => Promise<Record<string, unknown>>;

// Bundled once here, at collection, where no test timeout applies; bundling is the slow part (#363).
const table = rulesProject('bs-server-bundle-table-', TABLE_RULES);
const tableCode = await buildServerBundle({ ...table, context: 'standalone', backend: 'table', gameOptions: undefined });

const world = rulesProject('bs-server-bundle-world-', WORLD_RULES);
const worldCode = await buildServerBundle({ ...world, context: 'standalone', backend: 'world', gameOptions: undefined });

const cachingRules = TABLE_RULES.replace(
  'export class TallyGame',
  'const seen = new Set<number>();\nexport function remember(n: number) { seen.add(n); }\nexport class TallyGame',
);
const caching = rulesProject('bs-server-bundle-cache-', cachingRules);
const cachingRefusal = await buildFailure(() =>
  buildServerBundle({ ...caching, context: 'standalone', backend: 'table', gameOptions: undefined }));

describe('a server bundle keeps no state at module level (#2016)', () => {
  it('refuses rules that change module-level state after load, naming the file, the line and the fix', () => {
    expect(cachingRefusal.message).toContain('src/rules/index.ts:4:');
    expect(cachingRefusal.message).toContain('`seen` is declared at module level and changed here');
    expect(cachingRefusal.message).toContain('Keep per-game state in the game state');
  });
});

describe('a table server bundle (#1948)', () => {
  const bundle = evaluateServerBundle(tableCode);
  const execute = bundle.execute as Execute;
  const gameOptions = { playerCount: 2 };

  it('carries the engine, so it runs with nothing to require', () => {
    expect(typeof execute).toBe('function');
    for (const name of ['executeOp', 'parseExecutorOp', 'searchBotPosition', 'buildExternalReport']) {
      expect(typeof bundle[name], name).toBe('function');
    }
    expect((bundle.gameDefinition as { gameType: string }).gameType).toBe('tally');
  });

  it('runs a game through execute, keeping element class names in the snapshot', async () => {
    const started = await execute({ gameOptions, snapshot: null, op: { type: 'start' }, now: 1 });
    expect(started.success).toBe(true);
    expect(JSON.stringify(started.snapshot)).toContain('"Pile"');

    const moved = await execute({
      gameOptions,
      snapshot: started.snapshot,
      op: { type: 'action', actionName: 'add', player: 1, args: { amount: 2 } },
      now: 2,
    });
    expect(moved.success).toBe(true);
  });

  it('leaves out a class nothing uses, which naming every class at load would keep (#2018)', () => {
    expect(tableCode.includes('"Pile"')).toBe(true);
    expect(tableCode.includes('LeftOver')).toBe(false);
  });

  it('names no function while it runs an op, which cost 3 to 9% of every op when every closure was wrapped to keep its name (#2018)', async () => {
    const defineProperty = Object.defineProperty;
    let named = 0;
    Object.defineProperty = ((target: object, key: PropertyKey, descriptor: PropertyDescriptor) => {
      if (key === 'name' && typeof target === 'function') named += 1;
      return defineProperty(target, key, descriptor);
    }) as typeof Object.defineProperty;
    try {
      const run = evaluateServerBundle(tableCode).execute as Execute;
      named = 0;
      const started = await run({ gameOptions, snapshot: null, op: { type: 'start' }, now: 1 });
      await run({ gameOptions, snapshot: started.snapshot, op: { type: 'action', actionName: 'add', player: 1, args: { amount: 2 } }, now: 2 });
    } finally {
      Object.defineProperty = defineProperty;
    }
    expect(named).toBe(0);
  });

  it("passes a game's refusal through as the engine answered it", async () => {
    const started = await execute({ gameOptions, snapshot: null, op: { type: 'start' }, now: 1 });
    const op = { type: 'action', actionName: 'nosuch', player: 1, args: {} };
    const refused = await execute({ gameOptions, snapshot: started.snapshot, op, now: 2 });
    const executeOp = bundle.executeOp as (...args: unknown[]) => Promise<unknown>;
    expect(refused).toEqual(await executeOp(bundle.gameDefinition, gameOptions, started.snapshot, null, op, { now: 2 }));
    expect(refused).toMatchObject({ success: false, category: 'bundle' });
  });

  it("hands the host's session options to the engine", async () => {
    const plain = await execute({ gameOptions, snapshot: null, op: { type: 'start' }, now: 1 });
    expect(plain.snapshotSize).toBeUndefined();
    const measured = await execute({ gameOptions, snapshot: null, op: { type: 'start' }, now: 1, hostOptions: { measureSnapshot: true } });
    expect(measured.snapshotSize).toEqual(expect.anything());
  });

  it('answers a throw as an executor failure rather than throwing', async () => {
    expect(await execute(undefined)).toMatchObject({ success: false, category: 'executor' });
  });
});

describe('rerunning a saved op request on a table bundle (#1984)', () => {
  const rulesFile = join(table.tempDir, 'rules.js');
  writeFileSync(rulesFile, tableCode);
  const gameOptions = { playerCount: 2 };
  const saved = async (op: Record<string, unknown>): Promise<string> => {
    const started = await (evaluateServerBundle(tableCode).execute as Execute)({ gameOptions, snapshot: null, op: { type: 'start' }, now: 1 });
    const requestFile = join(table.tempDir, `request-${String(op.actionName)}.json`);
    writeFileSync(requestFile, JSON.stringify({ gameOptions, snapshot: started.snapshot, pendingState: null, op, now: 2 }));
    return requestFile;
  };

  it('reports how long each phase of the op took', async () => {
    const request = await saved({ type: 'action', actionName: 'add', player: 1, args: { amount: 2 } });
    const { succeeded, lines } = await runOp(request, rulesFile);
    expect(succeeded).toBe(true);
    expect(lines.join('\n')).toMatch(/^Op action succeeded in \d+ ms\n {2}restore +\d+ ms\n {2}apply +\d+ ms\n {2}serialize +\d+ ms$/);
  });

  it("reports the game's refusal when the op fails", async () => {
    const request = await saved({ type: 'action', actionName: 'nosuch', player: 1, args: {} });
    expect(await runOp(request, rulesFile)).toEqual({
      succeeded: false,
      lines: [expect.stringMatching(/^Op action was refused \(bundle\) after \d+ ms: /)],
    });
  });

  it('names the build to run when there is no rules bundle', async () => {
    const request = await saved({ type: 'action', actionName: 'add', player: 1, args: { amount: 1 } });
    await expect(runOp(request, join(table.tempDir, 'missing.js'))).rejects.toThrow(/Run `boardsmith build` first/);
  });
});

type WorldChild = (request: Record<string, unknown>) => Promise<Record<string, unknown>>;

describe('a world server bundle (#1948)', () => {
  const bundle = evaluateServerBundle(worldCode);
  const child = (): WorldChild => (bundle.worldChild as (host: unknown) => WorldChild)({ budgets: { maxPlayers: 10 } });
  const base = { seed: 'yard-seed', instance: 'host-1', seatsVersion: 1, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY };

  it('carries the world runner, so it runs with nothing to require', () => {
    expect(typeof bundle.worldChild).toBe('function');
    expect('execute' in bundle).toBe(false);
  });

  it('asks for the roster before building a world, but answers a fingerprint without one', async () => {
    const ask = child();
    expect(await ask({ ...base, op: 'residency' })).toEqual({ needsRoster: true });
    expect(await ask({ ...base, op: 'fingerprint' })).toEqual({
      ok: true,
      result: { stateVersion: 0, seatCount: 2, elementClasses: expect.arrayContaining(['Yard']), clockActions: ['tick'] },
    });
  });

  it('builds the world, seats a player and shows them their view', async () => {
    const ask = child();
    const born = await ask({ ...base, seats: [], op: 'genesis' });
    expect(born).toMatchObject({ ok: true, result: { partitions: { yard: expect.anything() } } });
    expect(await ask({ ...base, op: 'seat', player: 'ana', seat: 1 })).toEqual({ ok: true, result: { seated: 'ana' } });
    expect(await ask({ ...base, op: 'view-declare', players: ['ana'], partitions: {} })).toMatchObject({ ok: true });
    expect(await ask({ ...base, op: 'view', players: ['ana'] })).toMatchObject({ ok: true, result: expect.anything() });
  });

  it('answers what the world declares as data, for the host to check, calling only an always-optional pick optional (#1987)', async () => {
    const ask = child();
    expect(await ask({ ...base, seats: [], op: 'presence-declaration' })).toEqual({ ok: true, result: { onDepart: 'tick' } });
    expect(await ask({ ...base, op: 'referral-declaration' })).toEqual({ ok: true, result: null });
    expect(await ask({ ...base, op: 'vacate-policy' })).toEqual({ ok: true, result: 'leave' });
    expect(await ask({ ...base, op: 'actions' })).toEqual({
      ok: true,
      result: [
        {
          name: 'look',
          seatless: false,
          selections: [
            { name: 'always', optional: true },
            { name: 'labelled', optional: true },
            { name: 'sometimes', optional: false },
            { name: 'never', optional: false },
          ],
        },
        { name: 'leave', seatless: false, selections: [] },
        { name: 'tick', seatless: true, selections: [] },
      ],
    });
  });

  it("sends a refusal's code across as an answer, not a throw", async () => {
    const ask = child();
    expect(await ask({ ...base, seats: [['ana', 3]], op: 'residency' })).toMatchObject({ ok: false, code: 'world-full' });
    expect(await ask({ ...base, seats: [], op: 'nosuch' })).toMatchObject({ ok: false, code: 'unknown-child-op' });
  });

  it('drops the world a previous host instance left', async () => {
    const ask = child();
    await ask({ ...base, seats: [], op: 'genesis' });
    expect(await ask({ ...base, instance: 'host-2', op: 'residency' })).toEqual({ needsRoster: true });
  });
});

const projectDir = (rulesPath: string): string => join(rulesPath, '..', '..');
const validated = (rulesPath: string, backend: 'table' | 'world') => validateServerBundle(projectRules(projectDir(rulesPath), {}), backend);

// A literal the minifier keeps, of quotes that each cost two bytes once JSON-encoded.
const OVERSIZED_RULES = TABLE_RULES.replace(
  "gameType: 'tally',",
  `gameType: 'tally', blob: '${'"'.repeat(MAX_TABLE_RULES_ENCODED_BYTES / 2)}',`,
);
const oversized = await validated(rulesProject('bs-server-bundle-big-', OVERSIZED_RULES).rulesPath, 'table');
const undefinedGame = await validated(rulesProject('bs-server-bundle-none-', "export const rules = 1;\n").rulesPath, 'table');
const cachingValidated = await validated(caching.rulesPath, 'table');
const tableValidated = await validated(table.rulesPath, 'table');

// Each passes the source check: an alias whose init is not a literal, and a helper handed the array, are changes it cannot see.
const ALIAS_LEAK = TABLE_RULES
  .replace('count = 0; }', 'count = 0; seen = 0; }')
  .replace('export class TallyGame', 'const totals: number[] = [];\nconst alias = totals;\nexport class TallyGame')
  .replace('return { success: true };', 'alias.push(args.amount as number);\n          ctx.game.first(Pile)!.seen = alias.length;\n          return { success: true };');
const aliasLeak = await validated(rulesProject('bs-server-bundle-alias-', ALIAS_LEAK).rulesPath, 'table');
const helperProject = rulesProject('bs-server-bundle-helper-', ALIAS_LEAK
  .replace('const alias = totals;', "import { remember } from './remember.js';")
  .replace('alias.push(args.amount as number);\n          ctx.game.first(Pile)!.seen = alias.length;', 'ctx.game.first(Pile)!.seen = remember(totals, args.amount as number);'));
writeFileSync(join(helperProject.rulesPath, 'remember.ts'), 'export function remember(list: number[], n: number): number {\n  list.push(n);\n  return list.length;\n}\n');
const helperLeak = await validated(helperProject.rulesPath, 'table');
// A package may name things with crypto.randomUUID, which the platform's runtime has.
const uuidAnswer = await validated(rulesProject('bs-server-bundle-uuid-', TABLE_RULES
  .replace('count = 0; }', 'count = 0; label = crypto.randomUUID(); }')).rulesPath, 'table');
// Each copy defines its own classes, so an instance one copy answers with is not the same kind of object as another's; the host reads only its JSON.
const instanceAnswer = await validated(rulesProject('bs-server-bundle-instance-', TABLE_RULES
  .replace('export class TallyGame', 'class Marker { amount = 1; }\nexport class TallyGame')
  .replace('return { success: true };', 'return { success: true, data: { marker: new Marker() } };')).rulesPath, 'table');
const worldValidated = await validated(world.rulesPath, 'world');

describe('boardsmith validate checks the server bundle the game publishes (#1948)', () => {
  it('passes a table and a world whose bundles load with nothing to require', () => {
    expect(tableValidated.map((result) => result.passed)).toEqual([true, true, true]);
    expect(worldValidated.map((result) => result.passed)).toEqual([true, true]);
  });

  it('fails a table bundle over the executor limit, engine included', () => {
    expect(oversized[0]).toMatchObject({ name: 'Server Bundle Size', passed: false });
  });

  it('fails rules that keep state at module level, naming the file (#2016)', () => {
    expect(cachingValidated[0]).toMatchObject({ name: 'Server Bundle', passed: false });
    expect(cachingValidated[0]!.details!.join('\n')).toContain('src/rules/index.ts:4:');
  });

  it.each([['an alias', () => aliasLeak], ['a helper in another file', () => helperLeak]])(
    'fails rules whose tables leak into each other through %s, naming the move that first differed (#2017)',
    (_how, results) => {
      const shared = results().find((result) => result.name === 'One Copy, Many Tables');
      expect(shared).toMatchObject({ passed: false });
      const said = [shared!.message, ...shared!.details!].join('\n');
      expect(said).toContain('Game 2 of 3');
      expect(said).toContain('move 1');
      expect(said).toMatch(/seen.*was 1 in a fresh copy and 2 in the shared copy/);
    },
  );

  it('passes rules that call crypto.randomUUID, as the platform runs them (#2017 review F2)', () => {
    expect(uuidAnswer.find((result) => result.name === 'One Copy, Many Tables')).toMatchObject({ passed: true });
  });

  it('passes rules that answer with an instance of their own class, which each copy defines anew (#2017)', () => {
    expect(instanceAnswer.find((result) => result.name === 'One Copy, Many Tables')).toMatchObject({ passed: true });
  });

  it('fails a bundle with no gameDefinition for the platform to run', () => {
    expect(undefinedGame[1]).toMatchObject({ name: 'Server Bundle', passed: false, message: 'rules.js exports no gameDefinition' });
  });
});
