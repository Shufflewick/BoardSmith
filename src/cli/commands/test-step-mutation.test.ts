import { describe, it, expect, vi, onTestFinished } from 'vitest';
import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { compileTemplate, parse as parseSfc } from 'vue/compiler-sfc';
import {
  collectMutants,
  generateMutants,
  isAssertionFailure,
  orderFollowUps,
  orderPinSites,
  resolveVitest,
  runDiffMutationCheck,
  runMutationCheck,
  sampleChunkMutants,
  sampleMutants,
  spreadOrder,
  tryInTurn,
  writeRunConfig,
} from './test-step-mutation.js';
import { parseSource } from './test-step-ast.js';
import { decodeMappings } from './test-step-coverage.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { writeFakeTool } from '../lib/fake-tool.test-helper.js';
import { designProjectFixtures } from './design-project.test-helper.js';
import { INSTALLED_MODULES } from '../../testing/installed-modules.test-helper.js';
import { plantOtherRuns } from '../lib/command-build-dirs.test-helper.js';
import { fixtureSandbox, stubSandboxEnv, VITEST_PERMISSIONS } from '../../testing/fixture-sandbox.test-helper.js';

const lines = (...n: number[]) => new Set(n);

describe('generateMutants', () => {
  const source = `export function score(hand: number[], bonus: boolean): number {
  let total = 0;
  for (const card of hand) total = total + card;
  if (total > 21 && !bonus) return 0;
  record(total);
  return bonus ? total * 2 : total;
}
const LIMIT: 3 = 3;
`;

  it('makes one small change per mutant, only on the lines given, and each mutant still parses', () => {
    const mutants = generateMutants('src/score.ts', source, lines(2, 3, 4, 5, 6));
    expect(mutants.map((m) => `${m.line}: ${m.description}`)).toEqual([
      '2: 0 -> 1',
      '3: statement removed',
      '3: + -> -',
      '4: if condition negated',
      '4: && -> ||',
      '4: > -> >=',
      '4: 21 -> 22',
      '4: 21 -> 20',
      '4: removed !',
      '4: return value replaced with undefined',
      '4: 0 -> 1',
      '5: statement removed',
      '6: return value replaced with undefined',
      '6: condition negated',
      '6: * -> /',
      '6: 2 -> 3',
      '6: 2 -> 1',
    ]);
    for (const m of mutants) {
      expect(m.source).not.toBe(source);
      expect(() => parseSource(m.source)).not.toThrow();
    }
    expect(mutants.find((m) => m.description === '+ -> -')!.source).toContain('total = total - card');
  });

  it('moves a number both up and down, so a bound such as players.min can be caught from either side', () => {
    const players = 'export const players = { min: 2, max: 4, none: 0 };\n';
    expect(generateMutants('src/rules/index.ts', players, lines(1)).map((m) => m.description)).toEqual(['2 -> 3', '2 -> 1', '4 -> 5', '4 -> 3', '0 -> 1']);
  });

  it('never mutates a line it was not given, or a literal inside a type', () => {
    expect(generateMutants('src/score.ts', source, lines(1, 7, 8))).toEqual([
      expect.objectContaining({ line: 8, description: '3 -> 4' }),
      expect.objectContaining({ line: 8, description: '3 -> 2' }),
    ]);
    expect(generateMutants('src/score.ts', source, lines(8))[0].source).toContain('const LIMIT: 3 = 4;');
  });

  it("leaves a bot level's search size alone, since only a sim can tell one size from the next (#1941)", () => {
    const bot = `export const botStrategy = {
  levels: {
    medium: { iterations: 600 },
    hard: { iterations: 1200, playoutDepth: 2, timeout: 16000, 'parallel': 1 },
  },
  objectives: { lead: { weight: 3 } },
};
`;
    expect(generateMutants('src/rules/bot.ts', bot, lines(1, 2, 3, 4, 5, 6, 7)).map((m) => `${m.line}: ${m.description}`)).toEqual(['6: 3 -> 4', '6: 3 -> 2']);
  });

  it('leaves a search size alone when its value is an expression rather than a bare number (#1941)', () => {
    const bot = `export const botStrategy = {
  levels: {
    hard: { iterations: 600 as number, timeout: 4 * 1000, playoutDepth: -1 },
  } satisfies BotStrategy['levels'],
};
`;
    expect(generateMutants('src/rules/bot.ts', bot, lines(1, 2, 3, 4, 5, 6)).map((m) => `${m.line}: ${m.description}`)).toEqual(['3: * -> /']);
  });
});

describe('generateMutants on a single-file component (#425)', () => {
  const sfc = `<script setup lang="ts">
import { computed } from 'vue';
const props = defineProps<{ n: number }>();
const big = computed(() => props.n > 3);
</script>

<template>
  <p v-if="!big" :title="big ? 'big' : 'small'">{{ props.n + 1 }}</p>
  <Child :flag="true" @click="go(1)" v-for="i in [1, 2]" :key="i" />
</template>
`;

  it('mutates the script block and the template expressions, at their lines in the .vue file', () => {
    const mutants = generateMutants('src/ui/Count.vue', sfc, lines(1, 2, 3, 4, 5, 6, 7, 8, 9, 10));
    expect(mutants.map((m) => `${m.line}: ${m.description}`)).toEqual([
      '4: > -> >=',
      '4: 3 -> 4',
      '4: 3 -> 2',
      '8: removed !',
      '8: condition negated',
      '8: + -> -',
      '8: 1 -> 2',
      '8: 1 -> 0',
      '9: true -> false',
    ]);
    const change = (description: string) => mutants.find((m) => m.description === description)!.source;
    expect(change('> -> >=')).toBe(sfc.replace('props.n > 3', 'props.n >= 3'));
    expect(change('removed !')).toBe(sfc.replace('v-if="!big"', 'v-if="big"'));
    expect(change('condition negated')).toBe(sfc.replace(":title=\"big ?", ":title=\"!(big) ?"));
    expect(change('+ -> -')).toBe(sfc.replace('{{ props.n + 1 }}', '{{ props.n - 1 }}'));
    expect(change('true -> false')).toBe(sfc.replace(':flag="true"', ':flag="false"'));
  });

  it('leaves event handlers, loops and lines the chunk did not write alone', () => {
    // Line 9 holds a handler (`go(1)`) and a loop (`[1, 2]`): neither is a value a mutant can flip.
    expect(generateMutants('src/ui/Count.vue', sfc, lines(9)).map((m) => m.description)).toEqual(['true -> false']);
    expect(generateMutants('src/ui/Count.vue', sfc, lines(1, 2, 3, 5, 6, 7, 10))).toEqual([]);
  });

  it('mutates a plain <script> block too', () => {
    const plain = '<template><p>{{ label }}</p></template>\n<script lang="ts">\nexport const limit = 5;\n</script>\n';
    expect(generateMutants('src/ui/Plain.vue', plain, lines(3)).map((m) => `${m.line}: ${m.description}`)).toEqual([
      '3: 5 -> 6',
      '3: 5 -> 4',
    ]);
  });
});

describe('generateMutants on a template expression written with HTML entities (#2259)', () => {
  const component = (template: string) => `<template>\n  ${template}\n</template>\n`;
  const compiled = (source: string) => {
    const { descriptor, errors } = parseSfc(source);
    expect(errors).toEqual([]);
    const result = compileTemplate({ source: descriptor.template!.content, filename: 'Label.vue', id: 'label' });
    expect(result.errors).toEqual([]);
    return result.code;
  };
  const mutantsOf = (template: string) =>
    generateMutants('src/ui/Label.vue', component(template), lines(1, 2, 3, 4)).map((m) => ({ ...m, code: compiled(m.source) }));

  it.each([
    ['a double-quoted attribute', '<p :title="ok === &quot;x&quot; ? 1 : 0" />'],
    ['a single-quoted attribute', "<p :title='ok === &#34;x&#34; ? 1 : 0' />"],
    ['an interpolation', '<p>{{ ok === &quot;x&quot; ? 1 : 0 }}</p>'],
  ])('makes the right change in %s, and each mutant still compiles', (_, template) => {
    const mutants = mutantsOf(template);
    expect(mutants.map((m) => m.description)).toEqual(['condition negated', '=== -> !==', '1 -> 2', '1 -> 0', '0 -> 1']);
    const expected = ['!(_ctx.ok === "x") ? 1 : 0', '_ctx.ok !== "x" ? 1 : 0', '_ctx.ok === "x" ? 2 : 0', '_ctx.ok === "x" ? 0 : 0', '_ctx.ok === "x" ? 1 : 1'];
    mutants.forEach((m, i) => expect(m.code).toContain(expected[i]));
  });

  it('changes only the expression, and swaps an operator written with entities', () => {
    const [and] = mutantsOf('<p :title="a &amp;&amp; b">x &amp; y</p>');
    expect(and.description).toBe('&& -> ||');
    expect(and.code).toContain('_ctx.a || _ctx.b');
    expect(and.source).toContain('">x &amp; y</p>');
    const [or] = mutantsOf("<p :title='a || b === &#39;&amp;amp;&#39;' />");
    expect(or.code).toContain("_ctx.a && _ctx.b === '&amp;'");
  });

  it('keeps an unquoted attribute whole', () => {
    expect(mutantsOf('<p :title=a&gt;1 />').map((m) => m.code)).toEqual([
      expect.stringContaining('_ctx.a>=1'),
      expect.stringContaining('_ctx.a>2'),
      expect.stringContaining('_ctx.a>0'),
    ]);
    expect(mutantsOf('<p :title=a&#32;?&#32;1:0 />').find((m) => m.description === '1 -> 2')!.code).toContain('_ctx.a ? 2:0');
  });

  it('keeps an edit from making an entity in an expression that had none', () => {
    expect(mutantsOf('<p :title="ok&&!lt" />').find((m) => m.description === 'removed !')!.code).toContain('_ctx.ok&&_ctx.lt');
    expect(mutantsOf('<p>{{ ok||gt }}</p>')[0].code).toContain('_ctx.ok&&_ctx.gt');
  });

  it('places each mutant at its own line, at its column with the entities decoded', () => {
    const template = '<p :title="a === &quot;x&quot; ? 1 :\n b &amp;&amp; 7" />';
    const at = mutantsOf(template).map((m) => `${m.line}:${m.column} ${m.description}`);
    expect(at).toEqual(['2:13 condition negated', '2:13 === -> !==', '2:25 1 -> 2', '2:25 1 -> 0', '3:1 && -> ||', '3:6 7 -> 8', '3:6 7 -> 6']);
  });

  it.each([
    ['on one line', '<p :title="a === &quot;x&quot; || b > 1" />'],
    ['with an encoded newline, which starts no line in the file', '<p :title="a === &quot;x&quot; ||&#10;b > 1 || &#100;" />'],
  ])("gives a mutant the position Vue's source map gives its code, so coverage finds the tests that run it: %s", (_, template) => {
    const { descriptor } = parseSfc(component(template));
    const { map } = compileTemplate({ source: descriptor.template!.content, filename: 'Label.vue', id: 'label' });
    const mapped = decodeMappings(map!.mappings).flat().map(([, line, column]) => `${line + 1}:${column}`);
    const { line, column } = mutantsOf(template).find((m) => m.description === '> -> >=')!;
    expect(line).toBe(2);
    expect(mapped).toContain(`${line}:${column}`);
  });

  it('counts only the newlines of the file when an expression has both kinds', () => {
    const at = mutantsOf('<p :title="a &amp;&amp;&#10;b > 1 &amp;&amp;\n c > 2" />').filter((m) => m.description === '> -> >=');
    expect(at.map((m) => `${m.line}:${m.column}`)).toEqual(['2:18', '3:1']);
  });
});

describe('orderPinSites', () => {
  const mutantsOf = (file: string, count: number) => Array.from({ length: count }, (_, i) => ({ file, line: i + 1 }));
  const named = (mutants: Array<{ file: string; line: number }>) => mutants.map((m) => `${m.file}:${m.line}`);

  it('puts lower ranks first, alternating between the modules of a rank, and spreads each module', () => {
    const modules = [
      { path: 'src/shared.ts', rank: 2, mutants: mutantsOf('src/shared.ts', 2) },
      { path: 'src/b.ts', rank: 1, mutants: mutantsOf('src/b.ts', 3) },
      { path: 'src/a.ts', rank: 1, mutants: mutantsOf('src/a.ts', 2) },
    ];
    const ordered = orderPinSites(modules);
    expect(named(ordered)).toEqual(['src/a.ts:2', 'src/b.ts:2', 'src/a.ts:1', 'src/b.ts:1', 'src/b.ts:3', 'src/shared.ts:2', 'src/shared.ts:1']);
    expect(named(orderPinSites([...modules].reverse()))).toEqual(named(ordered));
  });

  it('spreads any first few of a module across its whole length', () => {
    expect(spreadOrder(0)).toEqual([]);
    expect(spreadOrder(10)).toEqual([5, 2, 8, 1, 4, 7, 9, 0, 3, 6]);
    for (const n of [1, 7, 211, 367]) expect([...spreadOrder(n)].sort((a, b) => a - b)).toEqual([...Array(n).keys()]);
  });
});

