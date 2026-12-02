import { describe, it, expect } from 'vitest';

import {
  acceptedFromScan,
  cloneGroupKey,
  compareAcceptedDupes,
  describeDupesDrift,
  describeReaddressed,
  type CloneGroup,
  type DupesScan,
} from './dupes-baseline.js';

const HELPER = "const seated = async (page) => {\n  await page.waitFor('.seat');\n};";
const OTHER = 'expect(read(path)).toMatch(/keyboard/i);';

const group = (
  fragment: string,
  places: readonly { file: string; start: number }[],
): CloneGroup => ({
  line_count: fragment.split('\n').length,
  instances: places.map(({ file, start }) => ({
    file,
    start_line: start,
    end_line: start + fragment.split('\n').length - 1,
    fragment,
  })),
});

const scan = (...groups: CloneGroup[]): DupesScan => ({ clone_groups: groups });

const shifted = (from: CloneGroup, by: number): CloneGroup => ({
  ...from,
  instances: from.instances.map((instance) => ({
    ...instance,
    start_line: instance.start_line + by,
    end_line: instance.end_line + by,
  })),
});

describe('#232: the key survives an edit that is not the debt', () => {
  const accepted = group(HELPER, [
    { file: 'src/ui/components/GameShell.vue', start: 120 },
    { file: 'src/ui/components/PlayShell.vue', start: 88 },
  ]);

  it('keys a clone group by its content, not by where it sits', () => {
    expect(cloneGroupKey(shifted(accepted, 25))).toBe(cloneGroupKey(accepted));
  });

  it('keys it to the value the committed record was written against (#243)', () => {
    // Golden key: the record was written with this spelling, and a different string would re-key it all (#243).
    expect(cloneGroupKey(accepted)).toBe('cd4dcc206806a522');
  });

  it('reports no drift when every address moved and no content did', () => {
    const committed = acceptedFromScan(scan(accepted));
    const tree = acceptedFromScan(scan(shifted(accepted, 25)));
    expect(compareAcceptedDupes(committed, tree)).toEqual([]);
  });

  it('keys it the same after a rename, and after the whole group moves file', () => {
    const renamed = group(HELPER, [
      { file: 'src/ui/components/TableShell.vue', start: 120 },
      { file: 'src/ui/components/PlayShell.vue', start: 88 },
    ]);
    expect(cloneGroupKey(renamed)).toBe(cloneGroupKey(accepted));
  });

  it('keys it the same when two instances swap places in one file', () => {
    const oneOrder = group(HELPER, [
      { file: 'src/a.ts', start: 10 },
      { file: 'src/a.ts', start: 200 },
    ]);
    const other = group(HELPER, [
      { file: 'src/a.ts', start: 200 },
      { file: 'src/a.ts', start: 10 },
    ]);
    expect(cloneGroupKey(other)).toBe(cloneGroupKey(oneOrder));
  });

  it('records where the debt is and how big it is, for a reader', () => {
    const { accepted: recorded } = acceptedFromScan(scan(accepted));
    expect(recorded).toEqual([
      {
        content: cloneGroupKey(accepted),
        lines: 3,
        files: ['src/ui/components/GameShell.vue', 'src/ui/components/PlayShell.vue'],
      },
    ]);
  });
});

