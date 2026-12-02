import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AUDIT_ORDER,
  auditCommand,
  auditVerdict,
  rekeyDupesBaseline,
  runChangedFilesAudit,
  runDupesBaselineCheck,
  runHealthBaselineCheck,
  runTemplateDupesCheck,
  rekeyTemplateDupes,
} from './audit.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';

describe('runHealthBaselineCheck', () => {
  async function withDir(fn: (dir: string) => Promise<void>) {
    const dir = tempTree('bs-health-');
    await fn(dir);
  }

  const counts = (n: number) => ({
    finding_counts: { 'src/engine/action/action.ts': { complexity_critical: { count: n } } },
    production_coverage_findings: [],
    target_keys: [],
  });

  it('passes when the committed baseline still describes the tree', async () => {
    await withDir(async (dir) => {
      writeFileSync(join(dir, '.fallow-health-baseline.json'), JSON.stringify(counts(7)));
      const result = await runHealthBaselineCheck(dir, async (path) => {
        writeFileSync(path, JSON.stringify(counts(7)));
        return 0;
      });
      expect(result.code).toBe(0);
    });
  });

  it('fails, naming the drifted file and the regeneration command', async () => {
    await withDir(async (dir) => {
      writeFileSync(join(dir, '.fallow-health-baseline.json'), JSON.stringify(counts(5)));
      const result = await runHealthBaselineCheck(dir, async (path) => {
        writeFileSync(path, JSON.stringify(counts(7)));
        return 0;
      });
      expect(result.code).not.toBe(0);
      expect(result.report).toContain('src/engine/action/action.ts');
      expect(result.report).toContain('fallow health --save-baseline');
    });
  });

  it('is skipped, not failed, in a project that keeps no health baseline', async () => {
    await withDir(async (dir) => {
      const result = await runHealthBaselineCheck(dir, async () => 0);
      expect(result.code).toBe(0);
      expect(result.report).toMatch(/no .fallow-health-baseline.json/);
    });
  });

  it('fails when fallow wrote no baseline to compare against', async () => {
    await withDir(async (dir) => {
      writeFileSync(join(dir, '.fallow-health-baseline.json'), JSON.stringify(counts(7)));
      const result = await runHealthBaselineCheck(dir, async () => 1);
      expect(result.code).not.toBe(0);
      expect(result.report).toMatch(/fallow health/);
    });
  });

  it('compares a baseline fallow wrote while exiting non-zero on its own findings', async () => {
    await withDir(async (dir) => {
      writeFileSync(join(dir, '.fallow-health-baseline.json'), JSON.stringify(counts(7)));
      const result = await runHealthBaselineCheck(dir, async (path) => {
        writeFileSync(path, JSON.stringify(counts(7)));
        return 1;
      });
      expect(result.code).toBe(0);
    });
  });
});

describe('runChangedFilesAudit', () => {
  function fakeFallow(json: unknown, streamCode = 1) {
    const captured: string[][] = [];
    const streamed: string[][] = [];
    return {
      captured,
      streamed,
      runner: {
        capture: async (args: string[]) => {
          captured.push(args);
          return { code: 0, stdout: typeof json === 'string' ? json : JSON.stringify(json) };
        },
        stream: async (args: string[]) => {
          streamed.push(args);
          return streamCode;
        },
        rerun: 'node fallow/bin/fallow audit',
      },
    };
  }

  const verdict = (over: Record<string, unknown> = {}) => ({
    verdict: 'pass',
    changed_files_count: 4,
    base_ref: 'main',
    ...over,
  });

  it('runs `fallow audit`, so the repo\'s baselines and changed-file scope apply', async () => {
    const fallow = fakeFallow(verdict());

    const result = await runChangedFilesAudit(fallow.runner);

    expect(result.outcome).toBe('pass');
    expect(fallow.captured).toHaveLength(1);
    expect(fallow.captured[0]).toContain('--format');
    expect(fallow.captured[0]).toContain('json');
    expect(result.report).toContain('4 changed files');
    expect(result.report).toContain('main');
  });

  it('reports that it checked nothing when no file changed against the base', async () => {
    const fallow = fakeFallow(verdict({ changed_files_count: 0 }));

    const result = await runChangedFilesAudit(fallow.runner);

    expect(result.outcome).toBe('nothing-to-check');
    expect(result.report).toMatch(/checked nothing/i);
    expect(result.report).toContain('--since');
    expect(fallow.streamed).toHaveLength(0);
  });

  it('fails and streams the human report when the verdict is a fail', async () => {
    const fallow = fakeFallow(verdict({ verdict: 'fail' }));

    const result = await runChangedFilesAudit(fallow.runner);

    expect(result.outcome).toBe('fail');
    expect(fallow.streamed).toHaveLength(1);
    expect(fallow.streamed[0]).not.toContain('--format');
  });

  it('shows a warn verdict without failing on it', async () => {
    const fallow = fakeFallow(verdict({ verdict: 'warn' }));

    const result = await runChangedFilesAudit(fallow.runner);

    expect(result.outcome).toBe('pass');
    expect(result.report).toContain('warn');
    expect(fallow.streamed).toHaveLength(1);
  });

  it('widens the scope to an explicit ref when one is given', async () => {
    const fallow = fakeFallow(verdict());

    await runChangedFilesAudit(fallow.runner, 'origin/main');

    expect(fallow.captured[0]).toEqual(expect.arrayContaining(['--changed-since', 'origin/main']));
  });

  it('fails with an actionable message when fallow returned no readable verdict', async () => {
    const result = await runChangedFilesAudit({
      capture: async () => ({ code: 127, stdout: 'command not found' }),
      stream: async () => 127,
      rerun: 'node fallow/bin/fallow audit',
    });

    expect(result.outcome).toBe('fail');
    expect(result.report).toContain('node fallow/bin/fallow audit');
    expect(result.report).toContain('127');
  });
});