describe('orderFollowUps (#2202)', () => {
  const at = (line: number, rank: number, name = '') => ({ mutant: { file: 'src/a.ts', line, name }, rank });
  const order = (code: Array<ReturnType<typeof at>>, sampled: Array<ReturnType<typeof at>> = []) =>
    orderFollowUps([...code, ...sampled], new Set(sampled.map((r) => r.mutant))).map((m) => `${m.line}${m.name}`);

  it('tries one break of every line before a second of any, a sampled break counting as its line\'s first', () => {
    const ordered = order([at(1, 1, 'b'), at(1, 1, 'c'), at(2, 1, 'a'), at(2, 1, 'b'), at(3, 1, 'a')], [at(1, 1, 'a')]);
    expect([ordered.slice(0, 2).sort(), ordered.slice(2, 4).sort(), ordered.slice(4)]).toEqual([['2a', '3a'], ['1b', '2b'], ['1c']]);
  });

  it('spreads its first few over the whole length of the code of a rank', () => {
    const first = order(Array.from({ length: 30 }, (_, i) => at(i, 1))).slice(0, 10).map(Number);
    expect(Math.min(...first)).toBeLessThan(5);
    expect(Math.max(...first)).toBeGreaterThan(24);
  });

  it('gives every other try to the least shared code and the rest to the other ranks, the most shared first', () => {
    const own = Array.from({ length: 6 }, (_, i) => at(i, 1, ' own'));
    const shared = Array.from({ length: 9 }, (_, i) => at(10 + i, 2 + i));
    const first = order([...own, ...shared]).slice(0, 10);
    expect(first.filter((name) => name.endsWith(' own'))).toHaveLength(5);
    expect(first.filter((name) => !name.endsWith(' own'))).toEqual(['18', '17', '16', '15', '14']);
  });

  it('puts code run only at load last (#1942), its sampled breaks not counting against other code on the line', () => {
    expect(order([at(1, Infinity), at(2, 1, 'a'), at(2, 1, 'b')])).toEqual(['2a', '2b', '1']);
    expect(order([at(1, 1, 'a'), at(2, 1, 'a'), at(2, 1, 'b')], [at(1, Infinity, 'x'), at(1, Infinity, 'y')])[2]).toBe('2b');
  });
});

describe('tryInTurn', () => {
  const queuesOf = (count: number, length: number) =>
    new Map(Array.from({ length: count }, (_, q) => [`test ${q}`, Array.from({ length }, (_, i) => `test ${q} mutant ${i}`)] as const));

  it('gives every surviving test its own share of its queue, so many survivors do not crowd one out of the code it checks (#2010)', async () => {
    const queues = queuesOf(40, 15);
    const killed = new Set<string>();
    await tryInTurn(queues, { perQueue: 10 }, killed, async (mutant) => {
      const [, test, index] = mutant.match(/^(test \d+) mutant (\d+)$/)!;
      if (Number(index) === 9) killed.add(test);
    });
    expect(killed.size).toBe(40);
  });

  it("tries each test's own first mutants, so what other tests tried deeper in its queue does not use up its share (#2010)", async () => {
    const queues = new Map([
      ['a', ['a 0', 'a 1', 'b 0', 'b 1', 'a 2']],
      ['b', ['b 0', 'b 1', 'b 2']],
    ]);
    const tried = await tryInTurn(queues, { perQueue: 2 }, new Set(), async () => {});
    expect([...tried].sort()).toEqual(['a 0', 'a 1', 'b 0', 'b 1']);
  });

  it('stops at a total budget, shared by the tests in turn, as a pinning file has (#2010 review)', async () => {
    const tried = await tryInTurn(queuesOf(3, 5), { total: 4 }, new Set(), async () => {});
    expect([...tried].sort()).toEqual(['test 0 mutant 0', 'test 0 mutant 1', 'test 1 mutant 0', 'test 2 mutant 0']);
  });
});

describe('sampleMutants (#1486)', () => {
  const items = Array.from({ length: 100 }, (_, line) => ({ file: 'src/a.ts', line }));

  it('keeps every mutant when there are at most 30', () => {
    expect(sampleMutants(items.slice(0, 30), 'commit-a', 30)).toEqual(items.slice(0, 30));
  });

  it('picks 30, kept in their order, the same ones for the same seed and others for another', () => {
    const picked = sampleMutants(items, 'commit-a', 30);
    expect(picked).toHaveLength(30);
    expect(picked).toEqual([...picked].sort((a, b) => a.line - b.line));
    expect(sampleMutants(items, 'commit-a', 30)).toEqual(picked);
    expect(sampleMutants(items, 'commit-b', 30)).not.toEqual(picked);
  });

  it('takes a mutant of every changed file before a second of any, so a file no test loads is still found', () => {
    const small = [{ file: 'src/b.ts', line: 1 }, { file: 'src/c.ts', line: 1 }];
    for (const seed of ['commit-a', 'commit-b', 'commit-c']) {
      expect(sampleMutants([...items, ...small], seed, 30)).toEqual(expect.arrayContaining(small));
    }
  });
});

describe('isAssertionFailure', () => {
  it('counts what expect, assert and expect.fail raise, and a snapshot mismatch', () => {
    expect(isAssertionFailure({ name: 'AssertionError', diff: true })).toBe(true);
    expect(isAssertionFailure({ name: 'AssertionError', diff: false })).toBe(true);
    expect(isAssertionFailure({ name: 'Error', diff: true })).toBe(true);
  });

  it('does not count an error thrown by the code the test ran', () => {
    expect(isAssertionFailure({ name: 'Error', diff: false })).toBe(false);
    expect(isAssertionFailure({ name: 'RulesError', diff: false })).toBe(false);
    expect(isAssertionFailure({ name: undefined, diff: false })).toBe(false);
  });
});

const DIR_SYMLINK = process.platform === 'win32' ? 'junction' : 'dir';

async function makeProject(files: Record<string, string>): Promise<string> {
  const tree = tempTree('bs-mutation-');
  const project = await designProjectFixtures(() => tree).makeProject(files);
  await fs.symlink(INSTALLED_MODULES, join(project, 'node_modules'), DIR_SYMLINK);
  return project;
}

