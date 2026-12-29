import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  checkTestStep,
  parseSpecManifest,
  testStepCheckCommand,
  type TestStepCheckResult,
} from './test-step-check.js';
import {
  findDispatchWrappers,
  findDispatchedVerbs,
  findTestBlocks,
  findUnreachableGuards,
  NO_DISPATCH_WRAPPERS,
  parseSource,
  type DispatchWrappers,
} from './test-step-ast.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { scriptRegions } from './test-step-sfc.js';
import { findCodeRun } from './test-step-code-run.js';
import { INSTALLED_MODULES } from '../../testing/installed-modules.test-helper.js';

const chunkMd = (manifestRows: string, claims = '1. **One.** a\n2. **Two.** b\n') => `# Chunk

## Interpretation

${claims}
## Spec Manifest
<!-- | src/...test.ts | 1, 3, 4 | pending / yes | -->

| Test File | Claims Covered | RED Observed |
|-----------|----------------|--------------|
${manifestRows}
## Build Manifest

| File | Status |
|------|--------|
`;

describe('parseSpecManifest', () => {
  it('reads each row as a test file, its claim numbers and its RED observation', () => {
    const manifest = parseSpecManifest(
      chunkMd('| `tests/auction.test.ts` | 1, 2 | yes |\n| tests/other.test.ts | 3 | pending |\n'),
    );
    expect(manifest.rows).toEqual([
      { testFile: 'tests/auction.test.ts', claims: [1, 2], redObserved: 'yes', regression: false },
      { testFile: 'tests/other.test.ts', claims: [3], redObserved: 'pending', regression: false },
    ]);
    expect(manifest.exemption).toBeUndefined();
  });

  it('reads an exemption row as the exemption and its reason, not as a test file', () => {
    const manifest = parseSpecManifest(chunkMd('| exempt | asset swap only, no rules change | n/a |\n'));
    expect(manifest.rows).toEqual([]);
    expect(manifest.exemption).toBe('asset swap only, no rules change');
  });

  it('refuses an exempt row with no reason', () => {
    expect(() => parseSpecManifest(chunkMd('| exempt |  | n/a |\n'))).toThrow(
      'The Spec Manifest\'s exempt row gives no reason. Say why the chunk adds no new game behavior in its ' +
        'second cell: `| exempt | <reason> | n/a |` (build/spec.md "Exemptions").',
    );
  });

  it('refuses an exempt row beside a test file row, but not beside a none (regression) row', () => {
    expect(() =>
      parseSpecManifest(chunkMd('| exempt | restyle | n/a |\n| tests/a.test.ts | 1 | yes |\n| tests/pin.test.ts | none (regression) | n/a |\n')),
    ).toThrow(
      'The Spec Manifest marks this chunk exempt but also lists tests/a.test.ts. An exempt row must be the only ' +
        'row besides `none (regression)` rows: remove the exempt row if the chunk has tests of its own, or remove ' +
        'the other rows (build/spec.md "Exemptions").',
    );
    expect(
      parseSpecManifest(chunkMd('| exempt | restyle | n/a |\n| tests/pin.test.ts | none (regression) | n/a |\n')).exemption,
    ).toBe('restyle');
  });

  it('ignores table-shaped lines inside an HTML comment, such as the template\'s own example', () => {
    const manifest = parseSpecManifest(
      chunkMd('<!-- written as\n     | exempt | <reason> | n/a |\n-->\n| tests/a.test.ts | 1 | yes |\n'),
    );
    expect(manifest.exemption).toBeUndefined();
    expect(manifest.rows.map((r) => r.testFile)).toEqual(['tests/a.test.ts']);
  });

  it('reads only standalone claim numbers, never digits inside words or a parenthetical note', () => {
    const manifest = parseSpecManifest(
      chunkMd(
        '| tests/a.test.ts | 21 (12 superseded by 21), 13 | yes |\n' +
          '| tests/b.test.ts | `ui:` major — the a11y floor | yes |\n' +
          '| tests/c.test.ts | SKILLAUTO-08 drive, claims 4 and 5 | yes |\n',
      ),
    );
    expect(manifest.rows.map((r) => r.claims)).toEqual([[21, 13], [], [4, 5]]);
  });

  it('expands a range, drops ruling links, and reads "16→32/33" as covered by 32 and 33', () => {
    const manifest = parseSpecManifest(
      chunkMd(
        '| tests/a.test.ts | 1-3, 7–8 (5 superseded) | yes |\n' +
          '| tests/b.test.ts | 14, 16→32/33, 77(a); [[Ruling 92]] | yes |\n',
      ),
    );
    expect(manifest.rows.map((r) => r.claims)).toEqual([[1, 2, 3, 7, 8], [14, 32, 33, 77]]);
  });

  it('refuses a CHUNK.md with no Spec Manifest section, naming the section to add', () => {
    expect(() => parseSpecManifest('# Chunk\n\n## Interpretation\n')).toThrow(/## Spec Manifest/);
  });
});

describe('findTestBlocks', () => {
  it('takes claim citations from the title, the comment directly above, and enclosing describes', () => {
    const blocks = findTestBlocks(`import { it, describe, expect } from 'vitest';
describe('claim 4 — auction', () => {
  // Claim 2: a bid must beat the high bid.
  it('rejects a low bid', () => {
    expect(1).toBe(1);
  });

  it('claim 3 — closes the auction', () => {});
});
`);
    expect(blocks.map((b) => ({ title: b.title, claims: b.claims, line: b.line }))).toEqual([
      { title: 'rejects a low bid', claims: [2, 4], line: 4 },
      { title: 'claim 3 — closes the auction', claims: [3, 4], line: 8 },
    ]);
    expect(blocks.every((b) => !b.skipped)).toBe(true);
  });

  it('marks skipped, todo and conditional tests as skipped so they never count as coverage', () => {
    const blocks = findTestBlocks(`
it.skip('claim 1 a', () => {});
it.todo('claim 2 b');
xit('claim 3 c', () => {});
describe.skip('outer', () => { it('claim 4 d', () => {}); });
it.skipIf(true)('claim 5 e', () => {});
it.each([1, 2])('claim 6 f %s', () => {});
`);
    expect(blocks.map((b) => [b.claims[0], b.skipped])).toEqual([
      [1, true],
      [2, true],
      [3, true],
      [4, true],
      [5, true],
      [6, false],
      [6, false],
    ]);
  });

  it('reads each row of an it.each table as a test titled from the values its title uses (#2220)', () => {
    const blocks = findTestBlocks(`// Claim 1: every row.
it.each([
  ['claim 12 — Armory', 'armory'],
  ['claim 13 — Engineering', 'claim 99'],
])('%s grants its printed reward', () => {});
it.each([{ name: 'claim 14', n: 15 }])('$name row %#, claim $n', () => {});
it.each([2, 3])('claim %d', () => {});
it.skip.each([['claim 20']])('%s', () => {});
`);
    expect(blocks.map((b) => [b.title, b.claims, b.skipped])).toEqual([
      ['claim 12 — Armory grants its printed reward', [1, 12], false],
      ['claim 13 — Engineering grants its printed reward', [1, 13], false],
      ['claim 14 row 0, claim 15', [14, 15], false],
      ['claim 2', [2], false],
      ['claim 3', [3], false],
      ['claim 20', [20], true],
    ]);
  });

  it('reads every row of a constant, spread or describe-level table, and placeholders that take a value or a path (#2220 review)', () => {
    const blocks = findTestBlocks(`const MORE = [['claim 3']] as const;
const ROWS = [['claim 1'], ...MORE] as const;
it.each(ROWS)('%s', () => {});
it.for([[{ bid: 3 }, 'claim 7']])('%j %s', () => {});
it.each([{ rule: { claim: 'claim 8' } }])('$rule.claim', () => {});
it.each([[2.9]])('claim %i', () => {});
describe.each([['claim 4'], ['claim 5']])('%s', () => {
  it('claim 6 scores', () => {});
});
`);
    expect(blocks.map((b) => b.claims)).toEqual([[1], [3], [7], [8], [2], [4, 6], [5, 6]]);
  });

  it('does not let a row value extend a claim list the title began (#2220 review)', () => {
    const blocks = findTestBlocks(`it.each([[2], [3]])('claim 12 %d players can start', () => {});
it.each([[1, 2]])('claims %d and %d', () => {});
it.each([[true]])('claim 12 %s 4', () => {});
`);
    expect(blocks.map((b) => b.claims)).toEqual([[12], [12], [1, 2], [12]]);
  });

  it('does not take a comment separated from the test by code', () => {
    const blocks = findTestBlocks(`// Claim 9: unrelated
const x = 1;
it('plain', () => {});
`);
    expect(blocks[0].claims).toEqual([]);
  });
});

const slotsByName = (wrappers: DispatchWrappers) =>
  Object.fromEntries([...wrappers.byName].map(([name, slots]) => [name, [...slots.keys()]]));

describe('parseSource on a file that does not parse', () => {
  it('sends the author to boardsmith typecheck, never plain tsc or npx', () => {
    expect(() => parseSource('export const = ;', 'src/rules/game.ts')).toThrow(
      /Fix the syntax error \(run `boardsmith typecheck`\)/,
    );
  });
});

describe('scriptRegions on a component that does not parse', () => {
  it('sends the author to boardsmith typecheck, never npx', () => {
    expect(() => scriptRegions('src/ui/Board.vue', '<template><div></template>')).toThrow(
      /Fix the component \(run `boardsmith typecheck`\)/,
    );
  });
});

describe('findDispatchWrappers on a file that plays no move', () => {
  it('never parses it, so a data file nested too deeply for the parser does not stop the check', () => {
    const data = `export const NAMES = "a"${' + "b"'.repeat(20_000)};\n`;
    const wrappers = findDispatchWrappers([{ path: 'tests/support/names.ts', text: data }]);
    expect([wrappers.byName, wrappers.involved]).toEqual([new Map(), new Set()]);
  });

  it('never parses a file that takes only types, or nothing, from a helper\'s file (#1812 review F1)', () => {
    const deep = `"a"${' + "b"'.repeat(20_000)}`;
    const wrappers = findDispatchWrappers([
      { path: 'tests/support/moves.ts', text: 'export type Name = string;\nexport function make(name: string) { return table.play(1, name); }\n' },
      { path: 'tests/support/names.ts', text: `import type { Name } from './moves';\nexport const NAMES: Name = ${deep};\n` },
      { path: 'tests/support/kinds.ts', text: `import { type Name } from './moves';\nexport const KINDS: Name = ${deep};\nconst later = () => import('./moves');\n` },
    ]);
    expect([...wrappers.involved]).toEqual(['tests/support/moves.ts']);
  });

  it('never parses past the imports of a data file nested deeply in arrays (#1823 review F1)', () => {
    const grid = `${'['.repeat(2_000)}${']'.repeat(2_000)}`;
    const wrappers = findDispatchWrappers([
      { path: 'tests/support/moves.ts', text: 'export type Cell = number;\nexport function make(name: string) { return table.play(1, name); }\n' },
      { path: 'tests/support/board.ts', text: `export const GRID = ${grid};\n` },
      { path: 'tests/support/cells.ts', text: `import type { Cell } from './moves';\nexport const CELLS: Cell[] = ${grid};\n` },
    ]);
    expect([...wrappers.involved]).toEqual(['tests/support/moves.ts']);
  });

  it('reads the imports of a file whose regex literal holds import text (#1823)', () => {
    const wrappers = findDispatchWrappers([
      { path: 'tests/support/moves.ts', text: 'export function make(name: string) { return table.play(1, name); }\n' },
      {
        path: 'tests/move.test.ts',
        text: "import { make as m } from './support/moves';\n" +
          "it('x', () => { expect(\"import A from './a.vue';\").toMatch(/import A from '\\.\\/a\\.vue';/); });\n",
      },
    ]);
    expect([...wrappers.involved]).toEqual(['tests/support/moves.ts', 'tests/move.test.ts']);
  });
});

describe('findDispatchedVerbs through a project harness', () => {
  it('counts a harness method that hands its parameter to a test table as the move name', () => {
    const harness = `
export function launch() {
  return {
    async run(command: string, seat: number, picks = {}) {
      return table.play(seat, command, picks);
    },
    async offers(seat: number) { return table.offers(seat); },
  };
}
`;
    const wrappers = findDispatchWrappers([{ path: 'tests/support/world.ts', text: harness }]);
    expect(slotsByName(wrappers)).toEqual({ run: ['0'] });
    expect(
      findDispatchedVerbs(
        "await world.run('bidOnItem', 2, {});\nawait world.offers(2);\nlistAuction(almanac, seller);\n",
        'tests/a.test.ts',
        wrappers,
      ),
    ).toEqual(['bidOnItem']);
  });
});

describe('findDispatchedVerbs', () => {
  it('counts table.play and world.play, with the move as a literal', () => {
    expect(
      findDispatchedVerbs(`
table.play(1, 'a');
await world.play(1, 'b', {});
`),
    ).toEqual(['a', 'b']);
  });

  it('counts a helper whose move is a field of an object it bound to a local first (#1581)', () => {
    const harness = `
async function run(name: string, picks: object, seat = 1) {
  const request = { name, picks };
  return world.play(seat, request.name, request.picks);
}
`;
    const wrappers = findDispatchWrappers([{ path: 'tests/helpers/world.ts', text: harness }]);
    expect(slotsByName(wrappers)).toEqual({ run: ['0'] });
    expect(findDispatchedVerbs("await w.run('n', {});\n", 'tests/a.test.ts', wrappers)).toEqual(['n']);
  });

  it('keeps every move position of helpers that share a name, so one file cannot hide another (#1581)', () => {
    const helpers = [
      { path: 'tests/a.test.ts', text: 'async function run(seat: number, name: string) { return world.play(seat, name); }\n' },
      { path: 'tests/b.test.ts', text: 'async function run(name: string) { return world.play(1, name); }\n' },
    ];
    const wrappers = findDispatchWrappers(helpers);
    expect(slotsByName(wrappers)).toEqual({ run: ['1', '0'] });
    expect(findDispatchedVerbs("await run('q');\nawait run('p1', 'r');\n", 'tests/c.test.ts', wrappers)).toEqual(['q', 'r', 'p1']);
  });

  it('counts a helper that takes the move inside an object it is given (#1588)', () => {
    const harness = `
async function act(order: { name: string; picks: object }, seat: number) {
  return world.play(seat, order.name, order.picks);
}
async function order(seat: number, name: string, picks: object) {
  return act({ name, picks }, seat);
}
`;
    const wrappers = findDispatchWrappers([{ path: 'tests/world.test.ts', text: harness }]);
    expect(slotsByName(wrappers)).toEqual({ act: ['0.name'], order: ['1'] });
    expect(
      findDispatchedVerbs("await w.order(1, 'recycle', {});\nawait act({ name: 't', picks: {} }, 1);\n", 'tests/a.test.ts', wrappers),
    ).toEqual(['recycle', 't']);
  });

  it('counts an object a helper takes the move from, bound to a local or not (#1588)', () => {
    const harness = 'export function act(seat: number, order: { name: string }) { return world.play(seat, order.name); }\n';
    const wrappers = findDispatchWrappers([{ path: 'tests/helpers/world.ts', text: harness }]);
    expect(slotsByName(wrappers)).toEqual({ act: ['1.name'] });
    expect(
      findDispatchedVerbs(`
act(1, { name: 'u', picks: {} });
it('a', () => {
  const order = { name: 'v', picks: {} };
  act(1, order);
  act(2, {});
});
`, 'tests/a.test.ts', wrappers),
    ).toEqual(['u', 'v']);
  });

  it("does not read a member call to an entry point's name as a helper sharing it (#1588 review F3)", () => {
    const harness = 'async function play(order: { name: string }, seat: number) { return world.play(seat, order.name); }\n';
    const wrappers = findDispatchWrappers([{ path: 'tests/world.test.ts', text: harness }]);
    expect(
      findDispatchedVerbs("handler.play({ name: 'notDispatched' }, []);\nawait play({ name: 'w' }, 1);\n", 'tests/a.test.ts', wrappers),
    ).toEqual(['w']);
  });

  it('does not resolve a parameter to an object of the same name bound outside its function (#1588 review F5)', () => {
    const harness = 'export function act(seat: number, order: { name: string }) { return world.play(seat, order.name); }\n';
    const wrappers = findDispatchWrappers([{ path: 'tests/helpers/world.ts', text: harness }]);
    expect(
      findDispatchedVerbs(`
const order = { name: 'notDispatched' };
act(1, { name: 'x' });
const send = (order: { name: string }) => act(1, order);
function local() {
  const order = makeOrder();
  act(1, order);
}
`, 'tests/a.test.ts', wrappers),
    ).toEqual(['x']);
  });

  it('counts a helper whose own name is the entry point, play (#1581)', () => {
    const harness = 'export function play(verb: string, seat: number) { return table.play(seat, verb); }\n';
    const wrappers = findDispatchWrappers([{ path: 'tests/helpers/table.ts', text: harness }]);
    expect(findDispatchedVerbs("play('s', 1);\n", 'tests/a.test.ts', wrappers)).toEqual(['s']);
  });

  it('does not count the removed simulateAction / simulateActions / assertActionSucceeds helpers (#517)', () => {
    expect(
      findDispatchedVerbs(`
simulateAction(testGame, 1, 'c');
simulateActions(testGame, [[1, 'd'], [2, 'e', {}]]);
assertActionSucceeds(testGame, 1, 'f');
`),
    ).toEqual([]);
  });

  it('does not count a direct function call, a refusal, or a skipped test', () => {
    expect(
      findDispatchedVerbs(`
resolveBid(game, 3);
table.refusal(1, 'failing');
it.skip('x', () => { table.play(1, 'skipped'); });
`),
    ).toEqual([]);
  });
});

describe('findDispatchedVerbs with the verb named from data (#1792)', () => {
  it('counts a verb read from an it.each row, whole, by property or destructured, and an array row spread into the parameters', () => {
    expect(
      findDispatchedVerbs(`
it.each(['whole'] as const)('%s', async (name) => { await world.play(1, name); });
it.each([{ name: 'destructured' }])('$name', async ({ name }) => { await world.play(1, name); });
test.each([{ verb: 'byProperty' }])('$verb', (row) => { table.play(1, row.verb); });
it.each([[1, 'spread']])('%s', (seat, name) => { table.play(seat, name); });
describe.each([{ name: 'suiteRow' }])('$name', ({ name }) => { it('x', () => world.play(1, name)); });
`),
    ).toEqual(['whole', 'destructured', 'byProperty', 'spread', 'suiteRow']);
  });

  it('counts a verb read from a for...of or forEach over a literal list, and from a table built with map and flatMap', () => {
    expect(
      findDispatchedVerbs(`
it('a', async () => {
  for (const name of ['forOf'] as const) await world.play(1, name);
  const rows = [{ kind: 'rowKind' }];
  for (const { kind } of rows) await world.play(1, kind);
  ['forEach'].forEach((verb) => table.play(1, verb));
});
it.each(
  [false, true].flatMap((paged) =>
    (['completeMission', 'skipMission'] as const).map((name) => ({ paged, name })),
  ),
)('$name', async ({ name }) => { await world.play(1, name); });
`),
    ).toEqual(['forOf', 'rowKind', 'forEach', 'completeMission', 'skipMission']);
  });

  it('counts a verb read through array destructuring, and through a spread of rows the test wrote', () => {
    expect(
      findDispatchedVerbs(`
it('a', async () => {
  for (const [name, field] of [['setNotes', 'notes'], ['setStatus', 'status']] as const) await world.play(1, name, { [field]: 'x' });
});
const scenarios = [{ name: 'launchSurvey', hulls: 2 }, { hulls: 1 }] as const;
it.each([false, true].flatMap((paged) => scenarios.map((scenario) => ({ name: 'overridden', ...scenario, paged }))))(
  '$name',
  async ({ name }) => { await world.play(1, name); },
);
`),
    ).toEqual(['setNotes', 'setStatus', 'launchSurvey', 'overridden']);
  });

  it('counts each branch of a conditional, stored in a local first or not, but only the branch a constant condition takes', () => {
    expect(
      findDispatchedVerbs(`
it.each([true, false])('%s', async (a) => {
  await world.play(1, a ? 'ternaryA' : 'ternaryB');
  const name = a ? 'storedA' : 'storedB';
  await world.play(1, name);
  await world.play(1, false ? 'constantNever' : 'constantTaken');
});
`),
    ).toEqual(['ternaryA', 'ternaryB', 'storedA', 'storedB', 'constantTaken']);
  });

  it('counts a field of an object literal bound to a local, read by property or destructured', () => {
    expect(
      findDispatchedVerbs(`
it('from an order', async () => {
  const order = { kind: 'fromOrder', planet: 'p' } as const;
  const { kind, ...args } = order;
  await world.play(1, kind, args);
  const step = { name: 'byField' };
  table.play(1, step.name);
});
`),
    ).toEqual(['fromOrder', 'byField']);
  });

  it('counts an object literal passed to a local helper that forwards a field of its parameter', () => {
    const file = `
it('a', async () => {
  async function startOrCancel(order: { kind: string; planet: string }) {
    const { kind, ...args } = order;
    await table.play(1, kind, args);
  }
  await startOrCancel({ kind: 'queueBuild', planet: 'p' });
  for (let i = 0; i < 2; i++) await startOrCancel({ kind: 'cancelBuild', planet: 'p' });
});
`;
    const wrappers = findDispatchWrappers([{ path: 'tests/a.test.ts', text: file }]);
    expect(findDispatchedVerbs(file, 'tests/a.test.ts', wrappers)).toEqual(['queueBuild', 'cancelBuild']);
  });

  it('does not count a verb whose value shadowing or a change makes uncertain', () => {
    expect(
      findDispatchedVerbs(`
const name = 'shadowed';
it('a', async () => {
  const name = makeName();
  await world.play(1, name);
  let changed = 'reassigned';
  changed = other();
  await world.play(1, changed);
  const order = { kind: 'mutated' };
  order.kind = other();
  await world.play(1, order.kind);
});
`),
    ).toEqual([]);
  });

  it('does not count a verb from a skipped table test, or one that appears only in an assertion', () => {
    expect(
      findDispatchedVerbs(`
it.skip.each([{ name: 'skipped' }])('$name', async ({ name }) => { await world.play(1, name); });
it('a', async () => {
  const names = ['asserted'];
  expect(names).toContain('onlyAsserted');
  expect(await world.offers(1)).toEqual(names);
});
`),
    ).toEqual([]);
  });

  it('keeps a helper that reassigns its own parameter, or takes a this parameter, or is a class field (#1792 review F1, F4, F5)', () => {
    const harness = `
export function run(name: string) { name = name.trim(); return world.play(1, name); }
export function apply(order: { name: string }) { order = { ...order }; return world.play(1, order.name); }
export class W {
  act(this: W, name: string) { return world.play(1, name); }
  field = (name: string) => world.play(1, name);
}
`;
    const wrappers = findDispatchWrappers([{ path: 'tests/support/w.ts', text: harness }]);
    expect(
      findDispatchedVerbs("run('a');\napply({ name: 'b' });\nw.act('c');\nw.field('d');\n", 'tests/a.test.ts', wrappers),
    ).toEqual(['a', 'b', 'c', 'd']);
  });

  it('does not count a literal a test changes through Object.assign or an array method (#1792 review F2)', () => {
    expect(
      findDispatchedVerbs(`
it('a', async () => {
  const cmd = { name: 'stale' };
  Object.assign(cmd, { name: other() });
  await world.play(1, cmd.name);
  const ns = ['popped'];
  ns.pop();
  for (const n of ns) await world.play(1, n);
});
`),
    ).toEqual([]);
  });

  it('reads a value several fields deep (#1792 review F6)', () => {
    expect(
      findDispatchedVerbs(`
for (const [seat, { order }] of [[1, { order: { cmd: { name: 'deep' } } }]]) await world.play(seat, order.cmd.name);
`),
    ).toEqual(['deep']);
  });

  it("counts a local helper of a file the helpers were not read from by its bare name (#1792 review F3)", () => {
    const harness = 'export function run(name: string) { return world.play(1, name); }\n';
    const wrappers = findDispatchWrappers([{ path: 'tests/support/world.ts', text: harness }]);
    const test = "function run(n: string) { return world.play(1, n); }\nit('a', () => run('viaLocal'));\n";
    expect(findDispatchedVerbs(test, 'src/a.test.ts', wrappers)).toEqual(['viaLocal']);
  });

  it("does not count a call to a file's own function that shares a helper's bare name", () => {
    const harness = 'export function run(name: string) { return world.play(1, name); }\n';
    const test = `
function run(label: string) { console.log(label); }
it('a', () => { run('notDispatched'); });
`;
    const wrappers = findDispatchWrappers([
      { path: 'tests/support/world.ts', text: harness },
      { path: 'tests/a.test.ts', text: test },
    ]);
    expect(findDispatchedVerbs(test, 'tests/a.test.ts', wrappers)).toEqual([]);
    expect(findDispatchedVerbs("it('b', () => run('imported'));\n", 'tests/b.test.ts', wrappers)).toEqual(['imported']);
  });

  it("does not count a package's import that shares a helper's bare name, and counts a helper imported under another name (#1804)", () => {
    const wrappers = findDispatchWrappers([
      { path: 'tests/support/actions.ts', text: 'export const join = (game: G, name: string) => game.play(1, name);\n' },
    ]);
    const test = `
import { join } from 'node:path';
import { join as play } from '../support/actions.js';
join('a', 'notDispatched');
play(game, 'played');
`;
    expect(findDispatchedVerbs(test, 'tests/guards/paths.test.ts', wrappers)).toEqual(['played']);
  });

  it('reads an imported helper from the file it comes from, through a re-export, not from another helper by its name (#1804)', () => {
    const wrappers = findDispatchWrappers([
      { path: 'tests/support/world.ts', text: 'export function act(name: string, seat: string) { return world.play(seat, name); }\n' },
      { path: 'tests/support/table.ts', text: 'export function act(seat: string, name: string) { return table.play(seat, name); }\n' },
      { path: 'tests/support/index.ts', text: "export * from './world';\n" },
      {
        path: 'tests/support/moves.ts',
        text: "import { act } from './index';\nexport function move(seat: string, name: string) { return act(name, seat); }\n",
      },
    ]);
    const test = "import { move } from './support/moves';\nmove('p1', 'moved');\n";
    expect(findDispatchedVerbs(test, 'tests/a.test.ts', wrappers)).toEqual(['moved']);
  });

  it('finds a helper that calls a default import under another name, directly or through a re-export (#1812)', () => {
    const wrappers = findDispatchWrappers([
      { path: 'tests/support/harness.ts', text: 'export default function act(g: G, n: string) { return g.play(1, n); }\n' },
      { path: 'tests/support/index.ts', text: "export { default as harness } from './harness';\n" },
      { path: 'tests/support/moves.ts', text: "import run from './harness';\nexport function move(g: G, n: string) { return run(g, n); }\n" },
      { path: 'tests/support/hops.ts', text: "import { harness as go } from './index';\nexport function hop(g: G, n: string) { return go(g, n); }\n" },
    ]);
    const test = "import { move } from './support/moves';\nimport { hop } from './support/hops';\nmove(g, 'bid');\nhop(g, 'pass');\n";
    expect(findDispatchedVerbs(test, 'tests/a.test.ts', wrappers)).toEqual(['bid', 'pass']);
  });

  it('still counts a helper imported in a way this cannot follow to its function, by its bare name (#1804 review F1-F4, F7)', () => {
    const wrappers = findDispatchWrappers([
      { path: 'tests/support/index.ts', text: 'export function act(game: G, name: string) { return game.play(1, name); }\n' },
      { path: 'tests/support/late.ts', text: 'let hop = (game: G, name: string) => game.play(1, name);\nhop = hop;\nexport { hop };\n' },
    ]);
    const test = `
import { act as aliased } from '@/support/index';
import { act as dot } from '.';
import { act as slash } from './';
import { hop } from './late';
import act = require('./index');
aliased(game, 'viaAlias');
dot(game, 'viaDot');
slash(game, 'viaSlash');
hop(game, 'viaLet');
act(game, 'viaRequire');
`;
    expect(findDispatchedVerbs(test, 'tests/support/a.test.ts', wrappers)).toEqual(['viaAlias', 'viaDot', 'viaSlash', 'viaLet', 'viaRequire']);
  });
});

describe('findUnreachableGuards', () => {
  const source = `export function f(x: number) {
  if (x < 0) {
    // unreachable: callers validate first
    throw new Error('should never happen');
  }
  throw new Error(\`Bid of \${x} is below the high bid. Bid more or pass.\`);
}
`;

  it('finds comments and error messages on added lines that call a guard unreachable', () => {
    expect(findUnreachableGuards(source, new Set([1, 2, 3, 4, 5, 6])).map((g) => g.line)).toEqual([3, 4]);
  });

  it('ignores lines this chunk did not add', () => {
    expect(findUnreachableGuards(source, new Set([6]))).toEqual([]);
  });
});

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

async function write(project: string, files: Record<string, string>): Promise<void> {
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(dirname(join(project, rel)), { recursive: true });
    await fs.writeFile(join(project, rel), text);
  }
}