describe('runDupesBaselineCheck and rekeyDupesBaseline', () => {
  async function withDir(fn: (dir: string) => Promise<void>) {
    const dir = tempTree('bs-dupes-');
    await fn(dir);
  }

  const FRAGMENT = 'const seated = () => 1;\nconst other = () => 2;';

  const scanner = (at: readonly number[], fragment = FRAGMENT) =>
    async (baselinePath: string) => {
      const instances = at.map((start, index) => ({
        file: `src/probe-${index}.ts`,
        start_line: start,
        end_line: start + 1,
        fragment,
      }));
      writeFileSync(
        baselinePath,
        JSON.stringify({
          clone_groups: [
            instances.map((i) => `${i.file}:${i.start_line}-${i.end_line}`).sort().join('|'),
          ],
        }),
      );
      return {
        code: 0,
        stdout: JSON.stringify({ clone_groups: [{ instances, line_count: 2 }] }),
      };
    };

  it('records the tree when there is no accepted file yet, and then passes', async () => {
    await withDir(async (dir) => {
      const written = await rekeyDupesBaseline(dir, scanner([10, 40]));
      expect(written.code).toBe(0);
      expect(written.report).toContain('Recorded 1 clone group');
      expect((await runDupesBaselineCheck(dir, scanner([10, 40]))).code).toBe(0);
    });
  });

  it('re-addresses a moved clone group itself and passes, with no manual step (#256)', async () => {
    await withDir(async (dir) => {
      await rekeyDupesBaseline(dir, scanner([10, 40]));
      const result = await runDupesBaselineCheck(dir, scanner([35, 65]));

      expect(result.code).toBe(0);
      expect(result.report).toContain('Re-addressed 1 accepted clone group');
      expect(result.report).toContain('no debt was forgiven');
      expect(readFileSync(join(dir, '.fallow-dupes-baseline.json'), 'utf-8')).toContain('35-36');
      const again = await runDupesBaselineCheck(dir, scanner([35, 65]));
      expect(again.code).toBe(0);
      expect(again.report).toContain('still describe this tree');
    });
  });

  it('re-addresses without accepting anything new (#256)', async () => {
    await withDir(async (dir) => {
      await rekeyDupesBaseline(dir, scanner([10, 40]));
      const keys = (path: string) =>
        (JSON.parse(readFileSync(path, 'utf-8')) as { accepted: { content: string }[] }).accepted
          .map((entry) => entry.content)
          .sort();
      const before = keys(join(dir, '.fallow-dupes-accepted.json'));

      await runDupesBaselineCheck(dir, scanner([35, 65]));

      expect(keys(join(dir, '.fallow-dupes-accepted.json'))).toEqual(before);
    });
  });

  it('fails on duplication nothing accepted, and refuses to re-key it away', async () => {
    await withDir(async (dir) => {
      await rekeyDupesBaseline(dir, scanner([10, 40]));
      const changed = scanner([10, 40], `${FRAGMENT}\nconst third = () => 3;`);
      const result = await runDupesBaselineCheck(dir, changed);
      expect(result.code).not.toBe(0);
      expect(result.report).toContain('DUPLICATION NOTHING HAS ACCEPTED');

      const refused = await rekeyDupesBaseline(dir, changed);
      expect(refused.code).not.toBe(0);
      expect(refused.report).toContain('Nothing was written');
      expect((await runDupesBaselineCheck(dir, changed)).code).not.toBe(0);
    });
  });

  it('writes nothing at all when the content does not match (#256)', async () => {
    await withDir(async (dir) => {
      await rekeyDupesBaseline(dir, scanner([10, 40]));
      const acceptedPath = join(dir, '.fallow-dupes-accepted.json');
      const baselinePath = join(dir, '.fallow-dupes-baseline.json');
      const before = [readFileSync(acceptedPath, 'utf-8'), readFileSync(baselinePath, 'utf-8')];

      const edited = scanner([35, 65], `${FRAGMENT}\nconst third = () => 3;`);
      const result = await runDupesBaselineCheck(dir, edited);

      expect(result.code).not.toBe(0);
      expect(result.report).toContain('DUPLICATION NOTHING HAS ACCEPTED');
      expect([readFileSync(acceptedPath, 'utf-8'), readFileSync(baselinePath, 'utf-8')]).toEqual(before);
    });
  });

  it('still fails on brand new duplication alongside accepted debt (#256)', async () => {
    await withDir(async (dir) => {
      await rekeyDupesBaseline(dir, scanner([10, 40]));
      const withExtra = async (baselinePath: string) => {
        const accepted = await scanner([35, 65])(baselinePath);
        const scan = JSON.parse(accepted.stdout) as { clone_groups: unknown[] };
        scan.clone_groups.push({
          line_count: 2,
          instances: [
            { file: 'src/fresh-a.ts', start_line: 1, end_line: 2, fragment: 'const fresh = 1;\nconst copy = 2;' },
            { file: 'src/fresh-b.ts', start_line: 9, end_line: 10, fragment: 'const fresh = 1;\nconst copy = 2;' },
          ],
        });
        return { code: 0, stdout: JSON.stringify(scan) };
      };

      const result = await runDupesBaselineCheck(dir, withExtra);

      expect(result.code).not.toBe(0);
      expect(result.report).toContain('DUPLICATION NOTHING HAS ACCEPTED');
      expect(result.report).toContain('src/fresh-a.ts');
    });
  });

  const noDuplication = async (baselinePath: string) => {
    writeFileSync(baselinePath, JSON.stringify({ clone_groups: [] }));
    return { code: 0, stdout: JSON.stringify({ clone_groups: [] }) };
  };

  it('fails on an accepted entry that matches no clone, naming it and the fix (#353)', async () => {
    await withDir(async (dir) => {
      await rekeyDupesBaseline(dir, scanner([10, 40]));
      const [entry] = (JSON.parse(readFileSync(join(dir, '.fallow-dupes-accepted.json'), 'utf-8')) as {
        accepted: { content: string }[];
      }).accepted;

      const result = await runDupesBaselineCheck(dir, noDuplication);

      expect(result.code).not.toBe(0);
      expect(result.report).toContain('ACCEPTED DEBT THAT IS GONE');
      expect(result.report).toContain(entry.content);
      expect(result.report).toContain('src/probe-0.ts');
      expect(result.report).toContain('boardsmith audit --rekey-dupes');
    });
  });

  it('drops an allowance whose duplication is gone when re-keyed, and then passes (#353)', async () => {
    await withDir(async (dir) => {
      await rekeyDupesBaseline(dir, scanner([10, 40]));

      const dropped = await rekeyDupesBaseline(dir, noDuplication);

      expect(dropped.code).toBe(0);
      expect(dropped.report).toContain('Dropped 1 accepted clone group');
      expect(dropped.report).toContain('no debt was forgiven');
      expect(JSON.parse(readFileSync(join(dir, '.fallow-dupes-accepted.json'), 'utf-8'))).toEqual({ accepted: [] });
      expect((await runDupesBaselineCheck(dir, noDuplication)).code).toBe(0);
    });
  });

  it('skips a project that keeps no accepted record at all', async () => {
    await withDir(async (dir) => {
      const result = await runDupesBaselineCheck(dir, scanner([10, 40]));
      expect(result.code).toBe(0);
      expect(result.report).toContain('nothing to drift');
    });
  });

  it('says so when fallow reported nothing readable', async () => {
    await withDir(async (dir) => {
      await rekeyDupesBaseline(dir, scanner([10, 40]));
      const result = await runDupesBaselineCheck(dir, async () => ({ code: 2, stdout: 'not json' }));
      expect(result.code).not.toBe(0);
      expect(result.report).toContain('cannot be ruled out');
    });
  });
});