const MANY_VALUES = Array.from({ length: 40 }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n';
const MANY_LINES = lines(...Array.from({ length: 40 }, (_, i) => i + 1));

const RULES = `export function bid(high: number, offer: number): boolean {
  return offer > high;
}
`;

const VITEST_CONFIG = `import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['tests/**/*.test.ts'] } });
`;

// One file at a time, in name order, so tests/a.test.ts runs first and leaves a file behind for tests/b.test.ts.
const IN_ORDER = `import { defineConfig } from 'vitest/config';
class ByName { async shard(files) { return files; } async sort(files) { return [...files].sort((x, y) => (x.moduleId < y.moduleId ? -1 : 1)); } }
export default defineConfig({ test: { include: ['tests/**/*.test.ts'], fileParallelism: false, sequence: { sequencer: ByName } } });
`;
const WRITES_READY = `import { writeFileSync } from 'node:fs';
writeFileSync(new URL('./ready', import.meta.url), '');
`;
const SETS_UP = `${WRITES_READY}import { it, expect } from 'vitest';
it('sets up', () => { expect(1).toBe(1); });
`;

function killTimers(): () => number[] {
  const armed = vi.spyOn(globalThis, 'setTimeout');
  onTestFinished(() => armed.mockRestore());
  return () => armed.mock.calls.map((call) => call[1] ?? 0).filter((ms) => ms >= 30_000);
}

async function check(project: string, testSource: string, claims = [1, 2]) {
  const testPath = join(project, 'tests/auction.test.ts');
  await fs.mkdir(dirname(testPath), { recursive: true });
  await fs.writeFile(testPath, testSource);
  return runMutationCheck({
    projectDir: project,
    testFiles: [{ path: 'tests/auction.test.ts', absPath: testPath, source: testSource }],
    added: new Map([['src/rules.ts', lines(1, 2, 3)]]),
    claims,
    log: () => {},
  });
}

describe('runMutationCheck', () => {
  it('refuses a project with no vitest of its own with the install command (#595)', async () => {
    const tree = tempTree('bs-mutation-');
    const project = await designProjectFixtures(() => tree).makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/rules.ts': RULES });
    await expect(check(project, "import { it } from 'vitest';\nit('x', () => {});\n")).rejects.toThrow(
      'vitest is not installed in this project.\nInstall it with: npm install -D vitest',
    );
  });

  it('passes tests that fail when the implementation is broken', async () => {
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/rules.ts': RULES });
    const expectOtherRunsKept = plantOtherRuns(project);
    const result = await check(
      project,
      `import { it, expect } from 'vitest';
import { bid } from '../src/rules';
it('claim 1 — a higher offer wins', () => { expect(bid(3, 4)).toBe(true); });
// Claim 2: an equal offer does not.
it('equal offer', () => { expect(bid(3, 3)).toBe(false); });
`,
    );
    expect(result.findings).toEqual([]);
    expect(result.summary.killed).toBeGreaterThan(0);
    expectOtherRunsKept();
    expect(await fs.readFile(join(project, 'src/rules.ts'), 'utf-8')).toBe(RULES);
  }, 60_000);

  it("tries a sample of at most 30 of the chunk's mutants (#1486)", async () => {
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/values.ts': MANY_VALUES });
    const testSource = `import { it, expect } from 'vitest';
import * as values from '../src/values';
it('claim 1 — every value is its index', () => { for (let i = 0; i < 40; i++) expect((values as Record<string, number>)[\`v\${i}\`]).toBe(i); });
`;
    const testPath = join(project, 'tests/values.test.ts');
    await fs.mkdir(dirname(testPath), { recursive: true });
    await fs.writeFile(testPath, testSource);
    const logged: string[] = [];
    const result = await runMutationCheck({
      projectDir: project,
      testFiles: [{ path: 'tests/values.test.ts', absPath: testPath, source: testSource }],
      added: new Map([['src/values.ts', MANY_LINES]]),
      claims: [1],
      log: (line) => logged.push(line),
    });
    expect(result.findings).toEqual([]);
    expect(logged[0]).toMatch(/^mutant 1\/30: src\/values\.ts:/);
  }, 60_000);

  it('leaves out a test, and a claim only it cites, whose changed code no sampled mutant was in, and still reports one running no changed code (#1487, #1783)', async () => {
    // Thirty-one changed files of one mutant each, so the sample of thirty leaves exactly one out.
    const files: Record<string, string> = { 'vitest.config.ts': VITEST_CONFIG };
    for (let i = 0; i < 31; i++) files[`src/m${i}.ts`] = `export const v = ${i};\n`;
    const project = await makeProject(files);
    const added = new Map(Array.from({ length: 31 }, (_, i) => [`src/m${i}.ts`, lines(1)] as const));
    const sampled = new Set(sampleChunkMutants(await collectMutants(project, added)).map((m) => m.file));
    const left = [...added.keys()].find((f) => !sampled.has(f))!;
    const all = Array.from({ length: 31 }, (_, i) => `import { v as v${i} } from '../src/m${i}';`).join('\n');
    const sources: Record<string, string> = {
      'tests/all.test.ts': `import { it, expect } from 'vitest';\n${all}\nit('claim 1 — every value', () => { expect([${Array.from({ length: 31 }, (_, i) => `v${i}`).join(', ')}]).toEqual([${Array.from({ length: 31 }, (_, i) => i).join(', ')}]); });\n`,
      'tests/lone.test.ts': `import { it, expect } from 'vitest';\nimport { v } from '../${left.replace(/\.ts$/, '')}';\nit('claim 2 — the lone value', () => { expect(v).toBe(${left.match(/\d+/)![0]}); });\n`,
      'tests/none.test.ts': `import { it, expect } from 'vitest';\nit('claim 2 and claim 3 — tautology', () => { expect(1).toBe(1); });\n`,
    };
    const testFiles = [];
    for (const [path, source] of Object.entries(sources)) {
      const absPath = join(project, path);
      await fs.mkdir(dirname(absPath), { recursive: true });
      await fs.writeFile(absPath, source);
      testFiles.push({ path, absPath, source });
    }
    const result = await runMutationCheck({ projectDir: project, testFiles, added, claims: [1, 2, 3], log: () => {} });
    expect(result.findings.map((f) => `${f.kind} ${f.subject}`)).toEqual([
      'claim-survives-mutation claim 2',
      'claim-survives-mutation claim 3',
      'test-survives-mutation tests/none.test.ts > claim 2 and claim 3 — tautology',
    ]);
    expect(result.findings[2].detail).toContain('runs none of the code this chunk changed');
  }, 180_000);

  it('a mutant cannot reach a file a test runs in a child process, so a test running only the code of an unsampled file in its worker is not judged (#1488)', async () => {
    const files: Record<string, string> = { 'vitest.config.ts': VITEST_CONFIG };
    for (let i = 0; i < 31; i++) files[`src/m${i}.ts`] = `export const v = ${i};\n`;
    const project = await makeProject(files);
    const added = new Map(Array.from({ length: 31 }, (_, i) => [`src/m${i}.ts`, lines(1)] as const));
    const sampled = new Set(sampleChunkMutants(await collectMutants(project, added)).map((m) => m.file));
    const b = [...added.keys()].find((f) => !sampled.has(f))!;
    const a = [...sampled][0];
    const path = 'tests/child.test.ts';
    const source = `import { it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { v } from '../${b.replace(/\.ts$/, '')}';
const url = new URL('../${a}', import.meta.url).href;
it('claim 1 — both values', () => {
  expect(v).toBe(${b.match(/\d+/)![0]});
  const out = execFileSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', \`const { v } = await import('\${url}'); process.stdout.write(String(v));\`], { encoding: 'utf-8' });
  expect(out).toBe('${a.match(/\d+/)![0]}');
});
`;
    const absPath = join(project, path);
    await fs.mkdir(dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, source);
    const logged: string[] = [];
    const result = await runMutationCheck({ projectDir: project, testFiles: [{ path, absPath, source }], added, claims: [1], log: (line) => logged.push(line) });
    expect(result.summary).toMatchObject({ mutants: 30, killed: 0, survived: 30 });
    expect(logged.filter((line) => line.includes(`: ${a}:1 `))).toHaveLength(1);
    expect(logged).toContain(`Not judged, as no sampled mutant was in code they run, or each one that was timed out: ${path} > claim 1 — both values`);
    expect(result.findings).toEqual([]);
  }, 180_000);

  it('judges a test only by the sampled mutants in code it runs, so one running only unsampled code is not judged (#1783)', async () => {
    // The sample is seeded by what the mutants change, so b's values are shifted until it leaves out every mutant of a.
    const sourceFrom = (first: number) => `export function a(x: number): number {
  return x;
}
export function b(): number[] {
  return [${Array.from({ length: 100 }, (_, i) => first + i).join(', ')}];
}
`;
    const changed = lines(2, 5);
    const source = Array.from({ length: 100 }, (_, first) => sourceFrom(first))
      .find((text) => sampleChunkMutants(generateMutants('src/two.ts', text, changed)).every((m) => m.line !== 2))!;
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/two.ts': source });
    const added = new Map([['src/two.ts', changed]]);
    const path = 'tests/two.test.ts';
    const testSource = `import { it, expect } from 'vitest';
import { a, b } from '../src/two';
it('claim 1 — a returns its argument', () => { expect(a(1)).toBe(1); });
it('claim 2 — b runs', () => { b(); expect(true).toBe(true); });
`;
    const absPath = join(project, path);
    await fs.mkdir(dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, testSource);
    const logged: string[] = [];
    const result = await runMutationCheck({ projectDir: project, testFiles: [{ path, absPath, source: testSource }], added, claims: [1, 2], log: (line) => logged.push(line) });
    expect(result.findings.map((f) => `${f.kind} ${f.subject}`)).toEqual([
      'claim-survives-mutation claim 2',
      `test-survives-mutation ${path} > claim 2 — b runs`,
    ]);
    expect(result.findings[1].detail).toMatch(/^This test passed under all 40 small breaks the check tried in this chunk's code that it runs: src\/two\.ts:5 [^;]+(; src\/two\.ts:5 [^;]+){9}; and 30 more\. The check tried 40 of the 201 breaks in that code, /);
    expect(logged).toContain(`Not judged, as no sampled mutant was in code they run, or each one that was timed out: ${path} > claim 1 — a returns its argument`);
  }, 180_000);

  it('tries more of the code a test runs when no sampled mutant fails it, so a sample of only uncatchable mutants does not blame the test (#1938)', async () => {
    // Spread's values shift the content seed until the sample holds MIDDLE's uncatchable mutant and no catchable one.
    const sourceFrom = (first: number) => `const MIDDLE = 400;
export function facing(x: number): string {
  return x < MIDDLE ? 'east' : 'west';
}
export function spread(): number[] {
  return [${Array.from({ length: 40 }, (_, i) => first + i).join(', ')}];
}
`;
    const changed = lines(1, 2, 3, 4, 5, 6, 7);
    const catchable = (m: { line: number; description: string }) => m.line === 3 && m.description !== '< -> <=';
    const source = Array.from({ length: 200 }, (_, first) => sourceFrom(first)).find((text) => {
      const sample = sampleChunkMutants(generateMutants('src/facing.ts', text, changed));
      return sample.some((m) => m.line === 1) && !sample.some(catchable);
    })!;
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/facing.ts': source });
    const added = new Map([['src/facing.ts', changed]]);
    const path = 'tests/facing.test.ts';
    const testSource = `import { it, expect } from 'vitest';
import { facing } from '../src/facing';
it('claim 1 — the start facing', () => { for (const x of [100, 700]) expect(facing(x)).toBe(x < 400 ? 'east' : 'west'); });
`;
    const absPath = join(project, path);
    await fs.mkdir(dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, testSource);
    const result = await runMutationCheck({ projectDir: project, testFiles: [{ path, absPath, source: testSource }], added, claims: [1], log: () => {} });
    expect(result.findings).toEqual([]);
  }, 180_000);

  it('tries a test its own code before setup that runs at load, even when a later test reloads that setup (#1942)', async () => {
    // The table's values shift the content seed until the sample holds only table mutants.
    const sourceFrom = (first: number) => `export const TABLE = [${Array.from({ length: 100 }, (_, i) => first + i).join(', ')}];
export function key(dir: string): string {
  return dir === 'up' ? 'ArrowUp' : 'ArrowDown';
}
`;
    const changed = lines(1, 2, 3, 4);
    const source = Array.from({ length: 200 }, (_, first) => sourceFrom(first)).find((text) =>
      sampleChunkMutants(generateMutants('src/keys.ts', text, changed)).every((m) => m.line === 1),
    )!;
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/keys.ts': source });
    const path = 'tests/keys.test.ts';
    const testSource = `import { it, expect, vi } from 'vitest';
import { key } from '../src/keys';
it('claim 1 — up is ArrowUp', () => { expect(key('up')).toBe('ArrowUp'); });
it('reloads the table', async () => {
  vi.resetModules();
  // Dynamic import: a fresh copy, so the table's code runs inside this test as well as at load.
  const { TABLE } = await import('../src/keys');
  expect(TABLE).toHaveLength(100);
});
`;
    const absPath = join(project, path);
    await fs.mkdir(dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, testSource);
    const added = new Map([['src/keys.ts', changed]]);
    const result = await runMutationCheck({ projectDir: project, testFiles: [{ path, absPath, source: testSource }], added, claims: [1], log: () => {} });
    expect(result.findings.map((f) => f.subject)).toEqual([`${path} > reloads the table`]);
  }, 180_000);

  it('reaches a shared helper past less shared lines holding more breaks than the cap, and says how many breaks a refused test was not tried on (#2202)', async () => {
    // The table's values shift the content seed until the sample holds only table mutants.
    const sourceFrom = (first: number) => `export const TABLE = [${Array.from({ length: 100 }, (_, i) => first + i).join(', ')}];
export function around(x: number): number[] {
  const a = x + 1 + 2 + 3;
  const b = x + 4 + 5 + 6;
  return [a, b];
}
export function changed(log: number[], by: number): void {
  log.push(by + 7);
}
`;
    const changed = lines(1, 2, 3, 4, 5, 6, 7, 8, 9);
    const sampleOf = (text: string) => sampleChunkMutants(generateMutants('src/stats.ts', text, changed));
    const source = Array.from({ length: 500 }, (_, first) => sourceFrom(first)).find((text) => sampleOf(text).every((m) => m.line === 1))!;
    const covered = generateMutants('src/stats.ts', source, changed);
    expect(covered.filter((m) => m.line === 3 || m.line === 4).length).toBeGreaterThan(10);
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/stats.ts': source });
    const path = 'tests/stats.test.ts';
    const table = /\[.*\]/.exec(source)![0];
    const testSource = `import { it, expect } from 'vitest';
import { TABLE, around, changed } from '../src/stats';
it('claim 1 — a move logs its change', () => { const log: number[] = []; around(1); changed(log, 1); expect(log).toEqual([8]); });
it('claim 2 — asserts nothing', () => { around(1); changed([], 1); expect(true).toBe(true); });
it('the table', () => { changed([], 1); expect(TABLE).toEqual(${table}); });
`;
    const absPath = join(project, path);
    await fs.mkdir(dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, testSource);
    const result = await runMutationCheck({ projectDir: project, testFiles: [{ path, absPath, source: testSource }], added: new Map([['src/stats.ts', changed]]), claims: [1, 2], log: () => {} });
    expect(result.findings.map((f) => `${f.kind} ${f.subject}`)).toEqual([
      'claim-survives-mutation claim 2',
      `test-survives-mutation ${path} > claim 2 — asserts nothing`,
    ]);
    expect(result.findings[1].detail).toContain(`The check tried 40 of the ${covered.length} breaks in that code`);
  }, 180_000);

  it('does not judge a test by a follow-up break run only on another test file (#2202 review)', async () => {
    const sourceFrom = (first: number) => `export function table(): number[] {
  return [${Array.from({ length: 100 }, (_, i) => first + i).join(', ')}];
}
export function helper(x: number): number {
  return x + 7;
}
`;
    const changed = lines(2, 5);
    const source = Array.from({ length: 200 }, (_, first) => sourceFrom(first))
      .find((text) => sampleChunkMutants(generateMutants('src/two.ts', text, changed)).every((m) => m.line === 2))!;
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/two.ts': source });
    const sources: Record<string, string> = {
      'tests/a.test.ts': `import { it, expect } from 'vitest';\nimport { table, helper } from '../src/two';\nit('asserts nothing', () => { table(); helper(1); expect(true).toBe(true); });\n`,
      'tests/b.test.ts': `import { it, expect } from 'vitest';\nimport { helper } from '../src/two';\nit('helper adds seven', () => { expect(helper(1)).toBe(8); });\n`,
    };
    const testFiles = [];
    for (const [path, text] of Object.entries(sources)) {
      const absPath = join(project, path);
      await fs.mkdir(dirname(absPath), { recursive: true });
      await fs.writeFile(absPath, text);
      testFiles.push({ path, absPath, source: text });
    }
    const result = await runMutationCheck({ projectDir: project, testFiles, added: new Map([['src/two.ts', changed]]), claims: [], log: () => {} });
    expect(result.findings.map((f) => f.subject)).toEqual(['tests/a.test.ts > asserts nothing']);
  }, 180_000);

  it('says only the sample was tried when it could not record what a refused test runs (#2202 review)', async () => {
    const project = await makeProject({
      'vitest.config.ts': `import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['tests/**/*.test.ts'], globalSetup: ['./global-setup.ts'] } });
`,
      'global-setup.ts': 'export default () => {};\n',
      'src/values.ts': MANY_VALUES,
    });
    const path = 'tests/values.test.ts';
    const absPath = join(project, path);
    const source = `import { it, expect } from 'vitest';\nimport '../src/values';\nit('asserts nothing', () => { expect(true).toBe(true); });\n`;
    await fs.mkdir(dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, source);
    const result = await runMutationCheck({ projectDir: project, testFiles: [{ path, absPath, source }], added: new Map([['src/values.ts', MANY_LINES]]), claims: [], log: () => {} });
    const total = generateMutants('src/values.ts', MANY_VALUES, MANY_LINES).length;
    expect(result.findings[0].detail).toMatch(/^This test passed under all 30 small breaks the check tried in this chunk's code: /);
    expect(result.findings[0].detail).toContain(`The check tried 30 of the ${total} breaks in that code, since it could not record which of it this test runs. `);
  }, 180_000);

  it('does not list a mutant that timed out as one a surviving test passed under (#1938 review)', async () => {
    const project = await makeProject({
      'vitest.config.ts': VITEST_CONFIG,
      'src/count.ts': 'export function count(n: number): number {\n  let i = 0;\n  while (i < n) {\n    i += 1;\n  }\n  return i;\n}\n',
    });
    const path = 'tests/count.test.ts';
    const testSource = `import { it, expect } from 'vitest';
import { count } from '../src/count';
it('claim 1 — count runs', () => { count(3); expect(true).toBe(true); });
`;
    const absPath = join(project, path);
    await fs.mkdir(dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, testSource);
    const result = await runMutationCheck({ projectDir: project, testFiles: [{ path, absPath, source: testSource }], added: new Map([['src/count.ts', lines(4)]]), claims: [1], log: () => {} });
    expect(result.summary).toMatchObject({ mutants: 3, survived: 1, timedOut: 2 });
    expect(result.findings[1].detail).toContain("under the one small break the check tried in this chunk's code that it runs: src/count.ts:4 1 -> 2. ");
  }, 180_000);

  it('counts code a test reads but another take ran as code that test runs: load-time code, a module an earlier test loaded, a concurrent test (#1783 review)', async () => {
    const project = await makeProject({
      'vitest.config.ts': VITEST_CONFIG,
      'src/t.ts': 'export function build(): number[] {\n  const n = 0;\n  return [n];\n}\nexport const TABLE = build();\n',
      'src/u.ts': 'export const V = 0;\n',
    });
    const sources: Record<string, string> = {
      'tests/load.test.ts': `import { it, expect } from 'vitest';
import { TABLE, build } from '../src/t';
it('reads the table', () => { expect(TABLE.length).toBe(1); });
it('calls build', () => { build(); expect(true).toBe(true); });
`,
      'tests/dynamic.test.ts': `import { it, expect } from 'vitest';
it('loads u', async () => {
  // Dynamic import: the module is first loaded inside this test, and the next test reads it.
  await import('../src/u');
});
it('reads u', async () => {
  // Dynamic import: cached by the test before, so none of its code runs in this test.
  const { V } = await import('../src/u');
  expect(typeof V).toBe('number');
});
`,
      'tests/concurrent.test.ts': `import { describe, it, expect } from 'vitest';
import { build } from '../src/t';
let release = () => {};
const released = new Promise<void>((resolve) => { release = resolve; });
describe.concurrent('side by side', () => {
  it('first', async () => { await released; expect(build().length).toBe(1); });
  it('second', async () => { release(); await released; expect(true).toBe(true); });
});
`,
    };
    const testFiles = [];
    for (const [path, source] of Object.entries(sources)) {
      const absPath = join(project, path);
      await fs.mkdir(dirname(absPath), { recursive: true });
      await fs.writeFile(absPath, source);
      testFiles.push({ path, absPath, source });
    }
    const added = new Map([['src/t.ts', lines(2)], ['src/u.ts', lines(1)]]);
    const result = await runMutationCheck({ projectDir: project, testFiles, added, claims: [], log: () => {} });
    const judged = (detail: string) => detail.startsWith("This test passed under the one small break the check tried in this chunk's code that it runs: ");
    expect(result.findings.filter((f) => judged(f.detail)).map((f) => f.subject).sort()).toEqual([
      'tests/concurrent.test.ts > side by side first',
      'tests/concurrent.test.ts > side by side second',
      'tests/dynamic.test.ts > loads u',
      'tests/dynamic.test.ts > reads u',
      'tests/load.test.ts > calls build',
      'tests/load.test.ts > reads the table',
    ]);
    expect(result.findings).toHaveLength(6);
  }, 180_000);

  it('reports a tautological test and the claim it was the only test for', async () => {
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/rules.ts': RULES });
    const result = await check(
      project,
      `import { it, expect } from 'vitest';
import { bid } from '../src/rules';
it('claim 1 — a higher offer wins', () => { expect(bid(3, 4)).toBe(true); });
it('claim 2 — tautology', () => { const high = 3; expect(high).toBe(3); });
`,
    );
    expect(result.findings.map((f) => `${f.kind} ${f.subject}`)).toEqual([
      'claim-survives-mutation claim 2',
      'test-survives-mutation tests/auction.test.ts > claim 2 — tautology',
    ]);
    expect(result.findings[1].detail).toMatch(/asserts|fail/);
    expect(result.findings[1].detail).toContain('tests/guards/');
  }, 60_000);

  it('credits each row of an it.each table only with the claims in its own title, even one holding a value this check cannot print (#2220)', async () => {
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/rules.ts': RULES });
    const result = await check(
      project,
      `import { it, expect } from 'vitest';
import { bid } from '../src/rules';
it.each([
  ['claim 1 — a higher offer wins', { offer: 4 }],
  ['claim 2 — tautology', { offer: 0 }],
])('%s (%s)', (_title, { offer }) => { expect(offer === 0 ? true : bid(3, offer)).toBe(true); });
`,
    );
    expect(result.findings.map((f) => `${f.kind} ${f.subject}`)).toEqual([
      'claim-survives-mutation claim 2',
      'test-survives-mutation tests/auction.test.ts > claim 2 — tautology ({ offer: 0 })',
    ]);
  }, 60_000);

  it('refuses to mutate on top of a red suite', async () => {
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/rules.ts': RULES });
    const timers = killTimers();
    const result = await check(
      project,
      `import { it, expect } from 'vitest';
it('claim 1 — red', () => { expect(1).toBe(2); });
`,
      [1],
    );
    expect(result.findings.map((f) => f.kind)).toEqual(['suite-not-green']);
    expect(result.findings[0].detail).toContain('This test fails before anything is mutated: expected 1 to be 2 // Object.is equality.');
    expect(result.summary.mutants).toBe(0);
    expect(timers()).toEqual([]);
  }, 60_000);

  it('refuses a test file whose beforeAll throws, naming the file and the error', async () => {
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/rules.ts': RULES });
    const result = await check(
      project,
      `import { it, expect, beforeAll } from 'vitest';
import { bid } from '../src/rules';
beforeAll(() => { throw new Error('the auction fixture is missing'); });
it('claim 1 — a higher offer wins', () => { expect(bid(3, 4)).toBe(true); });
`,
      [1],
    );
    expect(result.findings.map((f) => `${f.kind} ${f.subject}`)).toEqual(['suite-not-green tests/auction.test.ts']);
    expect(result.findings[0].detail).toContain('the auction fixture is missing');
    expect(result.summary.mutants).toBe(0);
  }, 60_000);

  it('refuses a suite whose unmutated run exits non-zero with no failing test, quoting the unhandled error', async () => {
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/rules.ts': RULES });
    const result = await check(
      project,
      `import { it, expect } from 'vitest';
import { bid } from '../src/rules';
it('claim 1 — a higher offer wins', () => {
  Promise.reject(new Error('stray failure\\nsecond line'));
  expect(bid(3, 4)).toBe(true);
});
`,
      [1],
    );
    expect(result.findings.map((f) => f.kind)).toEqual(['suite-not-green']);
    expect(result.findings[0].detail).toContain('vitest exited with code 1 with no failing test, on an unhandled error: Error: stray failure');
    expect(result.summary.mutants).toBe(0);
  }, 60_000);

  it('refuses a suite whose unmutated run has an unhandled error the project tells vitest to ignore', async () => {
    const project = await makeProject({
      'vitest.config.ts': `import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['tests/**/*.test.ts'], dangerouslyIgnoreUnhandledErrors: true } });
`,
      'src/rules.ts': RULES,
    });
    const result = await check(
      project,
      `import { it, expect } from 'vitest';
import { bid } from '../src/rules';
it('claim 1 — a higher offer wins', () => {
  Promise.reject(new Error('stray failure'));
  expect(bid(3, 4)).toBe(true);
});
`,
      [1],
    );
    expect(result.findings.map((f) => f.kind)).toEqual(['suite-not-green']);
    expect(result.findings[0].detail).toContain('vitest exited with code 0 with no failing test, on an unhandled error: Error: stray failure');
    expect(result.summary.mutants).toBe(0);
  }, 60_000);

  it('reports a chunk test file the config leaves out only as not run, not as an unhandled error', async () => {
    const project = await makeProject({
      'vitest.config.ts': `import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['other/**/*.test.ts'] } });
`,
      'src/rules.ts': RULES,
    });
    const result = await check(project, "import { it } from 'vitest';\nit('claim 1', () => {});\n", [1]);
    expect(result.findings.map((f) => `${f.kind} ${f.subject}`)).toEqual(['test-not-run tests/auction.test.ts']);
  }, 60_000);

  it('refuses a test file whose import fails, naming paths only within the project', async () => {
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/rules.ts': RULES });
    const result = await check(
      project,
      `import { it, expect } from 'vitest';
import { bid } from '../src/missing';
it('claim 1 — a higher offer wins', () => { expect(bid(3, 4)).toBe(true); });
`,
      [1],
    );
    expect(result.findings.map((f) => `${f.kind} ${f.subject}`)).toEqual(['suite-not-green tests/auction.test.ts']);
    expect(result.findings[0].detail).toContain('src/missing');
    // project may be the unresolved /var/... form of vitest's /private/var/..., which contains it.
    expect(result.findings[0].detail).not.toContain(project);
    expect(result.summary.mutants).toBe(0);
  }, 60_000);

  it('refuses a test file whose only test is an empty it.each', async () => {
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/rules.ts': RULES });
    const result = await check(
      project,
      `import { it, expect } from 'vitest';
import { bid } from '../src/rules';
it.each([] as number[])('claim 1 — offer %i wins', (offer) => { expect(bid(3, offer)).toBe(true); });
`,
      [1],
    );
    expect(result.findings.map((f) => `${f.kind} ${f.subject}`)).toEqual(['suite-not-green tests/auction.test.ts']);
    expect(result.findings[0].detail).toContain('No test suite found in file tests/auction.test.ts');
    expect(result.summary.mutants).toBe(0);
  }, 60_000);

  it('reports a claim whose only test a stray .only skipped', async () => {
    // vitest refuses .only under CI, which the child run inherits; this case is about a run that allows it.
    vi.stubEnv('CI', undefined);
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/rules.ts': RULES });
    const result = await check(
      project,
      `import { it, expect } from 'vitest';
import { bid } from '../src/rules';
it('claim 1 — a higher offer wins', () => { expect(bid(3, 4)).toBe(true); });
it.only('an equal offer loses', () => { expect(bid(3, 3)).toBe(false); });
`,
      [1],
    );
    expect(result.findings.map((f) => `${f.kind} ${f.subject}`)).toEqual(['claim-survives-mutation claim 1']);
    expect(result.findings[0].detail).toContain('No test citing claim 1 ran and passed');
  }, 60_000);

  it('mutates a component the chunk changed, so a mounted test of it is credited and a tautology is not, with its styles processed (#425, #2127)', async () => {
    const component = `<script setup lang="ts">
import { computed } from 'vue';
const props = defineProps<{ score: number }>();
const verdict = computed(() => (props.score > 10 ? 'won' : 'lost'));
</script>

<template>
  <p class="result">{{ verdict }}</p>
  <p class="double">{{ props.score * 2 }}</p>
</template>

<style>
.result { color: red; }
</style>
`;
    const project = await makeProject({
      'vitest.config.ts': `import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';
export default defineConfig({ plugins: [vue()], test: { environment: 'jsdom', css: true, include: ['tests/**/*.test.ts'] } });
`,
      'src/ui/Result.vue': component,
    });
    const testSource = `import { it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import Result from '../src/ui/Result.vue';
it('claim 1 — a score over ten wins', () => {
  expect(mount(Result, { props: { score: 11 } }).find('.result').text()).toBe('won');
});
it('claim 2 — tautology', () => { const score = 11; expect(score).toBe(11); });
// Only a template mutant can make this fail: the script never touches the doubled score.
it('claim 3 — the doubled score is shown', () => {
  expect(mount(Result, { props: { score: 11 } }).find('.double').text()).toBe('22');
});
`;
    const testPath = join(project, 'tests/result.test.ts');
    await fs.mkdir(dirname(testPath), { recursive: true });
    await fs.writeFile(testPath, testSource);

    const result = await runMutationCheck({
        projectDir: project,
      testFiles: [{ path: 'tests/result.test.ts', absPath: testPath, source: testSource }],
      added: new Map([['src/ui/Result.vue', lines(1, 2, 3, 4, 5, 6, 7, 8, 9, 10)]]),
      claims: [1, 2, 3],
      log: () => {},
    });

    expect(result.summary.files).toBe(1);
    expect(result.summary.killed).toBeGreaterThan(0);
    expect(result.findings.map((f) => `${f.kind} ${f.subject}`)).toEqual([
      'claim-survives-mutation claim 2',
      'test-survives-mutation tests/result.test.ts > claim 2 — tautology',
    ]);
    expect(await fs.readFile(join(project, 'src/ui/Result.vue'), 'utf-8')).toBe(component);
  }, 120_000);

  it('mutates a script a component loads with <script src>, which Vue requests with a query (#2127)', async () => {
    const script = `import { defineComponent } from 'vue';
export default defineComponent({
  props: { score: { type: Number, required: true } },
  computed: { verdict(): string { return this.score > 10 ? 'won' : 'lost'; } },
});
`;
    const project = await makeProject({
      'vitest.config.ts': `import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';
export default defineConfig({ plugins: [vue()], test: { environment: 'jsdom', include: ['tests/**/*.test.ts'] } });
`,
      'src/ui/Result.vue': '<script lang="ts" src="./result.ts"></script>\n\n<template>\n  <p class="result">{{ verdict }}</p>\n</template>\n',
      'src/ui/result.ts': script,
    });
    const testSource = `import { it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import Result from '../src/ui/Result.vue';
it('claim 1 — the verdict follows the score', () => {
  expect(mount(Result, { props: { score: 11 } }).find('.result').text()).toBe('won');
  expect(mount(Result, { props: { score: 10 } }).find('.result').text()).toBe('lost');
});
`;
    const testPath = join(project, 'tests/result.test.ts');
    await fs.mkdir(dirname(testPath), { recursive: true });
    await fs.writeFile(testPath, testSource);

    const result = await runMutationCheck({
      projectDir: project,
      testFiles: [{ path: 'tests/result.test.ts', absPath: testPath, source: testSource }],
      added: new Map([['src/ui/result.ts', lines(4)]]),
      claims: [1],
      log: () => {},
    });

    expect(result.summary.killed).toBeGreaterThan(0);
    expect(result.findings).toEqual([]);
  }, 120_000);

  describe('a test file that pins earlier behaviour (#485)', () => {
    async function pinCheck(
      testSource: string,
      files: Record<string, string> = { 'src/rules.ts': RULES },
      options: { added?: Map<string, Set<number>> } = {},
    ) {
      const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, ...files });
      const testPath = join(project, 'tests/pin.test.ts');
      await fs.mkdir(dirname(testPath), { recursive: true });
      await fs.writeFile(testPath, testSource);
      const logged: string[] = [];
      const result = await runMutationCheck({
            projectDir: project,
        testFiles: [{ path: 'tests/pin.test.ts', absPath: testPath, source: testSource, pin: true }],
        added: options.added ?? new Map(),
        claims: [],
        log: (line) => logged.push(line),
      });
      return { project, result, logged };
    }
    const mutatedLines = (logged: string[]) => logged.map((l) => /: (src\/\S+:\d+) /.exec(l)![1]);

    it('mutates the game code it runs, which the chunk never touched, and credits a test that pins it', async () => {
      const timers = killTimers();
      const { project, result } = await pinCheck(`import { it, expect } from 'vitest';
import { bid } from '../src/rules';
it('a higher offer still wins', () => { expect(bid(3, 4)).toBe(true); expect(bid(3, 3)).toBe(false); });
`);
      expect(result.findings).toEqual([]);
      expect(result.summary).toMatchObject({ files: 1 });
      expect(result.summary.killed).toBeGreaterThan(0);
      expect(timers()).toHaveLength(result.summary.mutants);
      expect(await fs.readFile(join(project, 'src/rules.ts'), 'utf-8')).toBe(RULES);
      await expect(fs.readdir(join(project, '.boardsmith'))).resolves.toEqual([]);
    }, 60_000);

    it('reports a pin no break of the code it runs can fail, saying exactly what was broken, and never breaks code it does not run', async () => {
      const rules = `${RULES}export function fee(n: number): number {\n  if (n > 10) return n * 2;\n  return n + 1;\n}\n`;
      const { result, logged } = await pinCheck(
        `import { it, expect } from 'vitest';\nimport { bid } from '../src/rules';\nit('bid runs', () => { bid(3, 4); expect(1).toBe(1); });\n`,
        { 'src/rules.ts': rules },
      );
      expect(result.findings.map((f) => `${f.kind} ${f.subject}`)).toEqual(['test-survives-mutation tests/pin.test.ts > bid runs']);
      expect(result.findings[0].detail).toMatch(/each of all 2 places in the game code it runs that a mutant can change/);
      expect(mutatedLines(logged)).toEqual(['src/rules.ts:2', 'src/rules.ts:2']);
    }, 60_000);

    it('breaks the lines the chunk changed in code it runs first', async () => {
      const rules = `export function fee(n: number): number {\n  return n + 1;\n}\n${RULES}`;
      const { result, logged } = await pinCheck(
        `import { it, expect } from 'vitest';
import { bid, fee } from '../src/rules';
it('a higher offer still wins', () => { expect(fee(1)).toBeGreaterThan(0); expect(bid(3, 4)).toBe(true); expect(bid(3, 3)).toBe(false); });
`,
        { 'src/rules.ts': rules },
        { added: new Map([['src/rules.ts', lines(5)]]) },
      );
      expect(result.findings).toEqual([]);
      expect(mutatedLines(logged)[0]).toBe('src/rules.ts:5');
    }, 60_000);

    it('gives each test a turn on the code it runs, what it runs on its own first, under the cap', async () => {
      const files: Record<string, string> = {
        'src/special.ts': 'export function special(total: number): boolean {\n  return total > 40;\n}\n',
      };
      const modules = Array.from({ length: 40 }, (_, i) => `m${String(i).padStart(2, '0')}`);
      for (const [i, name] of modules.entries()) files[`src/${name}.ts`] = `export function ${name}(x: number): number {\n  return x + ${i};\n}\n`;
      const imports = modules.map((name) => `import { ${name} } from '../src/${name}';`).join('\n');
      const sum = `[${modules.join(', ')}].reduce((total, f) => total + f(1), 0)`;
      const { result, logged } = await pinCheck(
        `import { it, expect } from 'vitest';
${imports}
import { special } from '../src/special';
it('the shared total', () => { expect(${sum}).toBe(820); });
it('the special rule', () => { expect(special(${sum})).toBe(true); expect(special(40)).toBe(false); });
`,
        files,
      );
      expect(result.findings).toEqual([]);
      expect(mutatedLines(logged).slice(0, 2)).toEqual(['src/m00.ts:2', 'src/special.ts:2']);
      expect(logged[0]).toMatch(/^mutant 1\/100: /);
      expect(result.summary.mutants).toBeLessThan(5);
    }, 120_000);

    it('breaks code the tests run before setup that runs at load, even when a test reloads that setup (#1942 review)', async () => {
      const { result } = await pinCheck(
        `import { it, expect, vi } from 'vitest';
import { key } from '../src/keys';
import '../src/table';
it('up is ArrowUp', () => { expect(key('up')).toBe('ArrowUp'); });
it('reloads the table', async () => {
  expect(key('down')).toBe('ArrowDown');
  vi.resetModules();
  // Dynamic import: a fresh copy, so the table's code runs inside this test as well as at load.
  const { TABLE } = await import('../src/table');
  expect(TABLE).toHaveLength(150);
});
`,
        {
          'src/table.ts': `export const TABLE = [${Array.from({ length: 150 }, (_, i) => i).join(', ')}];\n`,
          'src/keys.ts': "export function key(dir: string): string {\n  return dir === 'up' ? 'ArrowUp' : 'ArrowDown';\n}\n",
        },
      );
      expect(result.findings).toEqual([]);
    }, 300_000);

    it('carries on past a module it cannot read, naming it', async () => {
      const { result, logged } = await pinCheck(
        `import { it, expect } from 'vitest';
import { NAMES } from '../src/names';
import { fee } from '../src/fee';
it('runs', () => { fee(NAMES.length); expect(1).toBe(1); });
`,
        {
          // Deep enough for the check's parser to give up, shallow enough for vitest itself to load.
          'src/names.ts': `export const NAMES = "a"${' + "b"'.repeat(2_000)};\n`,
          'src/fee.ts': 'export function fee(n: number): number {\n  return n + 1;\n}\n',
        },
      );
      expect(result.findings.map((f) => f.kind)).toEqual(['test-survives-mutation']);
      expect(result.findings[0].detail).toMatch(/Not mutated: src\/names\.ts \(nested too deeply for the parser\)/);
      expect(new Set(mutatedLines(logged).map((l) => l.split(':')[0]))).toEqual(new Set(['src/fee.ts']));
    }, 60_000);

    it('mutates what a mocked module still ran: nothing of an automock, all of a spy', async () => {
      const { result, logged } = await pinCheck(
        `import { it, expect, vi } from 'vitest';
import { bid } from '../src/rules';
import { fee } from '../src/fee';
vi.mock('../src/rules');
vi.mock('../src/fee', { spy: true });
it('runs', () => { bid(3, 4); fee(1); expect(1).toBe(1); });
`,
        { 'src/rules.ts': RULES, 'src/fee.ts': 'export function fee(n: number): number {\n  return n + 1;\n}\n' },
      );
      expect(result.findings.map((f) => f.kind)).toEqual(['test-survives-mutation']);
      expect(new Set(mutatedLines(logged).map((l) => l.split(':')[0]))).toEqual(new Set(['src/fee.ts']));
    }, 60_000);

    describe('is credited only for a failure on its own assertion', () => {
      const GAME = `export class Game {
  readonly actions: string[] = [];
  constructor(readonly players: number) {
    if (players < 2) throw new Error('A game needs at least two players.');
    this.register('bid');
    this.register('pass');
  }
  register(name: string): void {
    if (this.actions.includes(name)) throw new Error(\`\${name} is registered twice.\`);
    this.actions.push(name);
  }
}
`;

      it('refuses a pin that only sets a game up: every break that fails it does so by throwing', async () => {
        const { result } = await pinCheck(
          `import { it, expect } from 'vitest';
import { Game } from '../src/game';
it('a two-player game sets up', () => { const game = new Game(2); expect(game).toBeTruthy(); });
`,
          { 'src/game.ts': GAME },
        );
        expect(result.findings.map((f) => `${f.kind} ${f.subject}`)).toEqual(['test-survives-mutation tests/pin.test.ts > a two-player game sets up']);
        expect(result.findings[0].detail).toMatch(/never failed on an assertion of its own/);
        expect(result.summary.killed).toBe(0);
        expect(result.summary.survived).toBe(result.summary.mutants);
      }, 60_000);

      it('credits an expect on the outcome, an expected throw, and a snapshot', async () => {
        const { result } = await pinCheck(
          `import { it, expect } from 'vitest';
import { Game } from '../src/game';
it('a two-player game offers bid and pass', () => { expect(new Game(2).actions).toEqual(['bid', 'pass']); });
it('a one-player game is refused', () => { expect(() => new Game(1)).toThrow('two players'); });
it('the actions match the snapshot', () => { expect(new Game(2).actions).toMatchSnapshot(); });
`,
          {
            'src/game.ts': GAME,
            'tests/__snapshots__/pin.test.ts.snap': `// Vitest Snapshot v1, https://vitest.dev/guide/snapshot

exports[\`the actions match the snapshot 1\`] = \`
[
  "bid",
  "pass",
]
\`;
`,
          },
        );
        expect(result.findings).toEqual([]);
        expect(result.summary.killed).toBeGreaterThan(0);
      }, 120_000);
    });

    it('reads what a mounted component runs, its template included', async () => {
      const { result, logged } = await pinCheck(
        `import { it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import Result from '../src/ui/Result.vue';
it('the doubled score is shown', () => { expect(mount(Result, { props: { score: 11 } }).find('.double').text()).toBe('22'); });
`,
        {
          'vitest.config.ts': `import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';
export default defineConfig({ plugins: [vue()], test: { environment: 'jsdom', include: ['tests/**/*.test.ts'] } });
`,
          'src/ui/Result.vue': `<script setup lang="ts">
const props = defineProps<{ score: number }>();
</script>

<template>
  <p class="double">{{ props.score * 2 }}</p>
</template>
`,
        },
      );
      expect(result.findings).toEqual([]);
      expect(mutatedLines(logged)).toContain('src/ui/Result.vue:6');
    }, 120_000);

    it('says so when a pin runs no game code a mutant can change', async () => {
      const { result } = await pinCheck(
        `import { it, expect } from 'vitest';\nimport { noop } from '../src/rules';\nit('noop exists', () => { noop(); expect(typeof noop).toBe('function'); });\n`,
        { 'src/rules.ts': 'export function noop(): void {}\n' },
      );
      expect(result.findings.map((f) => f.kind)).toEqual(['test-survives-mutation']);
      expect(result.findings[0].detail).toMatch(/runs no game code under src\/ that a mutant can change[^]*Import the game module/);
    }, 60_000);
  });

  it('says how to install vitest when the project has none', async () => {
    const tree = tempTree('bs-mutation-');
    const project = join(tree, 'project');
    await fs.mkdir(join(project, 'tests'), { recursive: true });
    await expect(check(project, "it('x', () => {});\n")).rejects.toThrow(/npm install/);
  });

  describe('trusts a failure in some of the chunk test files only when they pass unmutated on their own (#1340)', () => {
    const NEEDS_SETUP = `import { existsSync, rmSync } from 'node:fs';
import { it, expect } from 'vitest';
import { bid } from '../src/rules';
const ready = existsSync(new URL('./ready', import.meta.url));
rmSync(new URL('./ready', import.meta.url), { force: true });
it('needs setup', () => { bid(3, 4); expect(ready).toBe(true); });
`;
    const REFUSAL =
      'The chunk test files tests/b.test.ts fail when run without the chunk\'s other test files, though together they pass: tests/b.test.ts > needs setup: expected false to be true // Object.is equality.';

    const killsFirst = (b: string) =>
      chunkCheck(
        {
          'tests/a.test.ts': `${WRITES_READY}import { it, expect } from 'vitest';
import { bid } from '../src/rules';
it('a higher offer wins', () => { expect(bid(3, 4)).toBe(true); expect(bid(3, 3)).toBe(false); expect(bid(4, 3)).toBe(false); });
`,
          'tests/b.test.ts': b,
        },
        { added: new Map([['src/rules.ts', lines(1, 2, 3)]]) },
      );

    async function chunkCheck(files: Record<string, string>, options: { pin?: string; added?: Map<string, Set<number>> }) {
      const project = await makeProject({ 'vitest.config.ts': IN_ORDER, 'src/rules.ts': RULES, ...files });
      return runMutationCheck({
            projectDir: project,
        testFiles: Object.entries(files).map(([path, source]) => ({ path, absPath: join(project, path), source, pin: path === options.pin })),
        added: options.added ?? new Map(),
        claims: [],
        log: () => {},
      });
    }

    it('refuses to count a kill from the files still holding a live test when they fail unmutated without the others', async () => {
      await expect(killsFirst(NEEDS_SETUP)).rejects.toThrow(REFUSAL);
    }, 120_000);

    it('refuses to credit a pin that fails unmutated when run alone', async () => {
      const run = chunkCheck({ 'tests/a.test.ts': SETS_UP, 'tests/b.test.ts': NEEDS_SETUP }, { pin: 'tests/b.test.ts' });
      await expect(run).rejects.toThrow(REFUSAL);
    }, 120_000);

    it('names the files of an unmutated run that never finishes by their project paths (#1340 review F4)', async () => {
      const hangs = NEEDS_SETUP.replace("it('needs setup', () => { bid(3, 4); expect(ready).toBe(true); });", "it('needs setup', async () => { bid(3, 4); if (!ready) await new Promise(() => {}); }, 600_000);");
      await expect(killsFirst(hangs)).rejects.toThrow('The unmutated run of tests/b.test.ts did not finish within 30 seconds, though the whole suite did.');
    }, 120_000);
  });
});

describe('runDiffMutationCheck', () => {
  const RULES_TWO = `export function bid(high: number, offer: number): boolean {
  return offer > high;
}
export function fee(price: number): number {
  return price * 2;
}
`;

  async function suite(project: string, files: Record<string, string>): Promise<void> {
    for (const [path, text] of Object.entries(files)) {
      await fs.mkdir(dirname(join(project, path)), { recursive: true });
      await fs.writeFile(join(project, path), text);
    }
  }

  it("tries a sample of 3 of the changed lines' mutants, the same ones for the same change (#1496, #1500)", async () => {
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/values.ts': MANY_VALUES });
    const tried = async () => {
      const logged: string[] = [];
      const result = await runDiffMutationCheck({ projectDir: project, added: new Map([['src/values.ts', MANY_LINES]]), log: (line) => logged.push(line) });
      expect(result.summary).toEqual({ files: 1, mutants: 3, killed: 0, survived: 0, timedOut: 0, unreached: 3 });
      return logged.filter((line) => line.startsWith('mutant '));
    };
    const first = await tried();
    expect(first).toHaveLength(3);
    expect(first[0]).toMatch(/^mutant 1\/3: src\/values\.ts:/);
    expect(await tried()).toEqual(first);
  }, 60_000);

  it("names vitest's report when it cannot read it, rather than saying vitest wrote none (#1174)", async () => {
    const sandbox = fixtureSandbox('bs-mutant-report-');
    const project = await designProjectFixtures(() => sandbox.root).makeProject({
      'src/rules.ts': 'export const enabled = true;\n',
    });
    writeFakeTool(
      project,
      'vitest',
      "const { dirname, join } = require('node:path');\n" +
        "require('node:fs').mkdirSync(join(dirname(process.argv[process.argv.indexOf('--config') + 1]), 'report.json'));\n",
      { version: '5.1.2' },
    );
    for (const key of ['HOME', 'TMPDIR', 'PATH', 'NODE_OPTIONS'] as const) vi.stubEnv(key, sandbox.env[key]!);
    try {
      await expect(runDiffMutationCheck({
        projectDir: project, added: new Map([['src/rules.ts', lines(1)]]), log: () => {},
      })).rejects.toThrow(/Could not read .*report\.json \(EISDIR\)/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('cancels already running work after a confirmed mutant failure, while completing the baseline (#711)', async () => {
    const sandbox = fixtureSandbox('bs-mutant-fail-fast-');
    const project = await designProjectFixtures(() => sandbox.root).makeProject({
      'src/rules.ts': 'export const enabled = true;\n',
      'vitest.config.ts': `export default { test: {
  include: ['tests/**/*.test.ts'], pool: 'forks', maxWorkers: 2,
  testTimeout: 120000, cache: false,
} };\n`,
    });
    await fs.symlink(INSTALLED_MODULES, join(project, 'node_modules'), DIR_SYMLINK);
    await suite(project, {
      'tests/busy.test.ts': `import { it } from 'vitest';
import { existsSync, writeFileSync } from 'node:fs';
import '../src/rules';
const phase = process.env.BOARDSMITH_MUTANT ? 'mutant' : 'baseline';
it('work already running in another worker', async () => {
  writeFileSync(new URL('./' + phase + '-busy', import.meta.url), 'started');
  while (!existsSync(new URL('./' + phase + '-release', import.meta.url))) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  writeFileSync(new URL('./' + phase + '-finished', import.meta.url), 'finished');
});\n`,
      'tests/assertion.test.ts': `import { it, expect, onTestFailed } from 'vitest';
import { existsSync, writeFileSync } from 'node:fs';
import { enabled } from '../src/rules';
const phase = process.env.BOARDSMITH_MUTANT ? 'mutant' : 'baseline';
it('catches the changed value after the other worker starts', async () => {
  while (!existsSync(new URL('./' + phase + '-busy', import.meta.url))) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  onTestFailed(() => writeFileSync(new URL('./' + phase + '-failed', import.meta.url), 'assertion failed'));
  expect(enabled).toBe(true);
  writeFileSync(new URL('./' + phase + '-release', import.meta.url), 'released');
});\n`,
    });

    stubSandboxEnv(sandbox);
    vi.stubEnv('NODE_OPTIONS', sandbox.env.NODE_OPTIONS + VITEST_PERMISSIONS);
    try {
      const result = await runDiffMutationCheck({
        projectDir: project, added: new Map([['src/rules.ts', lines(1)]]), log: () => {},
      });
      expect(await fs.readFile(join(project, 'tests/baseline-finished'), 'utf-8')).toBe('finished');
      expect(await fs.readFile(join(project, 'tests/mutant-busy'), 'utf-8')).toBe('started');
      expect(await fs.readFile(join(project, 'tests/mutant-failed'), 'utf-8')).toBe('assertion failed');
      await expect(fs.access(join(project, 'tests/mutant-finished'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(result.summary).toEqual({ files: 1, mutants: 1, killed: 1, survived: 0, timedOut: 0, unreached: 0 });
    } finally {
      vi.unstubAllEnvs();
    }
  }, 120_000);

  it('completes surviving mutants after retries, repeats and expected failures (#711)', async () => {
    const sandbox = fixtureSandbox('bs-mutant-final-result-');
    const project = await designProjectFixtures(() => sandbox.root).makeProject({
      'src/rules.ts': 'export const enabled = true;\n',
      'vitest.config.ts': `export default { test: {
  include: ['tests/**/*.test.ts'], maxWorkers: 1, cache: false,
} };\n`,
    });
    await fs.symlink(INSTALLED_MODULES, join(project, 'node_modules'), DIR_SYMLINK);
    await suite(project, {
      'tests/survivor.test.ts': `import { it, expect, afterEach, afterAll } from 'vitest';
import { writeFileSync } from 'node:fs';
import { enabled } from '../src/rules';
let attempts = 0, repetitions = 0;
// Keep teardown open through Vitest's task-update debounce so provisional failures are reported.
afterEach(() => new Promise(resolve => setTimeout(resolve, 30)));
it('passes on retry', { retry: 1 }, () => {
  attempts++;
  expect(enabled || attempts > 1).toBe(true);
});
it('passes each repeat', { repeats: 1 }, () => {
  repetitions++;
  expect(typeof enabled).toBe('boolean');
});
it.fails('expects its assertion to fail', () => { expect(enabled).toBe(!enabled); });
afterAll(() => writeFileSync(new URL('./' + (process.env.BOARDSMITH_MUTANT ? 'mutant' : 'baseline') + '-completed', import.meta.url), JSON.stringify({ attempts, repetitions })));
`,
    });
    stubSandboxEnv(sandbox);
    vi.stubEnv('NODE_OPTIONS', sandbox.env.NODE_OPTIONS + VITEST_PERMISSIONS);
    try {
      const result = await runDiffMutationCheck({
        projectDir: project, added: new Map([['src/rules.ts', lines(1)]]), log: () => {},
      });
      expect(result.notGreen).toBeUndefined();
      expect(result.summary).toEqual({ files: 1, mutants: 1, killed: 0, survived: 1, timedOut: 0, unreached: 0 });
      expect(JSON.parse(await fs.readFile(join(project, 'tests/mutant-completed'), 'utf-8'))).toEqual({ attempts: 2, repetitions: 2 });
    } finally {
      vi.unstubAllEnvs();
    }
  }, 120_000);

  it('runs the test files that import the changed file against each mutant and reports every mutant no test caught, by file and line', async () => {
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/rules.ts': RULES_TWO });
    await suite(project, {
      'tests/bid.test.ts': `import { it, expect } from 'vitest';
import { bid } from '../src/rules';
it('a higher offer wins', () => { expect(bid(3, 4)).toBe(true); });
it('an equal offer loses', () => { expect(bid(3, 3)).toBe(false); });
`,
      'tests/fee.test.ts': `import { it, expect } from 'vitest';
import { fee } from '../src/rules';
it('a fee exists', () => { expect(typeof fee).toBe('function'); });
`,
    });

    const expectOtherRunsKept = plantOtherRuns(project);
    const result = await runDiffMutationCheck({ projectDir: project, added: new Map([['src/rules.ts', lines(2, 5)]]), log: () => {} });

    expect(result.notGreen).toBeUndefined();
    expect(result.summary).toEqual({ files: 1, mutants: 3, killed: 1, survived: 2, timedOut: 0, unreached: 0 });
    expect(result.survivors).toEqual([
      { file: 'src/rules.ts', line: 5, description: '* -> /' },
      { file: 'src/rules.ts', line: 5, description: '2 -> 1' },
    ]);
    expect(await fs.readFile(join(project, 'src/rules.ts'), 'utf-8')).toBe(RULES_TWO);
    expectOtherRunsKept();
  }, 120_000);

  it('leaves out of every run a red test file that imports no changed file (#1496)', async () => {
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/rules.ts': RULES, 'src/other.ts': 'export const other = 1;\n' });
    await suite(project, {
      'tests/bid.test.ts': `import { it, expect } from 'vitest';
import { bid } from '../src/rules';
it('a higher offer wins', () => { expect(bid(3, 4)).toBe(true); });
it('an equal offer loses', () => { expect(bid(3, 3)).toBe(false); });
`,
      'tests/other.test.ts': "import { it, expect } from 'vitest';\nimport { other } from '../src/other';\nit('is red', () => { expect(other).toBe(2); });\n",
    });
    const result = await runDiffMutationCheck({ projectDir: project, added: new Map([['src/rules.ts', lines(2)]]), log: () => {} });
    expect(result.notGreen).toBeUndefined();
    expect(result.summary).toEqual({ files: 1, mutants: 2, killed: 2, survived: 0, timedOut: 0, unreached: 0 });
  }, 120_000);

  it('tries no mutant when a test file that imports a changed file is red, and names the failing tests', async () => {
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/rules.ts': RULES });
    await suite(project, {
      'tests/red.test.ts': "import { it, expect } from 'vitest';\nimport { bid } from '../src/rules';\nit('is red', () => { expect(bid(1, 2)).toBe(false); });\n",
    });
    const timers = killTimers();
    const result = await runDiffMutationCheck({ projectDir: project, added: new Map([['src/rules.ts', lines(2)]]), log: () => {} });
    expect(result.notGreen).toEqual(['tests/red.test.ts > is red: expected true to be false // Object.is equality']);
    expect(result.summary.mutants).toBe(0);
    expect(timers()).toEqual([]);
    await expect(fs.readdir(join(project, '.boardsmith'))).resolves.toEqual([]);
  }, 60_000);

  it('names why a red test failed when it timed out (#1515)', async () => {
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/rules.ts': RULES });
    await suite(project, {
      'tests/slow.test.ts': "import { it } from 'vitest';\nimport { bid } from '../src/rules';\nit('is slow', () => new Promise(() => { bid(1, 2); }), 50);\n",
    });
    const result = await runDiffMutationCheck({ projectDir: project, added: new Map([['src/rules.ts', lines(2)]]), log: () => {} });
    expect(result.notGreen).toEqual(['tests/slow.test.ts > is slow: Test timed out in 50ms']);
    expect(result.summary.mutants).toBe(0);
  }, 60_000);

  it('names why a red test file failed as a whole (#1840)', async () => {
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/rules.ts': RULES });
    await suite(project, {
      'tests/broken.test.ts': "import { it } from 'vitest';\nimport { bid } from '../src/rules';\nbid(1, 2);\nthrow new Error('setup broke.');\nit('never runs', () => {});\n",
    });
    const result = await runDiffMutationCheck({ projectDir: project, added: new Map([['src/rules.ts', lines(2)]]), log: () => {} });
    expect(result.notGreen).toEqual(['tests/broken.test.ts: setup broke']);
  }, 60_000);

  // A test or hook time-out on a busy machine looks the same with or without the mutant, so neither is a kill.
  it.each([
    ['a test', "it('runs the bid', () => (process.env.BOARDSMITH_MUTANT ? new Promise(() => {}) : undefined), 50);"],
    ['a hook', "beforeAll(() => (process.env.BOARDSMITH_MUTANT ? new Promise(() => {}) : undefined), 50);\nit('runs the bid', () => {});"],
  ])('counts a mutant whose run failed only on %s time-out as timed out, not killed (#1840)', async (_, body) => {
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/rules.ts': RULES });
    await suite(project, {
      'tests/slow.test.ts': `import { it, beforeAll } from 'vitest';\nimport { bid } from '../src/rules';\nbid(1, 2);\n${body}\n`,
    });
    const result = await runDiffMutationCheck({ projectDir: project, added: new Map([['src/rules.ts', lines(2)]]), log: () => {} });
    expect(result.notGreen).toBeUndefined();
    expect(result.summary).toEqual({ files: 1, mutants: 2, killed: 0, survived: 0, timedOut: 2, unreached: 0 });
  }, 60_000);

  it.each([
    ['a test after it', "it('waits', () => (mutated ? new Promise(() => {}) : undefined), 50);\nit('rules a bid', () => { expect(bid(3, 3)).toBe(false); expect(bid(3, 4)).toBe(true); });"],
    ['an afterAll hook', "it('waits', () => (mutated ? new Promise(() => {}) : undefined), 50);\nafterAll(() => { expect(bid(3, 3)).toBe(false); expect(bid(3, 4)).toBe(true); });"],
  ])('counts a mutant as killed when %s fails on an assertion besides a time-out (#1840)', async (_, body) => {
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/rules.ts': RULES });
    await suite(project, {
      'tests/slow.test.ts': `import { it, expect, afterAll } from 'vitest';\nimport { bid } from '../src/rules';\nconst mutated = Boolean(process.env.BOARDSMITH_MUTANT);\n${body}\n`,
    });
    const result = await runDiffMutationCheck({ projectDir: project, added: new Map([['src/rules.ts', lines(2)]]), log: () => {} });
    expect(result.notGreen).toBeUndefined();
    expect(result.summary).toEqual({ files: 1, mutants: 2, killed: 2, survived: 0, timedOut: 0, unreached: 0 });
  }, 60_000);

  it('names a red test that threw a value with no message by the test alone (#1515 review F3)', async () => {
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/rules.ts': RULES });
    await suite(project, {
      'tests/odd.test.ts': "import { it } from 'vitest';\nimport { bid } from '../src/rules';\nit('throws a code', () => { bid(1, 2); throw { code: 1 }; });\n",
    });
    const result = await runDiffMutationCheck({ projectDir: project, added: new Map([['src/rules.ts', lines(2)]]), log: () => {} });
    expect(result.notGreen).toEqual(['tests/odd.test.ts > throws a code']);
  }, 60_000);

  it("quotes the first line of each unhandled error when vitest fails with no failing test (#1491)", async () => {
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/rules.ts': RULES });
    await suite(project, {
      'tests/stray.test.ts': `import { it, expect } from 'vitest';
import { bid } from '../src/rules';
it('passes', () => {
  Promise.reject(new Error('stray failure\\nsecond line'));
  expect(bid(1, 2)).toBe(true);
});
`,
    });
    const result = await runDiffMutationCheck({ projectDir: project, added: new Map([['src/rules.ts', lines(2)]]), log: () => {} });
    expect(result.notGreen).toEqual(['vitest exited with code 1 with no failing test, on an unhandled error: Error: stray failure']);
    expect(result.summary.mutants).toBe(0);
  }, 60_000);

  it('points to `boardsmith test` for an unhandled rejection with no message to quote (#1491 review F5)', async () => {
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/rules.ts': RULES });
    await suite(project, {
      'tests/stray.test.ts': `import { it, expect } from 'vitest';
import { bid } from '../src/rules';
it('passes', () => {
  Promise.reject({ code: 'E_BID' });
  expect(bid(1, 2)).toBe(true);
});
`,
    });
    const result = await runDiffMutationCheck({ projectDir: project, added: new Map([['src/rules.ts', lines(2)]]), log: () => {} });
    expect(result.notGreen).toEqual(['vitest exited with code 1 with no failing test: look for "Unhandled Errors" in `boardsmith test`']);
  }, 60_000);

  it('tries no mutant when an unhandled error the project tells vitest to ignore happens unmutated', async () => {
    const project = await makeProject({
      'vitest.config.ts': `import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['tests/**/*.test.ts'], dangerouslyIgnoreUnhandledErrors: true } });
`,
      'src/rules.ts': RULES,
    });
    await suite(project, {
      'tests/stray.test.ts': `import { it, expect } from 'vitest';
import { bid } from '../src/rules';
it('passes', () => {
  Promise.reject(new Error('stray failure'));
  expect(bid(1, 2)).toBe(true);
});
`,
    });
    const result = await runDiffMutationCheck({ projectDir: project, added: new Map([['src/rules.ts', lines(2)]]), log: () => {} });
    expect(result.notGreen).toEqual(['vitest exited with code 0 with no failing test, on an unhandled error: Error: stray failure']);
    expect(result.summary.mutants).toBe(0);
  }, 60_000);

  it('names a test that fails without a test file that imports no changed file, since that file is left out of the run (#1496)', async () => {
    const project = await makeProject({
      'vitest.config.ts': IN_ORDER,
      'src/rules.ts': 'export const enabled = true;\n',
      'tests/a.test.ts': SETS_UP,
      'tests/b.test.ts': `import { existsSync, rmSync } from 'node:fs';
import { it, expect } from 'vitest';
import { enabled } from '../src/rules';
const ready = existsSync(new URL('./ready', import.meta.url));
rmSync(new URL('./ready', import.meta.url), { force: true });
it('reads the rule', () => { expect(ready).toBe(true); expect(typeof enabled).toBe('boolean'); });
`,
    });
    const result = await runDiffMutationCheck({ projectDir: project, added: new Map([['src/rules.ts', lines(1)]]), log: () => {} });
    expect(result.notGreen).toEqual(['tests/b.test.ts > reads the rule: expected false to be true // Object.is equality']);
    expect(result.summary.mutants).toBe(0);
  }, 60_000);

  describe('a project with Vitest test projects (#937)', () => {
    const PROJECT_CONFIG = `import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['tests/**/*.test.ts'], environment: 'node' } });
`;
    const BID_TEST = `import { it, expect } from 'vitest';
import { bid } from '../src/rules';
it('a higher offer wins', () => { expect(bid(3, 4)).toBe(true); });
it('an equal offer loses', () => { expect(bid(3, 3)).toBe(false); });
`;
    const projects = (entry: string) =>
      `import { defineConfig } from 'vitest/config';\nexport default defineConfig({ test: { projects: [${entry}] } });\n`;
    const INLINE = "{ extends: './vitest.project.config.mts', test: { name: 'separate-project' } }";

    async function diffCheck(files: Record<string, string>) {
      const project = await makeProject({ 'src/rules.ts': RULES, 'vitest.project.config.mts': PROJECT_CONFIG, 'tests/bid.test.ts': BID_TEST, ...files });
      return runDiffMutationCheck({ projectDir: project, added: new Map([['src/rules.ts', lines(2)]]), log: () => {} });
    }

    it('runs each mutant in an inline project the config names', async () => {
      const result = await diffCheck({ 'vitest.config.mts': projects(INLINE) });
      expect(result.survivors).toEqual([]);
      expect(result.summary.killed).toBe(result.summary.mutants);
      expect(result.summary.mutants).toBeGreaterThan(0);
    }, 120_000);

    it('refuses a project named by its config file path, which the mutant cannot reach', async () => {
      await expect(diffCheck({ 'vitest.config.mts': projects("'./vitest.project.config.mts'") })).rejects.toThrow(
        /Vitest project ".+" \(vitest\.project\.config\.mts\) does not load the mutation check's mutant, so its tests would run against the original code\. Name it in test\.projects as an inline project, \{ extends: '\.\/vitest\.project\.config\.mts' \}, and run the check again\./,
      );
    }, 120_000);

    it('refuses a test file two projects both run, naming the file and both projects (#2128)', async () => {
      const both = "{ extends: './vitest.project.config.mts', test: { name: 'one' } }, { extends: './vitest.project.config.mts', test: { name: 'two' } }";
      await expect(diffCheck({ 'vitest.config.mts': projects(both) })).rejects.toThrow(
        'Vitest projects "one" and "two" both run tests/bid.test.ts, and the mutation check tells tests apart by file and name only, ' +
          "so it would mix up their results. Run each test file in one project only (by the projects' include and exclude, or one entry in browser.instances), and run the check again.",
      );
    }, 120_000);

    it('runs each mutant in a project the config defines by a function', async () => {
      const result = await diffCheck({
        'vitest.config.mts': projects("async () => ({ extends: './vitest.project.config.mts', test: { name: 'from-a-function' } })"),
      });
      expect(result.survivors).toEqual([]);
      expect(result.summary.killed).toBe(result.summary.mutants);
      expect(result.summary.mutants).toBeGreaterThan(0);
    }, 120_000);

    async function pnpmProject(vitest: 'installed' | { version: string }) {
      const tree = tempTree('bs-mutation-');
      const project = await designProjectFixtures(() => tree).makeProject({
        'src/rules.ts': RULES, 'vitest.config.ts': PROJECT_CONFIG, 'tests/bid.test.ts': BID_TEST,
      });
      const modules = join(project, 'node_modules');
      await fs.mkdir(join(modules, '.bin'), { recursive: true });
      await fs.writeFile(join(modules, '.bin', 'vitest'), '#!/bin/sh\nexec node "$(dirname "$0")/../vitest/vitest.mjs" "$@"\n', { mode: 0o755 });
      if (vitest === 'installed') await fs.symlink(join(INSTALLED_MODULES, 'vitest'), join(modules, 'vitest'), DIR_SYMLINK);
      else writeFakeTool(project, 'vitest', '', { version: vitest.version });
      return runDiffMutationCheck({ projectDir: project, added: new Map([['src/rules.ts', lines(2)]]), log: () => {} });
    }

    it('runs under a pnpm install, whose node_modules/.bin/vitest is a script', async () => {
      const result = await pnpmProject('installed');
      expect(result.notGreen).toBeUndefined();
      expect(result.summary.killed).toBe(result.summary.mutants);
      expect(result.summary.mutants).toBeGreaterThan(0);
    }, 120_000);

    it('refuses a project that has a vitest package with no release version, saying how to fix it', async () => {
      await expect(pnpmProject({ version: 'next' })).rejects.toThrow(
        "Could not read the installed Vitest version from node_modules/vitest/package.json, so the mutation check cannot tell how Vitest will read the project's config.\n" +
          'Reinstall the project\'s dependencies with: npm install',
      );
    });

    it('refuses a project with Vitest 4 installed, saying how to upgrade it (#1435)', async () => {
      await expect(pnpmProject({ version: '4.1.10' })).rejects.toThrow(
        'The mutation check needs Vitest 5 or later, and this project has Vitest 4.1.10 installed.\n' +
          'Upgrade it with: npm install -D vitest@5',
      );
    });

    describe('the generated config, as Vitest reads it', () => {
      const HOOK = 'boardsmith-mutant';
      const hasHook = (project: { plugins?: Array<{ name?: string }> }) => project.plugins?.some((p) => p.name === HOOK) ?? false;

      async function generated(files: Record<string, string>) {
        const project = await makeProject({ 'src/rules.ts': RULES, ...files });
        const workDir = join(project, '.boardsmith', 'run');
        await fs.mkdir(workDir, { recursive: true });
        const configPath = await writeRunConfig(project, workDir);
        // Dynamic import: the config this test just generated.
        const { default: config } = await import(configPath);
        return { project, config: await config({ command: 'serve', mode: 'test' }) };
      }

      it('adds the mutant to each inline project of test.projects, resolving its paths against the root', async () => {
        const { project, config } = await generated({
          'vitest.config.ts': `import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { projects: [{ extends: './a.config.ts', root: './sub', test: { name: 'a' } }, './b.config.ts'] } });
`,
        });
        const [inline, byPath] = config.test.projects;
        const hooked = await inline;
        expect(hasHook(hooked)).toBe(true);
        expect(hooked.extends).toBe(join(project, 'a.config.ts'));
        expect(hooked.root).toBe(join(project, 'sub'));
        expect(hooked.test.name).toBe('a');
        expect(byPath).toBe('./b.config.ts');
      });

    });
  });


  describe('runs the test files that import the changed files, and finds a mutant no test loads (#981, #1496)', () => {
    const notesRun = (name: string) => `import { appendFileSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { it, expect, inject } from 'vitest';
const mutant = process.env.BOARDSMITH_MUTANT;
if (mutant) appendFileSync(new URL('./ran', import.meta.url), basename(JSON.parse(readFileSync(mutant, 'utf-8')).file) + ' ${name}\\n');
`;
    const SOURCES = {
      'src/a.ts': 'export function double(n: number): number {\n  return n + n;\n}\n',
      'src/b.ts': 'export function triple(n: number): number {\n  return n * 3;\n}\n',
      'src/plugin.ts': "export function name(): string {\n  return 'plugin';\n}\n",
      'src/orphan.ts': 'export function same(n: number): number {\n  return n;\n}\n',
      'tests/a.test.ts': `${notesRun('a')}import { double } from '../src/a';
it('doubles', () => { expect(double(2)).toBe(4); });
`,
      'tests/b.test.ts': `${notesRun('b')}import { triple } from '../src/b';
it('triples', () => { expect(triple(2)).toBe(6); });
`,
      // No import names the plugin: the path is built at run time, from a template Vite reads as a glob of src/.
      'tests/dynamic.test.ts': `${notesRun('dynamic')}const which = ['plug', 'in'].join('');
it('loads a module by a path built at run time', async () => {
  const { name } = await import(\`../src/\${which}.ts\`);
  expect(name()).toBe('plugin');
});
`,
    };
    const CHANGED = new Map([['src/a.ts', lines(2)], ['src/plugin.ts', lines(2)], ['src/orphan.ts', lines(2)]]);

    async function selectionCheck(config: string, files: Record<string, string> = {}, added = CHANGED) {
      const project = await makeProject({ 'vitest.config.ts': config, ...SOURCES, ...files });
      const result = await runDiffMutationCheck({ projectDir: project, added, log: () => {} });
      const ran = await fs.readFile(join(project, 'tests/ran'), 'utf-8').catch(() => '');
      return { result, ran: [...new Set(ran.split('\n').filter(Boolean))].sort() };
    }

    it('runs only the test files that import a changed file, finds one a dynamic import reaches, and reports a file none of them loads', async () => {
      const { result, ran } = await selectionCheck(VITEST_CONFIG);
      expect(result.notGreen).toBeUndefined();
      expect(ran.length).toBeGreaterThan(0);
      expect(ran.filter((r) => r.endsWith(' b'))).toEqual([]);
      expect(result.summary).toEqual({ files: 3, mutants: 3, killed: 2, survived: 0, timedOut: 0, unreached: 1 });
      expect(result.unreached).toEqual([{ file: 'src/orphan.ts', line: 2, description: 'return value replaced with undefined' }]);
    }, 120_000);

    it('runs every mutant when a test file shares a worker with another, since it may use what that file loaded', async () => {
      const { result, ran } = await selectionCheck(`import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['tests/**/*.test.ts'], isolate: false, fileParallelism: false } });
`, {
        'tests/a2.test.ts': `${notesRun('a2')}import { double } from '../src/a';
it('doubles again', () => { expect(double(3)).toBe(6); });
`,
      }, new Map([['src/a.ts', lines(2)], ['src/orphan.ts', lines(2)]]));
      expect(result.notGreen).toBeUndefined();
      expect(result.unreached).toEqual([]);
      expect(result.survivors).toEqual([{ file: 'src/orphan.ts', line: 2, description: 'return value replaced with undefined' }]);
      expect(ran).toEqual(expect.arrayContaining(['orphan.ts a', 'orphan.ts a2']));
    }, 120_000);

    it('runs every mutant when a global setup loads project code outside the test workers', async () => {
      const { result } = await selectionCheck(`import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['tests/**/*.test.ts'], globalSetup: ['./global-setup.ts'] } });
`, {
        'src/seed.ts': 'export function seed(): number {\n  return 7;\n}\n',
        'global-setup.ts': "import { seed } from './src/seed';\nexport default ({ provide }) => { provide('seed', seed()); };\n",
        'tests/seed.test.ts': `${notesRun('seed')}import { double } from '../src/a';\nit('starts from the seed', () => { expect(inject('seed')).toBe(7); expect(double(2)).toBe(4); });\n`,
      }, new Map([['src/a.ts', lines(2)], ['src/seed.ts', lines(2)]]));
      expect(result.notGreen).toBeUndefined();
      expect(result.unreached).toEqual([]);
      expect(result.survivors).toEqual([]);
    }, 120_000);

    it('runs a mutant against a test file that reaches its file only through another file', async () => {
      const { result, ran } = await selectionCheck(VITEST_CONFIG, {
        'src/x.ts': "import { double } from './a';\nexport const quadruple = (n: number): number => double(double(n));\n",
        'tests/a.test.ts': `${notesRun('a')}import { quadruple } from '../src/x';
it('quadruples', () => { expect(quadruple(2)).toBe(8); });
`,
      }, new Map([['src/a.ts', lines(2)]]));
      expect(result.notGreen).toBeUndefined();
      expect(ran).toContain('a.ts a');
      expect(result.summary).toMatchObject({ survived: 0, timedOut: 0, unreached: 0, killed: 2 });
    }, 120_000);
  });

  it('runs nothing when no changed line can be mutated', async () => {
    const project = await makeProject({ 'vitest.config.ts': VITEST_CONFIG, 'src/rules.ts': RULES });
    const result = await runDiffMutationCheck({ projectDir: project, added: new Map([['src/rules.ts', lines(3)]]), log: () => {} });
    expect(result).toEqual({ summary: { files: 0, mutants: 0, killed: 0, survived: 0, timedOut: 0, unreached: 0 }, survivors: [], unreached: [], timedOut: [], equivalent: [] });
  });
});

describe('resolveVitest (#2074)', () => {
  it('resolves the vitest package JS entry to run via process.execPath so Windows and IPC both work', async () => {
    const project = await makeProject({ 'package.json': '{}' });
    const resolved = await resolveVitest(project);
    expect(resolved.command).toBe(process.execPath);
    expect(resolved.prefixArgs).toEqual([join(project, 'node_modules', 'vitest', 'vitest.mjs')]);
  });

  it('supports a string bin field in node_modules/vitest/package.json', async () => {
    const tree = tempTree('bs-resolve-vitest-');
    const project = await designProjectFixtures(() => tree).makeProject({
      'node_modules/vitest/package.json': JSON.stringify({ name: 'vitest', version: '5.1.2', bin: './cli.mjs' }),
      'node_modules/vitest/cli.mjs': 'export {};\n',
    });
    const resolved = await resolveVitest(project);
    expect(resolved).toEqual({
      command: process.execPath,
      prefixArgs: [join(project, 'node_modules', 'vitest', 'cli.mjs')],
    });
  });

  it('refuses a vitest package that declares no bin script, saying how to reinstall it (#2098)', async () => {
    const tree = tempTree('bs-resolve-vitest-');
    const project = await designProjectFixtures(() => tree).makeProject({
      'node_modules/.bin/vitest': '#!/usr/bin/env node\n',
      'node_modules/vitest/package.json': JSON.stringify({ name: 'vitest', version: '5.1.2' }),
    });
    await expect(resolveVitest(project)).rejects.toThrow(
      "This project's node_modules/vitest has no vitest script to run, so its install is incomplete.\nReinstall it with: npm install -D vitest",
    );
  });

  it('cancels a busy sibling worker over Node IPC and terminates its process tree cleanly on bail, leaving nothing in the temp folder (#2095)', async () => {
    const project = await makeProject({
      'src/rules.ts': 'export const enabled = true;\n',
      'vitest.config.ts': `export default { test: {
  include: ['tests/**/*.test.ts'], pool: 'forks', maxWorkers: 2,
  testTimeout: 120000, cache: false,
} };\n`,
      'tests/busy.test.ts': `import { it } from 'vitest';
import { existsSync, writeFileSync } from 'node:fs';
import '../src/rules';
const phase = process.env.BOARDSMITH_MUTANT ? 'mutant' : 'baseline';
it('stays busy until released', async () => {
  writeFileSync(new URL('./' + phase + '-busy', import.meta.url), 'started');
  while (!existsSync(new URL('./' + phase + '-release', import.meta.url))) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  writeFileSync(new URL('./' + phase + '-finished', import.meta.url), 'finished');
});\n`,
      'tests/check.test.ts': `import { it, expect } from 'vitest';
import { existsSync, writeFileSync } from 'node:fs';
import { enabled } from '../src/rules';
const phase = process.env.BOARDSMITH_MUTANT ? 'mutant' : 'baseline';
it('catches the mutant while the other worker is busy', async () => {
  while (!existsSync(new URL('./' + phase + '-busy', import.meta.url))) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(enabled).toBe(true);
  writeFileSync(new URL('./' + phase + '-release', import.meta.url), 'released');
});\n`,
    });
    const tmp = tempTree('bs-mutation-tmpdir-');
    for (const key of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(key, tmp);
    try {
      const result = await runDiffMutationCheck({
        projectDir: project,
        added: new Map([['src/rules.ts', lines(1)]]),
        log: () => {},
      });
      expect(result.summary).toEqual({ files: 1, mutants: 1, killed: 1, survived: 0, timedOut: 0, unreached: 0 });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(await fs.readFile(join(project, 'tests/baseline-finished'), 'utf-8')).toBe('finished');
    expect(await fs.readFile(join(project, 'tests/mutant-busy'), 'utf-8')).toBe('started');
    await expect(fs.access(join(project, 'tests/mutant-finished'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readdir(join(project, '.boardsmith'))).toEqual([]);
    expect(await fs.readdir(tmp)).toEqual([]);
  }, 60_000);
});