const AUCTION_CHUNK = (rows: string) =>
  chunkMd(rows, '1. **Bid.** a bid must beat the high bid\n2. **Pass.** a player may pass\n');

// Each test commits in a git project and reads it, which under full-suite load on Windows passes Vitest's default. A hang guard, not a budget.
describe('checkTestStep (static checks)', { timeout: 30_000 }, () => {
  let project: string;

  beforeEach(() => startProject());

  async function startProject(objectFormat = 'sha1'): Promise<void> {
    const tree = tempTree('bs-test-step-');
    project = join(tree, 'project');
    await fs.mkdir(project, { recursive: true });
    git(project, 'init', '-q', `--object-format=${objectFormat}`);
    git(project, 'config', 'user.email', 't@example.com');
    git(project, 'config', 'user.name', 'T');
    await write(project, {
      'src/rules/game.ts': 'export const game = rules.game({ moves: { start } });\n',
    });
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'chunk-setup/step-close');
    await write(project, { 'design/chunks/auction/CHUNK.md': AUCTION_CHUNK('') });
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'chunk-auction/step-ask');
  }

  async function build(files: Record<string, string>, rows: string): Promise<void> {
    await write(project, { ...files, 'design/chunks/auction/CHUNK.md': AUCTION_CHUNK(rows) });
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'chunk-auction/step-build');
  }

  const RULES = 'export const game = rules.game({ moves: { bid, pass } });\n';

  const DISPATCHES_BOTH = `import { it } from 'vitest';
it('claim 1 and 2', () => { table.play(1, 'bid'); table.play(1, 'pass'); });
`;

  describe('names a file it cannot read rather than passing over it (#1174)', () => {
    const PASSING = { 'src/rules/auction.ts': RULES, 'tests/auction.test.ts': DISPATCHES_BOTH };
    const ROW = '| tests/auction.test.ts | 1, 2 | yes |\n';

    it("a Spec Manifest row's test file, rather than calling it missing", async () => {
      await build({ 'src/rules/auction.ts': RULES }, ROW);
      const testFile = join(project, 'tests', 'auction.test.ts');
      await fs.mkdir(testFile, { recursive: true });
      await expect(checkTestStep(project, 'auction')).rejects.toThrow(`Could not read ${testFile} (EISDIR)`);
    });

    for (const [what, path] of [
      ['an implementation file', 'src/rules/game.ts'],
      ['a test harness file', 'tests/helper.ts'],
      ['a project script', 'scripts/tool.mjs'],
    ]) {
      it(`${what} git lists`, async () => {
        await build(PASSING, ROW);
        const abs = join(project, path);
        await fs.mkdir(dirname(abs), { recursive: true });
        await fs.rm(abs, { force: true });
        await fs.symlink(abs, abs);
        await expect(checkTestStep(project, 'auction')).rejects.toThrow(`Could not read ${abs} (ELOOP)`);
      });
    }
  });

  // git quotes a non-ASCII path unless asked not to, and a quoted path matches no file read elsewhere (#531).
  it('reads a chunk file with a non-ASCII name by its real path', async () => {
    await build({ 'src/rules/enchère.ts': RULES, 'tests/auction.test.ts': DISPATCHES_BOTH }, '| tests/auction.test.ts | 1, 2 | yes |\n');
    const result = await checkTestStep(project, 'auction');
    expect([...result.added.keys()]).toEqual(['src/rules/enchère.ts']);
  });

  it('passes a chunk whose manifest names real claim tests and whose moves a test table plays', async () => {
    await build(
      {
        'src/rules/auction.ts': RULES,
        'tests/auction.test.ts': `import { it, expect } from 'vitest';
it('claim 1 — a low bid is refused', () => { table.play(1, 'bid', { amount: 1 }); expect(1).toBe(1); });
// Claim 2: a player may pass.
it('passes', () => { table.play(1, 'pass'); });
`,
      },
      '| tests/auction.test.ts | 1, 2 | yes (3 red) |\n',
    );
    const result = await checkTestStep(project, 'auction');
    expect(result.findings).toEqual([]);
    expect(result.verbs).toEqual(['bid', 'pass']);
  });

  it('reports a move the chunk added that no test plays', async () => {
    await build(
      {
        'src/rules/auction.ts': RULES,
        'tests/auction.test.ts': `import { it } from 'vitest';
it('claim 1 — a low bid is refused', () => { table.play(1, 'bid'); });
it('claim 2 — pass', () => { passTurn(game); });
`,
      },
      '| tests/auction.test.ts | 1, 2 | yes |\n',
    );
    const result = await checkTestStep(project, 'auction');
    expect(result.findings.map((f) => [f.kind, f.subject])).toEqual([['verb-not-dispatched', 'pass']]);
    expect(result.findings[0].detail).toMatch(/table\.play/);
  });

  it('still finds the lines the chunk wrote in a SHA-256 repository, whose hashes are 64 characters (#829)', async () => {
    await startProject('sha256');
    await build(
      {
        'src/rules/auction.ts': RULES,
        'tests/auction.test.ts': `import { it } from 'vitest';\nit('claim 1 and 2', () => { table.play(1, 'bid'); });\n`,
      },
      '| tests/auction.test.ts | 1, 2 | yes |\n',
    );
    const result = await checkTestStep(project, 'auction');
    expect(result.findings.map((f) => [f.kind, f.subject])).toEqual([['verb-not-dispatched', 'pass']]);
  });

  it('follows a world game\'s test harness, and still catches the move it never plays (sotf#36)', async () => {
    await build(
      {
        'src/rules/auction.ts': 'export const game = rules.world({ moves: { auctionOffItem, bidOnItem } });\n',
        'tests/support/world.ts': `export function launch() {
  return {
    async run(command: string, seat: number, picks = {}) {
      return world.play(seat, command, picks);
    },
  };
}
`,
        'tests/auction.test.ts': `import { it } from 'vitest';
it('claim 1 and 2', async () => {
  await world.run('auctionOffItem', 1, {});
  bidAuction(almanac, reader, 5);
});
`,
      },
      '| tests/auction.test.ts | 1, 2 | yes |\n',
    );
    const result = await checkTestStep(project, 'auction');
    expect(result.verbs).toEqual(['auctionOffItem', 'bidOnItem']);
    expect(result.findings.map((f) => [f.kind, f.subject])).toEqual([['verb-not-dispatched', 'bidOnItem']]);
  });

  it('never attributes a verb another chunk committed while this one was under way', async () => {
    await build(
      {
        'src/rules/auction.ts': RULES,
        'tests/auction.test.ts': DISPATCHES_BOTH,
      },
      '| tests/auction.test.ts | 1, 2 | yes |\n',
    );
    await write(project, {
      'src/rules/bar.ts': 'export const game = rules.game({ moves: { talkToBartender } });\n',
    });
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'chunk-bar/step-build');
    const result = await checkTestStep(project, 'auction');
    expect(result.verbs).toEqual(['bid', 'pass']);
    expect(result.findings).toEqual([]);
  });

  it('counts only the @boardsmith/engine/stepped move this chunk added when it appends one to a moves line an earlier chunk wrote (#2059)', async () => {
    const head = "import { rulesFor } from '@boardsmith/engine/stepped';\ndeclare const rules: ReturnType<typeof rulesFor>;\nconst playCard = rules.move({}).apply(() => {});\n";
    await write(project, { 'src/rules/cards.ts': `${head}export const game = rules.game({ moves: { playCard } });\n` });
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'chunk-cards/step-build');
    await build(
      {
        'src/rules/cards.ts': `${head}const draw = rules.move({}).apply(() => {});\nexport const game = rules.game({ moves: { playCard, draw } });\n`,
        'tests/auction.test.ts': "import { it } from 'vitest';\nit('claim 1 and 2', () => { played.play(1, 'draw'); });\n",
      },
      '| tests/auction.test.ts | 1, 2 | yes |\n',
    );
    expect((await checkTestStep(project, 'auction')).verbs).toEqual(['draw']);
  });

  it('counts only the move this chunk added when the moves are imported, or a new name is given to an existing move (#2059)', async () => {
    await write(project, {
      'src/rules/moves.ts': "import { rulesFor } from '@boardsmith/engine/stepped';\ndeclare const rules: ReturnType<typeof rulesFor>;\nexport const playCard = rules.move({}).apply(() => {});\nexport const draw = rules.move({}).apply(() => {});\n",
      'src/rules/schema.ts': "import { rulesFor } from '@boardsmith/engine/stepped';\ndeclare const schema: Parameters<typeof rulesFor>[0];\nexport const rules = rulesFor(schema);\n",
      'src/rules/cards.ts': "import { rules } from './schema.js';\nimport { playCard } from './moves.js';\nexport const game = rules.game({ moves: { playCard } });\n",
    });
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'chunk-cards/step-build');
    await build(
      {
        'src/rules/cards.ts': "import { rules } from './schema.js';\nimport { playCard, draw } from './moves.js';\nexport const game = rules.game({ moves: { playCard, draw, discard: playCard } });\n",
        'tests/auction.test.ts': "import { it } from 'vitest';\nit('claim 1 and 2', () => { played.play(1, 'draw'); played.play(1, 'discard'); });\n",
      },
      '| tests/auction.test.ts | 1, 2 | yes |\n',
    );
    expect((await checkTestStep(project, 'auction')).verbs.sort()).toEqual(['discard', 'draw']);
  });

  it('lets a later commit of the chunk fix moves the verbs check could not read in an earlier one (#2059)', async () => {
    await build(
      {
        'src/rules/moves.ts': "import { rulesFor } from '@boardsmith/engine/stepped';\ndeclare const rules: ReturnType<typeof rulesFor>;\nexport const moves = { draw: rules.move({}).apply(() => {}) };\n",
        'src/rules/cards.ts': "import { rulesFor } from '@boardsmith/engine/stepped';\nimport { moves } from './moves.js';\ndeclare const rules: ReturnType<typeof rulesFor>;\nexport const game = rules.game({ moves });\n",
        'tests/auction.test.ts': "import { it } from 'vitest';\nit('claim 1 and 2', () => { played.play(1, 'draw'); });\n",
      },
      '| tests/auction.test.ts | 1, 2 | yes |\n',
    );
    await write(project, {
      'src/rules/cards.ts': "import { rulesFor } from '@boardsmith/engine/stepped';\nimport { moves } from './moves.js';\ndeclare const rules: ReturnType<typeof rulesFor>;\nexport const game = rules.game({ moves: { draw: moves.draw } });\n",
    });
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'chunk-auction/step-build');
    expect((await checkTestStep(project, 'auction')).verbs).toEqual(['draw']);
  });

  it('does not count moves an earlier chunk added as new when a chunk commit leaves the moves unreadable for a while (#2059)', async () => {
    const head = "import { rulesFor } from '@boardsmith/engine/stepped';\nimport { moves } from './moves.js';\ndeclare const schema: Parameters<typeof rulesFor>[0];\nconst rules = rulesFor(schema);\n";
    await write(project, {
      'src/rules/moves.ts': "export const moves = {};\n",
      'src/rules/cards.ts': `${head}const playCard = rules.move({}).apply(() => {});\nexport const game = rules.game({ moves: { playCard } });\n`,
    });
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'chunk-cards/step-build');
    await build({ 'src/rules/cards.ts': `${head}export const game = rules.game({ moves });\n` }, '| tests/auction.test.ts | 1, 2 | yes |\n');
    await write(project, {
      'src/rules/cards.ts': `${head}const playCard = rules.move({}).apply(() => {});\nconst draw = rules.move({}).apply(() => {});\nexport const game = rules.game({ moves: { playCard, draw } });\n`,
      'tests/auction.test.ts': "import { it } from 'vitest';\nit('claim 1 and 2', () => { played.play(1, 'draw'); });\n",
    });
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'chunk-auction/step-build');
    expect((await checkTestStep(project, 'auction')).verbs).toEqual(['draw']);
  });

  it('never demands a dispatch for a verb an earlier chunk added', async () => {
    await build(
      {
        'src/rules/auction.ts': RULES,
        'tests/auction.test.ts': DISPATCHES_BOTH,
      },
      '| tests/auction.test.ts | 1, 2 | yes |\n',
    );
    expect((await checkTestStep(project, 'auction')).verbs).not.toContain('start');
  });

  it('reports a manifest claim with no test, a missing file, an uncovered claim and an unobserved RED', async () => {
    await build(
      {
        'src/rules/auction.ts': 'export const x = 1;\n',
        'tests/auction.test.ts': `import { it } from 'vitest';
it('claim 1 — only in a skipped test', () => {});
it.skip('claim 2', () => {});
`,
      },
      '| tests/auction.test.ts | 2 | pending |\n| tests/gone.test.ts | 7 | yes |\n',
    );
    const findings = (await checkTestStep(project, 'auction')).findings;
    expect(findings[0].detail).toMatch(/before the change that makes them pass[^]*build or repair/);
    const kinds = findings.map((f) => `${f.kind} ${f.subject}`);
    expect(kinds).toEqual([
      'red-not-observed tests/auction.test.ts',
      'claim-test-missing claim 2 in tests/auction.test.ts',
      'test-file-missing tests/gone.test.ts',
      'claim-not-live claim 7 in tests/gone.test.ts',
      'claim-uncovered claim 1',
    ]);
  });

  it('never demands a test for a claim a later claim supersedes', async () => {
    await write(project, {
      'design/chunks/auction/CHUNK.md': chunkMd(
        '| tests/auction.test.ts | 2 | yes |\n',
        '1. a bid must beat the high bid\n2. Supersedes claim 1 per redteam objection: a bid must beat it by 10\n',
      ),
      'tests/auction.test.ts': "import { it } from 'vitest';\nit('claim 2', () => {});\n",
    });
    expect((await checkTestStep(project, 'auction')).findings).toEqual([]);
  });

  // No code mutant can fail a source scan, so a guard file in the manifest would always fail the mutation check (#443).
  const GUARD = `import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
it('no bare <img>', () => { expect(readFileSync('src/ui/Board.vue', 'utf-8')).not.toContain('<img'); });
`;

  it('reports a guard file listed in the Spec Manifest, and says to take the row out (#443)', async () => {
    await build(
      { 'src/rules/auction.ts': RULES, 'tests/auction.test.ts': DISPATCHES_BOTH, 'tests/guards/a11y-floor.test.ts': GUARD },
      '| tests/auction.test.ts | 1, 2 | yes |\n| tests/guards/a11y-floor.test.ts | a11y | yes |\n',
    );
    const findings = (await checkTestStep(project, 'auction')).findings;
    expect(findings.map((f) => `${f.kind} ${f.subject}`)).toEqual(['guard-in-manifest tests/guards/a11y-floor.test.ts']);
    expect(findings[0].detail).toMatch(/Remove the row/);
    expect(findings[0].detail).toContain('build/spec.md');
  });

  // The mutation check's plain vitest run never collects a sim, so a sim row would cover claims with a test nothing runs.
  it('reports a sim listed in the Spec Manifest, and says to take the row out (#1497)', async () => {
    await build(
      { 'src/rules/auction.ts': RULES, 'tests/auction.test.ts': DISPATCHES_BOTH, 'tests/auction.sim.test.ts': DISPATCHES_BOTH },
      '| tests/auction.test.ts | 1, 2 | yes |\n| tests/auction.sim.test.ts | 1, 2 | yes |\n',
    );
    const findings = (await checkTestStep(project, 'auction')).findings;
    expect(findings.map((f) => `${f.kind} ${f.subject}`)).toEqual(['sim-in-manifest tests/auction.sim.test.ts']);
    expect(findings[0].detail).toMatch(/boardsmith test --sims[^]*Remove the row/);
  });

  it.skipIf(!existsSync(process.cwd().toUpperCase()))('reports a guard file the Spec Manifest names in other letter case (#1053)', async () => {
    await build(
      { 'src/rules/auction.ts': RULES, 'tests/auction.test.ts': DISPATCHES_BOTH, 'tests/guards/a11y-floor.test.ts': GUARD },
      '| tests/auction.test.ts | 1, 2 | yes |\n| TESTS/Guards/a11y-floor.test.ts | a11y | yes |\n',
    );
    const findings = (await checkTestStep(project, 'auction')).findings;
    expect(findings.map((f) => `${f.kind} ${f.subject}`)).toEqual(['guard-in-manifest TESTS/Guards/a11y-floor.test.ts']);
  });

  it('accepts a guard file the chunk wrote that the Spec Manifest does not list (#443)', async () => {
    const manifestFiles = await passingManifestFiles(
      { 'src/rules/auction.ts': RULES, 'tests/auction.test.ts': DISPATCHES_BOTH, 'tests/guards/a11y-floor.test.ts': GUARD },
      '| tests/auction.test.ts | 1, 2 | yes |\n',
    );
    expect(manifestFiles).toEqual(['tests/auction.test.ts']);
  });

  async function passingManifestFiles(files: Record<string, string>, rows: string): Promise<string[]> {
    await build(files, rows);
    const result = await checkTestStep(project, 'auction');
    expect(result.findings).toEqual([]);
    return result.testFiles.map((f) => f.path);
  }

  it.each([
    ['imports a component', `import Bid from '../../src/ui/Bid.vue';\nit('x', () => { expect(Bid).toBeTruthy(); });\n`, 1],
    ['mounts with @vue/test-utils', `import { mount } from '@vue/test-utils';\nit('x', () => { mount({}); });\n`, 1],
    ['uses @boardsmith/engine/stepped/testing', `import { table } from '@boardsmith/engine/stepped/testing';\nit('x', () => { table(); });\n`, 1],
    ['plays a move', `import { it } from 'vitest';\nit('x', () => {\n  table.play(1, 'bid');\n});\n`, 3],
  ])('reports a guard the chunk wrote that %s, and says where the test belongs (#443)', async (_what, guard, line) => {
    const findings = await findingsFor({ 'src/rules/auction.ts': RULES, 'tests/guards/a11y-floor.test.ts': guard });
    expect(findings.map((f) => [f.kind, f.subject])).toEqual([['guard-runs-code', `tests/guards/a11y-floor.test.ts:${line}`]]);
    expect(findings[0].detail).toMatch(/scans only/);
    expect(findings[0].detail).toContain('Spec Manifest');
  });

  it('accepts a guard that reads components as text, including a ?raw import (#443)', async () => {
    const findings = await findingsFor({
      'src/rules/auction.ts': RULES,
      'tests/guards/a11y-floor.test.ts': `import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import bidSource from '../../src/ui/Bid.vue?raw';
it('no colour literals', () => { expect(readFileSync('src/ui/Bid.vue', 'utf-8') + bidSource).not.toMatch(/#[0-9a-f]{6}/i); });
`,
    });
    expect(findings).toEqual([]);
  });

  const THEME = `export type Scheme = 'dark' | 'light';
export const PALETTE = { dark: { text: '#eeeeee', surface: '#111111' }, light: { text: '#111111', surface: '#ffffff' } } as const;
const ACCENT = '#ffcc00';
export { ACCENT as ACCENT_COLOR };
export function hexToRgb(hex: string): number[] { return [parseInt(hex.slice(1, 3), 16)]; }
`;

  it.each([
    ['calls a rules function', `import { it } from 'vitest';\nimport { resolveBid } from '../../src/rules/auction';\nit('x', () => { resolveBid(); });\n`, 2, 'src/rules/auction.ts'],
    ['imports a module for its side effects', `import '../../src/rules/auction.js';\n`, 1, 'src/rules/auction.ts'],
    ['loads a game module dynamically', `import { it } from 'vitest';\nit('x', async () => {\n  await import('../../src/rules/auction');\n});\n`, 3, 'src/rules/auction.ts'],
    ['calls a function from the theme module', `import { hexToRgb } from '../../src/ui/theme';\nhexToRgb('#ffffff');\n`, 1, 'src/ui/theme.ts'],
    ['imports the whole theme module', `import * as theme from '../../src/ui/theme';\nvoid theme;\n`, 1, 'src/ui/theme.ts'],
    ['imports a support file that imports the game', `import { helper } from '../support/game';\nhelper();\n`, 1, 'src/rules/auction.ts'],
    ['loads a game module through vi.importActual', `import { vi } from 'vitest';\nawait vi.importActual('../../src/rules/auction');\n`, 2, 'src/rules/auction.ts'],
    ['loads a game module with require', `const auction = require('../../src/rules/auction');\nvoid auction;\n`, 1, 'src/rules/auction.ts'],
    ['loads a game module through a template literal', 'await import(`../../src/rules/auction`);\n', 1, 'src/rules/auction.ts'],
    ['automocks a game module with vi.mock and no factory', `import { vi } from 'vitest';\nvi.mock('../../src/rules/auction');\n`, 2, 'src/rules/auction.ts'],
    ['spies on a game module with vi.mock and an options object', `import { vi } from 'vitest';\nvi.mock('../../src/rules/auction', { spy: true });\n`, 2, 'src/rules/auction.ts'],
    ['loads a game module by a computed path', "const name = 'auction';\nawait import(`../../src/rules/${name}`);\n", 2, 'src/rules/'],
    ['loads every rules module with an eager import.meta.glob (#841)', `const rules = import.meta.glob('../../src/rules/*.ts', { eager: true });\nvoid rules;\n`, 1, 'src/rules/*.ts'],
    ['makes importers with a lazy import.meta.glob (#841)', `const rules = import.meta.glob(['../../src/rules/*.ts', '!../../src/rules/x.ts']);\nvoid rules;\n`, 1, 'src/rules/*.ts'],
    ['globs the game with options this check cannot read (#841)', `const OPTS = { query: '?raw' };\nconst rules = import.meta.glob('../../src/rules/*.ts', OPTS);\nvoid rules;\n`, 2, 'options this check cannot read'],
    ['globs from the tests folder with a wildcard (#841)', `const g = import.meta.glob("../**/*.ts", { eager: true });\nvoid g;\n`, 1, '../**/*.ts'],
    ['globs src and tests with a brace set (#841)', `const g = import.meta.glob("../../{src,tests}/**/*.ts", { eager: true });\nvoid g;\n`, 1, '../../{src,tests}/**/*.ts'],
    ['globs with a wildcard folder before rules (#841)', `const g = import.meta.glob("../../*/rules/*.ts", { eager: true });\nvoid g;\n`, 1, '../../*/rules/*.ts'],
    ['globs the whole project from its root (#841)', `const g = import.meta.glob("/**/*.ts", { eager: true });\nvoid g;\n`, 1, '/**/*.ts'],
    ['globs relative to a base option (#841)', `const g = import.meta.glob("./rules/*.ts", { base: "../../src", eager: true });\nvoid g;\n`, 1, 'without `base`'],
    ['globs support files under tests (#841)', `const g = import.meta.glob("../support/*.ts", { eager: true });\nvoid g;\n`, 1, '../support/*.ts'],
    ['globs with a query that is not only raw (#841)', `const g = import.meta.glob("../../src/rules/*.ts", { query: "?raw&x", eager: true });\nvoid g;\n`, 1, 'src/rules/*.ts'],
    ['globs with a url query (#841)', `const g = import.meta.glob("../../src/rules/*.ts", { query: "?url", eager: true });\nvoid g;\n`, 1, 'src/rules/*.ts'],
    ['globs with a raw query a later duplicate key overrides (#841)', `const g = import.meta.glob("../../src/rules/*.ts", { 'query': '?raw', query: '?url' });\nvoid g;\n`, 1, 'src/rules/*.ts'],
    ['globs with a computed option key (#841)', `const g = import.meta.glob("../../src/rules/*.ts", { ['query']: '?raw' });\nvoid g;\n`, 1, 'options this check cannot read'],
    ['globs through a wildcard folder and back up into src/ (#841)', `const g = import.meta.glob("../../docs/*/../../src/x.ts", { eager: true });\nvoid g;\n`, 1, '../../docs/*/../../src/x.ts'],
    ['globs through ** and back up into src/ (#841)', `const g = import.meta.glob("../../docs/**/../../src/a.ts", { eager: true });\nvoid g;\n`, 1, '../../docs/**/../../src/a.ts'],
    ['globs with a brace set that climbs into src/ (#841)', `const g = import.meta.glob("../../docs/{../src,x}/*.ts", { eager: true });\nvoid g;\n`, 1, '../../docs/{../src,x}/*.ts'],
    ['globs with an extglob that climbs into src/ (#841)', `const g = import.meta.glob("../../docs/@(x|../src)/*.ts", { eager: true });\nvoid g;\n`, 1, '../../docs/@(x|../src)/*.ts'],
    ['globs from above the project back into it (#841)', `const g = import.meta.glob("../../../*/src/x.ts", { eager: true });\nvoid g;\n`, 1, '../../../*/src/x.ts'],
    ['globs src/ from the root with a doubled slash (#841)', `const g = import.meta.glob("//src/rules/*.ts", { eager: true });\nvoid g;\n`, 1, '//src/rules/*.ts'],
    ['globs src/ from the root with a tripled slash (#841)', `const g = import.meta.glob("///src/rules/*.ts", { eager: true });\nvoid g;\n`, 1, '///src/rules/*.ts'],
    ['globs with a brace set holding a ) that climbs into src/ (#841)', `const g = import.meta.glob("../../docs/{x),../src}/rules/*.ts", { eager: true });\nvoid g;\n`, 1, '../../docs/{x),../src}/rules/*.ts'],
    ['globs src/ spelled in upper case, which a case-insensitive disk matches (#841)', `const g = import.meta.glob("../../SRC/rules/*.ts", { eager: true });\nvoid g;\n`, 1, '../../SRC/rules/*.ts'],
    ['globs src/ spelled with a long s, which a case-insensitive disk folds to s (#841)', `const g = import.meta.glob("../../ſrc/rules/*.ts", { eager: true });\nvoid g;\n`, 1, '../../ſrc/rules/*.ts'],
    ['imports src/ spelled in upper case, which a case-insensitive disk loads (#1053)', `import { bid } from '../../SRC/rules/auction';\nvoid bid;\n`, 1, 'SRC/rules/auction'],
    ['imports src/ spelled with a long s, which a case-insensitive disk folds to s (#1053)', `import { bid } from '../../ſrc/rules/auction';\nvoid bid;\n`, 1, 'ſrc/rules/auction'],
    ['globs with a pattern this check cannot read (#841)', `const PATTERN = '../../src/rules/*.ts';\nconst rules = import.meta.glob(PATTERN, { eager: true });\nvoid rules;\n`, 2, 'a pattern this check cannot read'],
  ])('reports a guard that %s from the game\'s src/ (#485)', async (_what, guard, line, module) => {
    const findings = await findingsFor({
      'src/rules/auction.ts': RULES,
      'src/ui/theme.ts': THEME,
      'tests/support/game.ts': `import { game } from '../../src/rules/auction.js';\nexport const helper = () => game;\n`,
      'tests/guards/a11y-floor.test.ts': guard,
    });
    expect(findings.map((f) => [f.kind, f.subject])).toEqual([['guard-runs-code', `tests/guards/a11y-floor.test.ts:${line}`]]);
    expect(findings[0].detail).toContain(module);
  });

  it('accepts a guard that globs the game as raw text with import.meta.glob (#841)', async () => {
    const findings = await findingsFor({
      'src/rules/auction.ts': RULES,
      'tests/guards/a11y-floor.test.ts': `const a = import.meta.glob('../../src/ui/**/*.vue', { query: '?raw', import: 'default', eager: true });
const b = import.meta.glob(['../../src/rules/*.ts'], { as: 'raw', eager: true });
const c = import.meta.glob('../../src/rules/*.ts', { 'query': '?raw', eager: true });
void a; void b; void c;
`,
    });
    expect(findings).toEqual([]);
  });

  it('accepts a glob whose only pattern reaching src/ is a ! exclusion (#841)', async () => {
    const findings = await findingsFor({
      'src/rules/auction.ts': RULES,
      'tests/guards/a11y-floor.test.ts': `const g = import.meta.glob(['../../docs/*.md', '!../../src/**/*.ts'], { eager: true });\nvoid g;\n`,
    });
    expect(findings).toEqual([]);
  });

  it('accepts a guard that mocks a game module with a factory, which never loads the real one (#485)', async () => {
    const findings = await findingsFor({
      'src/rules/auction.ts': RULES,
      'tests/guards/a11y-floor.test.ts': `import { vi } from 'vitest';\nvi.mock('../../src/rules/auction', () => ({ bid: 1 }));\n`,
    });
    expect(findings).toEqual([]);
  });

  it('accepts a guard that imports literal theme constants and types from the game\'s src/ui (#485)', async () => {
    const findings = await findingsFor({
      'src/rules/auction.ts': RULES,
      'src/ui/theme.ts': THEME,
      'tests/guards/a11y-floor.test.ts': `import { it, expect } from 'vitest';
import { PALETTE, ACCENT_COLOR, type Scheme } from '../../src/ui/theme.js';
import type { bid } from '../../src/rules/auction';
const scheme: Scheme = 'dark';
it('contrast', () => { expect(PALETTE[scheme].text).not.toBe(ACCENT_COLOR); });
`,
    });
    expect(findings).toEqual([]);
  });

  it('reports a guard that imports literal theme constants from SRC/ui, in other letter case (#1053)', () => {
    const scripts = new Map([['src/ui/theme.ts', THEME], ['SRC/ui/theme.ts', THEME]]);
    const context = { text: (path: string) => scripts.get(path), wrappers: NO_DISPATCH_WRAPPERS };
    const run = (from: string) => findCodeRun(`import { PALETTE } from '${from}';\nvoid PALETTE;\n`, 'tests/guards/a.test.ts', context);
    expect(run('../../src/ui/theme.js')).toBeUndefined();
    expect(run('../../SRC/ui/theme.js')).toEqual({ line: 1, what: "imports SRC/ui/theme.ts from the game's src/" });
  });

  it.each([
    ['outside src/ui', 'src/rules/colours.ts', `export const INK = '#000000';\n`],
    ['whose module runs code when it loads', 'src/ui/colours.ts', `import { register } from './registry';\nexport const INK = '#000000';\nregister(INK);\n`],
    ['that is computed rather than written out', 'src/ui/colours.ts', `export const INK = ['#00', '0000'].join('');\n`],
    ['behind a getter', 'src/ui/colours.ts', `export const INK = { get value() { return '#000000'; } };\n`],
    ['behind a method', 'src/ui/colours.ts', `export const INK = { value() { return '#000000'; } };\n`],
    ['re-exported from another module', 'src/ui/colours.ts', `export { INK } from './palette';\n`],
    ['that is an overloaded function', 'src/ui/colours.ts', `export function INK(): string;\nexport function INK(x?: string): string { return x ?? '#000000'; }\n`],
    ['that is a function sharing its name with a type', 'src/ui/colours.ts', `export type INK = string;\nexport function INK(): string { return '#000000'; }\n`],
    ['that is an arrow sharing its name with an interface', 'src/ui/colours.ts', `export interface INK { value: string }\nexport const INK = () => '#000000';\n`],
  ])('reports a guard that imports a constant %s (#485)', async (_what, path, module) => {
    const specifier = `../../${path.replace(/\.ts$/, '')}`;
    const findings = await findingsFor({
      'src/rules/auction.ts': RULES,
      [path]: module,
      'tests/guards/a11y-floor.test.ts': `import { INK } from '${specifier}';\nvoid INK;\n`,
    });
    expect(findings.map((f) => [f.kind, f.subject])).toEqual([['guard-runs-code', 'tests/guards/a11y-floor.test.ts:1']]);
  });

  it('leaves alone a guard that runs code when the chunk did not touch it (#443)', async () => {
    await write(project, { 'tests/guards/old.test.ts': `import { mount } from '@vue/test-utils';\n` });
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'chunk-setup/step-close');
    expect(await findingsFor({ 'src/rules/auction.ts': RULES })).toEqual([]);
  });

  const RUNS_GAME = `import { it, expect } from 'vitest';
import { game } from '../src/rules/auction';
it('regression: the game is defined', () => { expect(game).toBeTruthy(); });
`;

  it.each([
    ['imports a game module', 'tests/regression.test.ts', RUNS_GAME, 2],
    ['builds a game with @boardsmith/engine/stepped/testing', 'tests/state-budget.test.ts', `import { table } from '@boardsmith/engine/stepped/testing';\ntable();\n`, 1],
    ['plays a move', 'tests/edge/bids.test.ts', `import { it } from 'vitest';\nit('x', () => { table.play(1, 'bid'); });\n`, 2],
    ['imports a support file that imports the game', 'tests/budget.test.ts', `import { helper } from './support/game';\nhelper();\n`, 1],
  ])('reports a new test file the chunk wrote outside the Spec Manifest that %s (#485)', async (_what, path, text, line) => {
    const findings = await findingsFor({
      'src/rules/auction.ts': RULES,
      'tests/support/game.ts': `import { game } from '../../src/rules/auction.js';\nexport const helper = () => game;\n`,
      [path]: text,
    });
    expect(findings.map((f) => [f.kind, f.subject])).toEqual([['test-not-in-manifest', path]]);
    expect(findings[0].detail).toContain(`line ${line}`);
    expect(findings[0].detail).toMatch(/Spec Manifest row[^]*mutation/);
    expect(findings[0].detail).toContain('build/spec.md');
  });

  it('reports a new test file outside the manifest that is not committed yet (#485)', async () => {
    await build({ 'src/rules/auction.ts': RULES, 'tests/auction.test.ts': DISPATCHES_BOTH }, '| tests/auction.test.ts | 1, 2 | yes |\n');
    await write(project, { 'tests/regression.test.ts': RUNS_GAME });
    const findings = (await checkTestStep(project, 'auction')).findings;
    expect(findings.map((f) => [f.kind, f.subject])).toEqual([['test-not-in-manifest', 'tests/regression.test.ts']]);
  });

  it('reports a new test file outside the manifest that is staged but not committed (#485)', async () => {
    await build({ 'src/rules/auction.ts': RULES, 'tests/auction.test.ts': DISPATCHES_BOTH }, '| tests/auction.test.ts | 1, 2 | yes |\n');
    await write(project, { 'tests/regression.test.ts': RUNS_GAME });
    git(project, 'add', 'tests/regression.test.ts');
    const findings = (await checkTestStep(project, 'auction')).findings;
    expect(findings.map((f) => [f.kind, f.subject])).toEqual([['test-not-in-manifest', 'tests/regression.test.ts']]);
  });

  // Git's rename detection would report a moved or rewritten file as renamed, not added by this chunk (#485).
  describe('a test file the chunk moved or replaced counts as new (#485)', () => {
    beforeEach(async () => {
      await write(project, { 'tests/old.test.ts': RUNS_GAME });
      git(project, 'add', '-A');
      git(project, 'commit', '-q', '-m', 'chunk-setup/step-close');
      await build({ 'src/rules/auction.ts': RULES, 'tests/auction.test.ts': DISPATCHES_BOTH }, '| tests/auction.test.ts | 1, 2 | yes |\n');
    });

    const unlisted = async () =>
      (await checkTestStep(project, 'auction')).findings.map((f) => [f.kind, f.subject]);

    it('reports an earlier test file the chunk moved in one of its commits', async () => {
      git(project, 'mv', 'tests/old.test.ts', 'tests/moved.test.ts');
      git(project, 'commit', '-q', '-m', 'chunk-auction/step-build');
      expect(await unlisted()).toEqual([['test-not-in-manifest', 'tests/moved.test.ts']]);
    });

    it('reports the same move staged and not committed', async () => {
      git(project, 'mv', 'tests/old.test.ts', 'tests/moved.test.ts');
      expect(await unlisted()).toEqual([['test-not-in-manifest', 'tests/moved.test.ts']]);
    });

    it('reports a new file much like an earlier one the chunk deleted', async () => {
      git(project, 'rm', '-q', 'tests/old.test.ts');
      await write(project, { 'tests/similar.test.ts': `${RUNS_GAME}// moved here\n` });
      git(project, 'add', '-A');
      git(project, 'commit', '-q', '-m', 'chunk-auction/step-build');
      expect(await unlisted()).toEqual([['test-not-in-manifest', 'tests/similar.test.ts']]);
    });
  });

  // vitest collects a test file anywhere in the project, so a new test under src/ is held to the same rule (#485).
  it('reports a new game-running test file the chunk wrote under src/', async () => {
    const findings = await findingsFor({
      'src/rules/auction.ts': RULES,
      'src/rules/auction-extra.test.ts': `import { it } from 'vitest';\nimport { bid } from './auction';\nit('x', () => { void bid; });\n`,
    });
    expect(findings.map((f) => [f.kind, f.subject])).toEqual([['test-not-in-manifest', 'src/rules/auction-extra.test.ts']]);
  });

  it('accepts a measurement harness under the chunk\'s evidence/ and a test file vitest never collects (#485)', async () => {
    const findings = await findingsFor({
      'src/rules/auction.ts': RULES,
      'design/chunks/auction/evidence/budget.test.ts': `import { bid } from '../../../../src/rules/auction';\nvoid bid;\n`,
      'tests/browser/flow.spec.ts': `import { bid } from '../../src/rules/auction';\nvoid bid;\n`,
      'dist/auction.test.js': `import { bid } from '../src/rules/auction.js';\nvoid bid;\n`,
    });
    expect(findings).toEqual([]);
  });

  it('accepts a new sim, which only boardsmith test --sims runs (#1497)', async () => {
    const findings = await findingsFor({
      'src/rules/auction.ts': RULES,
      'tests/auction.sim.test.ts': `import { checkGame } from '@boardsmith/engine/stepped/testing';\nimport { game } from '../src/rules/auction';\nvoid checkGame(game, { maxStateBytes: 1 });\n`,
    });
    expect(findings).toEqual([]);
  });

  describe('an exempt chunk\'s none (regression) row (#485)', () => {
    const PIN = `import { it, expect } from 'vitest';\nimport { start } from '../src/rules/game';\nit('pins start', () => { expect(start).toBeTruthy(); });\n`;

    async function exemptChunk(rows: string, claims = '') {
      await write(project, { 'tests/pin.test.ts': PIN, 'design/chunks/auction/CHUNK.md': chunkMd(rows, claims) });
      git(project, 'add', '-A');
      git(project, 'commit', '-q', '-m', 'chunk-auction/step-build');
      return checkTestStep(project, 'auction');
    }

    it('hands it to the mutation check as a pin', async () => {
      const result = await exemptChunk('| exempt | refactor, no rules change | n/a |\n| tests/pin.test.ts | none (regression) | n/a |\n');
      expect(result.findings).toEqual([]);
      expect(result.testFiles.map((f) => [f.path, f.pin])).toEqual([['tests/pin.test.ts', true]]);
    });

    it.each(['pending', 'yes', ''])('accepts only n/a as its RED Observed, not "%s"', async (red) => {
      const result = await exemptChunk(`| exempt | refactor, no rules change | n/a |\n| tests/pin.test.ts | none (regression) | ${red} |\n`);
      expect(result.findings.map((f) => [f.kind, f.subject])).toEqual([['red-not-observed', 'tests/pin.test.ts']]);
      expect(result.findings[0].detail).toMatch(/set it to n\/a/);
    });

    it('still demands an observed red for a none (regression) row in a chunk that is not exempt', async () => {
      await write(project, { 'tests/auction.test.ts': DISPATCHES_BOTH });
      const result = await exemptChunk(
        '| tests/auction.test.ts | 1, 2 | yes |\n| tests/pin.test.ts | none (regression) | n/a |\n',
        '1. **Bid.** a\n2. **Pass.** b\n',
      );
      expect(result.findings.map((f) => [f.kind, f.subject])).toContainEqual(['red-not-observed', 'tests/pin.test.ts']);
    });

    it.each([
      ['marked anything but none (regression)', '| tests/pin.test.ts | none (budget) | n/a |'],
      ['that lists a claim', '| tests/pin.test.ts | 3 (regression) | n/a |'],
    ])('refuses an exempt chunk with a row %s', async (_what, row) => {
      await expect(exemptChunk(`| exempt | refactor | n/a |\n${row}\n`)).rejects.toThrow(/exempt but also lists tests\/pin\.test\.ts/);
    });
  });

  it('accepts a new test file listed as a row with no claims, and runs it in the mutation check (#485)', async () => {
    const manifestFiles = await passingManifestFiles(
      { 'src/rules/auction.ts': RULES, 'tests/auction.test.ts': DISPATCHES_BOTH, 'tests/regression.test.ts': RUNS_GAME },
      '| tests/auction.test.ts | 1, 2 | yes |\n| tests/regression.test.ts | none (regression) | yes |\n',
    );
    expect(manifestFiles).toEqual(['tests/auction.test.ts', 'tests/regression.test.ts']);
  });

  it('accepts the smoke test, generated example tests, a scan outside guards and a support file the chunk wrote (#485)', async () => {
    const findings = await findingsFor({
      'src/rules/auction.ts': RULES,
      'tests/browser/smoke.spec.ts': `import { bid } from '../../src/rules/auction';\nvoid bid;\n`,
      'tests/examples/auction.examples.test.ts': `import { table } from '@boardsmith/engine/stepped/testing';\ntable();\n`,
      'tests/scan.test.ts': `import { readFileSync } from 'node:fs';\nimport raw from '../src/rules/auction.ts?raw';\nreadFileSync('src/rules/auction.ts', 'utf-8') + raw;\n`,
      'tests/support/game.ts': `import { game } from '../../src/rules/auction.js';\nexport const helper = () => game;\n`,
    });
    expect(findings).toEqual([]);
  });

  it('accepts a game-running test file an earlier chunk wrote that this chunk edits (#485)', async () => {
    await write(project, { 'tests/old.test.ts': RUNS_GAME });
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'chunk-setup/step-close');
    const findings = await findingsFor({ 'src/rules/auction.ts': RULES, 'tests/old.test.ts': `${RUNS_GAME}// extended\n` });
    expect(findings).toEqual([]);
  });

  it.each([
    ['imports the game', 'tests/support/scan.ts', `import { game } from '../../src/rules/auction.js';\nexport const files = () => game;\n`, 'src/rules/auction.ts'],
    ['globs the game', 'tests/support/scan.ts', `export const files = import.meta.glob('../../src/rules/*.ts', { eager: true });\n`, 'src/rules/*.ts'],
    ['is loaded through another support file and imports the game', 'tests/support/deep.ts', `import { game } from '../../src/rules/auction.js';\nexport const deep = () => game;\n`, 'src/rules/auction.ts'],
  ])('reports an untouched guard whose support file the chunk changed so it %s (#1013)', async (_what, support, text, module) => {
    await write(project, {
      'tests/support/deep.ts': 'export const deep = () => 1;\n',
      'tests/support/scan.ts': `import { deep } from './deep';\nexport const files = () => deep();\n`,
      'tests/guards/a11y-floor.test.ts': `import { it } from 'vitest';\nimport { files } from '../support/scan';\nit('x', () => { files(); });\n`,
    });
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'chunk-setup/step-close');
    const findings = await findingsFor({ 'src/rules/auction.ts': RULES, [support]: text });
    expect(findings.map((f) => [f.kind, f.subject])).toEqual([['guard-runs-code', 'tests/guards/a11y-floor.test.ts:2']]);
    expect(findings[0].detail).toContain(module);
  });

  it("leaves alone a guard that calls node:path's join while a support helper named join dispatches (#1804)", async () => {
    const findings = await findingsFor({
      'src/rules/auction.ts': RULES,
      'tests/support/actions.ts': 'export const join = (game: G, name: string) => game.play(1, name);\n',
      'tests/guards/paths.test.ts': "import { join } from 'node:path';\njoin('a', 'b');\n",
    });
    expect(findings).toEqual([]);
  });

  it('follows support files that import each other without looping (#1013)', async () => {
    await write(project, {
      'tests/support/a.ts': `import { b } from './b';\nexport const a = () => b;\n`,
      'tests/support/b.ts': `import { a } from './a';\nexport const b = () => a;\n`,
      'tests/guards/a11y-floor.test.ts': `import { a } from '../support/a';\na();\n`,
    });
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'chunk-setup/step-close');
    const findings = await findingsFor({
      'src/rules/auction.ts': RULES,
      'tests/support/b.ts': `import { a } from './a';\nimport { bid } from '../../src/rules/auction.js';\nexport const b = () => [a, bid];\n`,
    });
    expect(findings.map((f) => [f.kind, f.subject])).toEqual([['guard-runs-code', 'tests/guards/a11y-floor.test.ts:1']]);
  });

  it('leaves alone an untouched guard whose support files the chunk did not change (#1013)', async () => {
    await write(project, {
      'tests/support/scan.ts': `import { start } from '../../src/rules/game.js';\nexport const files = () => start;\n`,
      'tests/support/other.ts': 'export const other = 1;\n',
      'tests/guards/a11y-floor.test.ts': `import { files } from '../support/scan';\nfiles();\n`,
    });
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'chunk-setup/step-close');
    const findings = await findingsFor({ 'src/rules/auction.ts': RULES, 'tests/support/other.ts': 'export const other = 2;\n' });
    expect(findings).toEqual([]);
  });

  it('reports an exemption row on a chunk that has claims, and an empty manifest', async () => {
    await build({}, '| exempt | restyle | n/a |\n');
    expect((await checkTestStep(project, 'auction')).findings.map((f) => f.kind)).toEqual([
      'exemption-with-claims',
    ]);
    await build({}, '');
    expect((await checkTestStep(project, 'auction')).findings.map((f) => f.kind)).toEqual([
      'spec-manifest-empty',
    ]);
  });

  async function findingsFor(files: Record<string, string>) {
    await build({ ...files, 'tests/auction.test.ts': DISPATCHES_BOTH }, '| tests/auction.test.ts | 1, 2 | yes |\n');
    return (await checkTestStep(project, 'auction')).findings;
  }

  it('reports an "unreachable" guard the chunk added, with a readable next step', async () => {
    const findings = await findingsFor({
      'src/rules/auction.ts': `${RULES}export function f(x: number) {
  if (x < 0) throw new Error('unreachable');
}
`,
    });
    expect(findings.map((f) => [f.kind, f.subject])).toEqual([['unreachable-guard', 'src/rules/auction.ts:3']]);
    expect(findings[0].detail).toMatch(/test that reaches it|what to do/);
  });

  it('reads a component the chunk changed, reporting an "unreachable" guard in its script at its line in the .vue file (#425)', async () => {
    const findings = await findingsFor({
      'src/rules/auction.ts': RULES,
      'src/ui/Bid.vue': `<template>
  <p>{{ label }}</p>
</template>

<script setup lang="ts">
const props = defineProps<{ amount: number }>();
if (props.amount < 0) throw new Error('unreachable');
const label = \`bid \${props.amount}\`;
</script>
`,
    });
    expect(findings.map((f) => [f.kind, f.subject])).toEqual([['unreachable-guard', 'src/ui/Bid.vue:7']]);
  });

  it('counts uncommitted and untracked implementation as the chunk\'s own', async () => {
    await write(project, {
      'src/rules/auction.ts': RULES,
      'tests/auction.test.ts': `import { it } from 'vitest';
it('claim 1 and 2', () => { table.play(1, 'bid'); });
`,
      'design/chunks/auction/CHUNK.md': AUCTION_CHUNK('| tests/auction.test.ts | 1, 2 | yes |\n'),
    });
    const result = await checkTestStep(project, 'auction');
    expect(result.findings.map((f) => [f.kind, f.subject])).toEqual([['verb-not-dispatched', 'pass']]);
  });

  it('refuses a chunk with no step commit, saying how to commit one', async () => {
    await write(project, { 'design/chunks/other/CHUNK.md': AUCTION_CHUNK('') });
    await expect(checkTestStep(project, 'other')).rejects.toThrow(/chunk-other\/step-/);
  });
});