describe('runTemplateDupesCheck and rekeyTemplateDupes', () => {
  const RECORD = '.jscpd-accepted.json';

  // Twelve lines, long enough to clear jscpd's minimums.
  const markup = (tag: string) =>
    Array.from({ length: 12 }, (_, i) =>
      `      <${tag} class="row-${i}" :data-total="item.a${i} + item.b${i}">{{ item.label${i} }} / {{ item.value${i} }}</${tag}>`);

  const script = Array.from({ length: 12 }, (_, i) =>
    `const total${i} = (item: { a: number; b: number }) => item.a * ${i} + item.b - ${i};`);

  // Under a heading of its own, so the clone's first line is fixed and `above` only moves it down.
  function component(above: string[] = [], tag = 'li', heading = 'h1'): string {
    return [
      '<template>',
      ...above,
      '  <ul>',
      `    <${heading}>{{ title }}</${heading}>`,
      ...markup(tag),
      '  </ul>',
      '</template>',
      '',
      '<script setup lang="ts">',
      ...script,
      '</script>',
      '',
    ].join('\n');
  }

  function project(files: Record<string, string>): string {
    const dir = tempTree('bs-template-dupes-');
    mkdirSync(join(dir, 'src'));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, 'src', name), text);
    return dir;
  }

  const record = (dir: string) => readFileSync(join(dir, RECORD), 'utf-8');

  it('fails on a duplicated template in a project with no record, ignoring the duplicated script', async () => {
    const dir = project({ 'A.vue': component(), 'B.vue': component() });
    const result = await runTemplateDupesCheck(dir);
    expect(result.code).not.toBe(0);
    expect(result.report).toContain('1 unaccepted');
    expect(result.report).toContain('src/A.vue, src/B.vue');
    expect(result.report).toContain('boardsmith audit --rekey-dupes');
  });

  it('records the tree, then passes, and a line shift above the clone changes nothing', async () => {
    const dir = project({ 'A.vue': component(), 'B.vue': component([], 'li', 'h2') });
    const recorded = await rekeyTemplateDupes(dir);
    expect(recorded.code).toBe(0);
    expect(recorded.report).toContain('Recorded 1 template clone');
    const before = record(dir);

    writeFileSync(join(dir, 'src', 'A.vue'), component(['  <hr />', '  <hr />', '  <hr />']));
    const shifted = await runTemplateDupesCheck(dir);

    expect(shifted.code).toBe(0);
    expect(record(dir)).toBe(before);
  });

  it('fails on a new copy, and refuses to record it over an existing record', async () => {
    const dir = project({ 'A.vue': component(), 'B.vue': component() });
    await rekeyTemplateDupes(dir);
    const before = record(dir);
    writeFileSync(join(dir, 'src', 'C.vue'), component([], 'div'));
    writeFileSync(join(dir, 'src', 'D.vue'), component([], 'div'));

    const result = await runTemplateDupesCheck(dir);
    expect(result.code).not.toBe(0);
    expect(result.report).toContain('src/C.vue, src/D.vue');

    const refused = await rekeyTemplateDupes(dir);
    expect(refused.code).not.toBe(0);
    expect(refused.report).toContain('Nothing was written');
    expect(record(dir)).toBe(before);
  });

  it('fails on an accepted clone that is gone, and the re-key drops it', async () => {
    const dir = project({ 'A.vue': component(), 'B.vue': component() });
    await rekeyTemplateDupes(dir);
    writeFileSync(join(dir, 'src', 'B.vue'), component().replace(/<li /g, '<p ').replace(/<\/li>/g, '</p>'));

    const result = await runTemplateDupesCheck(dir);
    expect(result.code).not.toBe(0);
    expect(result.report).toContain('src/A.vue, src/B.vue');
    expect(result.report).toContain('boardsmith audit --rekey-dupes');

    const dropped = await rekeyTemplateDupes(dir);
    expect(dropped.code).toBe(0);
    expect(dropped.report).toContain('Dropped 1');
    expect(JSON.parse(record(dir))).toEqual({ accepted: [] });
    expect((await runTemplateDupesCheck(dir)).code).toBe(0);
  });

  it('re-addresses a renamed component without changing what it accepts', async () => {
    const dir = project({ 'A.vue': component(), 'B.vue': component([], 'li', 'h2') });
    await rekeyTemplateDupes(dir);
    const keys = () => (JSON.parse(record(dir)) as { accepted: { content: string }[] }).accepted.map((e) => e.content);
    const before = keys();
    mkdirSync(join(dir, 'src', 'moved'));
    renameSync(join(dir, 'src', 'B.vue'), join(dir, 'src', 'moved', 'C.vue'));

    const result = await runTemplateDupesCheck(dir);

    expect(result.code).toBe(0);
    expect(result.report).toContain('Re-addressed');
    expect(keys()).toEqual(before);
    expect(JSON.parse(record(dir)).accepted[0].files).toEqual(['src/A.vue', 'src/moved/C.vue']);
  });

  it('gives no verdict when there are no .vue files to scan', async () => {
    const dir = project({ 'a.ts': 'export const a = 1;\n' });
    const result = await runTemplateDupesCheck(dir);
    expect(result.code).toBe(0);
    expect(result.nothingToCheck).toBe(true);
    expect(result.report).toContain('jscpd analyzed 0 files');
  });

  it('does not claim there are no .vue files when the only one is too small to analyse', async () => {
    const dir = project({ 'A.vue': '<template>\n  <div>hi</div>\n</template>\n' });
    const result = await runTemplateDupesCheck(dir);
    expect(result.code).toBe(0);
    expect(result.nothingToCheck).toBe(true);
    expect(result.report).not.toContain('found no .vue files');
    expect(result.report).toContain('jscpd analyzed 0 files');
    expect(result.report).toContain('none is large enough');
  });

  it('does not claim a record describes the tree when there is no record and no duplication', async () => {
    const dir = project({ 'A.vue': component() });
    const result = await runTemplateDupesCheck(dir);
    expect(result.code).toBe(0);
    expect(result.nothingToCheck).toBeFalsy();
    expect(result.report).not.toContain('still describes');
    expect(result.report).toContain('No Vue template or style duplication');
  });

  it('says so when jscpd wrote no readable report', async () => {
    const dir = project({ 'A.vue': component() });
    const result = await runTemplateDupesCheck(dir, async () => 2);
    expect(result.code).not.toBe(0);
    expect(result.report).toContain('cannot be ruled out');
  });
});