describe('#232: the key still fails on what should fail', () => {
  const accepted = group(HELPER, [
    { file: 'src/a.ts', start: 10 },
    { file: 'src/b.ts', start: 40 },
  ]);
  const committed = acceptedFromScan(scan(accepted));

  it('reports a clone pasted into one more place as new', () => {
    const spread = group(HELPER, [
      { file: 'src/a.ts', start: 10 },
      { file: 'src/b.ts', start: 40 },
      { file: 'src/c.ts', start: 7 },
    ]);
    const drift = compareAcceptedDupes(committed, acceptedFromScan(scan(spread)));
    expect(drift.map((entry) => entry.direction).sort()).toEqual(['gone', 'new']);
  });

  it('reports edited duplication as new rather than moved', () => {
    const edited = group(`${HELPER}\n// and a line nobody accepted`, [
      { file: 'src/a.ts', start: 10 },
      { file: 'src/b.ts', start: 40 },
    ]);
    const drift = compareAcceptedDupes(committed, acceptedFromScan(scan(edited)));
    expect(drift.filter((entry) => entry.direction === 'new')).toHaveLength(1);
    expect(drift.filter((entry) => entry.direction === 'gone')).toHaveLength(1);
  });

  it('reports brand new duplication as new', () => {
    const extra = group(OTHER, [
      { file: 'docs/one.test.ts', start: 5 },
      { file: 'docs/two.test.ts', start: 9 },
    ]);
    const drift = compareAcceptedDupes(committed, acceptedFromScan(scan(accepted, extra)));
    expect(drift).toEqual([
      { direction: 'new', content: cloneGroupKey(extra), lines: 1, files: ['docs/one.test.ts', 'docs/two.test.ts'] },
    ]);
  });

  it('reports accepted debt that has been paid off', () => {
    const drift = compareAcceptedDupes(committed, acceptedFromScan(scan()));
    expect(drift).toEqual([
      { direction: 'gone', content: cloneGroupKey(accepted), lines: 3, files: ['src/a.ts', 'src/b.ts'] },
    ]);
  });

  it('counts multiplicity, so accepting one identical group does not accept two', () => {
    const twin = group(HELPER, [
      { file: 'src/x.ts', start: 1 },
      { file: 'src/y.ts', start: 1 },
    ]);
    const drift = compareAcceptedDupes(committed, acceptedFromScan(scan(accepted, twin)));
    expect(drift).toHaveLength(1);
    expect(drift[0].direction).toBe('new');
  });
});

describe('#232: what the reports tell a person to do', () => {
  const newDrift = describeDupesDrift([
    { direction: 'new', content: 'abc123', lines: 12, files: ['src/a.ts', 'src/b.ts'] },
  ]);

  it('never offers a regeneration command for duplication nothing accepted', () => {
    expect(newDrift).toContain('src/a.ts, src/b.ts');
    expect(newDrift).toContain('Fix the duplication');
    expect(newDrift).not.toMatch(/fallow dupes --save-baseline/);
  });

  it('does not offer discarding the RECORD as the ordinary remedy (#256)', () => {
    expect(newDrift).not.toMatch(/delete[^\n]*\.fallow-dupes-accepted\.json/i);
    expect(newDrift).not.toContain('--rekey-dupes');
    expect(newDrift).toContain('NOT the ordinary remedy');
  });

  it('names the command that drops an allowance whose duplication is gone (#353)', () => {
    const goneDrift = describeDupesDrift([
      { direction: 'gone', content: '103f43d310cad331', lines: 26, files: ['src/engine/action/action-builder.ts'] },
    ]);
    expect(goneDrift).toContain('103f43d310cad331');
    expect(goneDrift).toContain('src/engine/action/action-builder.ts');
    expect(goneDrift).toContain('boardsmith audit --rekey-dupes');
  });

  it('reports moved addresses as work already done, not as an instruction (#256)', () => {
    const report = describeReaddressed(6);
    expect(report).toContain('Re-addressed 6 accepted clone groups');
    expect(report).toContain('The duplication itself is unchanged');
    expect(report).toContain('no debt was forgiven');
    expect(report).toContain('.fallow-dupes-baseline.json');
    expect(report).not.toContain('--rekey-dupes');
  });
});

describe('the accepted record is in the same order on every machine (#853)', () => {
  it('orders groups with the same content by file path code unit, not by locale', () => {
    const upper = group(OTHER, [{ file: 'src/B.ts', start: 1 }, { file: 'src/C.ts', start: 1 }]);
    const lower = group(OTHER, [{ file: 'src/a.ts', start: 1 }, { file: 'src/c.ts', start: 1 }]);
    const files = acceptedFromScan(scan(lower, upper)).accepted.map((entry) => entry.files[0]);
    expect(files).toEqual(['src/B.ts', 'src/a.ts']);
  });
});