describe('checkTestStep in a game nested inside a larger repository (#846)', () => {
  it('reads the chunk\'s files by game-relative path, the same as a game at the repo root', async () => {
    const repo = join(tempTree('bs-test-step-nested-'), 'repo');
    const project = join(repo, 'games', 'auction-game');
    await fs.mkdir(project, { recursive: true });
    git(repo, 'init', '-q');
    git(repo, 'config', 'user.email', 't@example.com');
    git(repo, 'config', 'user.name', 'T');
    await write(project, { 'src/rules/game.ts': 'export const game = rules.game({ moves: { start } });\n' });
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'chunk-setup/step-close');
    await write(project, {
      'src/rules/auction.ts': 'export const game = rules.game({ moves: { bid, pass } });\n',
      'tests/auction.test.ts': `import { it } from 'vitest';
it('claim 1 and 2', () => { table.play(1, 'bid'); table.play(1, 'pass'); });
`,
      'design/chunks/auction/CHUNK.md': AUCTION_CHUNK('| tests/auction.test.ts | 1, 2 | yes |\n'),
    });
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'chunk-auction/step-build');

    const result = await checkTestStep(project, 'auction');
    expect([...result.added.keys()]).toEqual(['src/rules/auction.ts']);
    expect(result.verbs).toEqual(['bid', 'pass']);
    expect(result.findings).toEqual([]);
  });
});