describe('AUDIT_ORDER', () => {
  it('re-addresses the dupes baseline before the audit that reads it (#256)', () => {
    expect(AUDIT_ORDER.indexOf('dupesBaseline')).toBeLessThan(AUDIT_ORDER.indexOf('changes'));
  });

  it('still runs all four checks', () => {
    expect([...AUDIT_ORDER].sort()).toEqual(
      ['changes', 'dupesBaseline', 'duplication', 'healthBaseline'],
    );
  });

  it('does not make the whole-repository sweep a gate check (#265)', () => {
    expect([...AUDIT_ORDER]).not.toContain('sweep');
  });
});

describe('a skipped baseline check is not reported as clean (#846)', () => {
  const originalCwd = process.cwd();
  afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(originalCwd);
  });

  it('lists both baseline checks as skipped and never prints "Audit clean"', async () => {
    const dir = tempTree('bs-audit-skips-');
    writeFileSync(join(dir, 'boardsmith.json'), '{}');
    process.chdir(dir);
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args) => { lines.push(args.join(' ')); });

    await auditCommand({ healthBaseline: true, dupesBaseline: true });

    const out = lines.join('\n');
    expect(out).not.toContain('Audit clean');
    expect(out).toMatch(/Skipped: dupes baseline, health baseline/);
  });
});

describe('auditVerdict (#846)', () => {
  it('a run with one check passed and one skipped says passed and names the skip, never clean', () => {
    const verdict = auditVerdict(['template duplication'], ['health baseline']);
    expect(verdict.clean).toBe(false);
    expect(verdict.line).toBe('Audit passed (template duplication). Skipped: health baseline (see above for why).');
  });

  it('a run with every check passed is clean', () => {
    expect(auditVerdict(['dupes baseline'], [])).toEqual({ clean: true, line: 'Audit clean (dupes baseline)' });
  });
});