describe('testStepCheckCommand', () => {
  let project: string;
  let printed: MockInstance<typeof console.log>;

  beforeEach(async () => {
    const tree = tempTree('bs-test-step-cmd-');
    project = join(tree, 'project');
    await write(project, {
      'vitest.config.ts': `import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['tests/**/*.test.ts'] } });
`,
      'src/rules/engine.ts': 'export const rules = { game: (config: object) => config };\n',
      '.gitignore': 'node_modules\n.boardsmith\n',
    });
    await fs.symlink(INSTALLED_MODULES, join(project, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    git(project, 'init', '-q');
    git(project, 'config', 'user.email', 't@example.com');
    git(project, 'config', 'user.name', 'T');
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'project start');
    await write(project, {
      'src/rules/auction.ts': `import { rules } from './engine';
export const game = rules.game({ moves: { bid: {} } });
export function resolveBid(high: number, offer: number): boolean {
  return offer > high;
}
`,
    });
    printed = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  async function runCommand(): Promise<TestStepCheckResult> {
    await testStepCheckCommand('auction', { project, json: true });
    return JSON.parse(String(printed.mock.calls.at(-1)?.[0])) as TestStepCheckResult;
  }

  async function commitTests(tests: string): Promise<void> {
    await write(project, {
      'tests/auction.test.ts': `import { it, expect } from 'vitest';
import { resolveBid } from '../src/rules/auction';
const table = {
  play: (_seat: number, _move: string, picks: { high: number; offer: number }) => resolveBid(picks.high, picks.offer),
};
${tests}`,
      'design/chunks/auction/CHUNK.md': AUCTION_CHUNK('| tests/auction.test.ts | 1, 2 | yes |\n'),
    });
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'chunk-auction/step-build');
  }

  it('passes, exit code untouched, when every test can fail and every move is played', async () => {
    await commitTests(`it('claim 1 — a higher offer wins', () => { expect(table.play(1, 'bid', { high: 3, offer: 4 })).toBe(true); });
it('claim 2 — an equal offer loses', () => { expect(table.play(1, 'bid', { high: 3, offer: 3 })).toBe(false); });
`);
    const result = await runCommand();
    expect(result.findings).toEqual([]);
    expect(result.mutation?.killed).toBeGreaterThan(0);
    expect(process.exitCode).toBeUndefined();
  }, 60_000);

  it('fails the step on a test no break of the code can make fail', async () => {
    await commitTests(`it('claim 1 — a higher offer wins', () => { expect(table.play(1, 'bid', { high: 3, offer: 4 })).toBe(true); });
it('claim 2 — tautology', () => { const high = 3; expect(high).toBe(3); });
`);
    const result = await runCommand();
    expect(result.findings.map((f) => f.kind)).toEqual(['claim-survives-mutation', 'test-survives-mutation']);
    expect(process.exitCode).toBe(1);
  }, 60_000);

  describe("an exempt chunk's none (regression) row (#485)", () => {
    async function exemptChunkPinning(pin: string): Promise<TestStepCheckResult> {
      git(project, 'add', '-A');
      git(project, 'commit', '-q', '-m', 'chunk-setup/step-close');
      await write(project, {
        'assets/board.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>\n',
        'tests/pin.test.ts': `import { it, expect } from 'vitest';\nimport { resolveBid } from '../src/rules/auction';\n${pin}`,
        'design/chunks/auction/CHUNK.md': chunkMd(
          '| exempt | asset swap only, no rules change | n/a |\n| tests/pin.test.ts | none (regression) | n/a |\n',
          '',
        ),
      });
      git(project, 'add', '-A');
      git(project, 'commit', '-q', '-m', 'chunk-auction/step-build');
      return runCommand();
    }

    it('passes a pin that a break of the earlier code it loads makes fail', async () => {
      const result = await exemptChunkPinning(
        "it('an equal offer still loses', () => { expect(resolveBid(3, 4)).toBe(true); expect(resolveBid(3, 3)).toBe(false); });\n",
      );
      expect(result.findings).toEqual([]);
      expect(result.mutation?.killed).toBeGreaterThan(0);
      expect(process.exitCode).toBeUndefined();
    }, 60_000);

    it('fails the step on a pin no break of that code can make fail', async () => {
      const result = await exemptChunkPinning("it('resolveBid runs', () => { resolveBid(3, 4); expect(typeof resolveBid).toBe('function'); });\n");
      expect(result.findings.map((f) => [f.kind, f.subject])).toEqual([['test-survives-mutation', 'tests/pin.test.ts > resolveBid runs']]);
      expect(result.mutation?.mutants).toBeGreaterThan(0);
      expect(process.exitCode).toBe(1);
    }, 60_000);
  });

  // Runs a 30-mutant sample twice: about a minute alone, past three minutes under full-suite load on Windows. A hang guard, not a budget.
  it('tries the same sample after a commit that changes only Markdown (#1938)', async () => {
    await write(project, {
      'src/rules/values.ts': Array.from({ length: 40 }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n',
    });
    await commitTests(`import * as values from '../src/rules/values';
it('claim 1 — a higher offer wins', () => { expect(table.play(1, 'bid', { high: 3, offer: 4 })).toBe(true); });
it('claim 2 — every value is there', () => { expect(Object.keys(values)).toHaveLength(40); });
`);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sampleTried = async () => {
      logged.mockClear();
      await testStepCheckCommand('auction', { project });
      return logged.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('mutant ') && !line.includes('follow-up'));
    };
    const before = await sampleTried();
    await write(project, { 'NOTES.md': 'A note.\n' });
    git(project, 'add', 'NOTES.md');
    git(project, 'commit', '-q', '-m', 'notes');
    expect(before).toHaveLength(30);
    expect(await sampleTried()).toEqual(before);
  }, 480_000);

  it('fails the step on a static finding without running any mutant', async () => {
    await commitTests(`it('claim 1 and claim 2', () => { expect(resolveBid(3, 4)).toBe(true); });
`);
    const result = await runCommand();
    expect(result.findings.map((f) => [f.kind, f.subject])).toEqual([['verb-not-dispatched', 'bid']]);
    expect(result.mutation).toBeUndefined();
    expect(process.exitCode).toBe(1);
  });
});

describe('test-step-check: an unreadable CHUNK.md (#1110)', () => {
  it('names the file rather than calling it missing', async () => {
    const project = tempTree('bs-test-step-unreadable-');
    const chunk = join(project, 'design', 'chunks', 'punch', 'CHUNK.md');
    await fs.mkdir(chunk, { recursive: true });
    await expect(checkTestStep(project, 'punch')).rejects.toThrow(`Could not read ${chunk} (EISDIR)`);
  });
});
