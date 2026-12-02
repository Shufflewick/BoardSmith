// A drifted baseline makes the gate blame an unrelated edit for a file's old debt, so drift is reported as its own failure (#159).

import { fallowCommandLine } from './run-tool.js';

interface BaselineCount {
  count: number;
}

export interface HealthBaseline {
  finding_counts: Record<string, Record<string, BaselineCount>>;
  production_coverage_findings?: unknown[];
  target_keys?: string[];
}

export interface BaselineDrift {
  file: string;
  category: string;
  baseline: number;
  current: number;
  direction: 'unrecorded' | 'stale';
}

function countOf(
  counts: Record<string, Record<string, BaselineCount>>,
  file: string,
  category: string,
): number {
  return counts[file]?.[category]?.count ?? 0;
}

export function compareHealthBaselines(
  committed: HealthBaseline,
  fresh: HealthBaseline,
): BaselineDrift[] {
  const committedCounts = committed.finding_counts ?? {};
  const freshCounts = fresh.finding_counts ?? {};
  const files = [...new Set([...Object.keys(committedCounts), ...Object.keys(freshCounts)])].sort();

  const drift: BaselineDrift[] = [];
  for (const file of files) {
    const categories = [
      ...new Set([
        ...Object.keys(committedCounts[file] ?? {}),
        ...Object.keys(freshCounts[file] ?? {}),
      ]),
    ].sort();

    for (const category of categories) {
      const baseline = countOf(committedCounts, file, category);
      const current = countOf(freshCounts, file, category);
      if (baseline === current) continue;
      drift.push({
        file,
        category,
        baseline,
        current,
        direction: current > baseline ? 'unrecorded' : 'stale',
      });
    }
  }
  return drift;
}

export function describeBaselineDrift(drift: BaselineDrift[], cwd: string): string {
  const lines = [
    `The committed .fallow-health-baseline.json no longer describes this tree (${drift.length} drifted ${drift.length === 1 ? 'entry' : 'entries'}).`,
    '',
    'A baseline entry that under-records real debt is what turns one unrelated',
    'edit into a blocked commit: the gate stops excluding that file\'s existing',
    'findings and reports all of them against the change that touched it.',
    '',
  ];

  for (const entry of drift) {
    const shape =
      entry.direction === 'unrecorded'
        ? `baseline forgives ${entry.baseline}, tree has ${entry.current} — the next edit to this file is blocked on debt it did not add`
        : `baseline forgives ${entry.baseline}, tree has ${entry.current} — the allowance outlived the debt`;
    lines.push(`  ${entry.file} · ${entry.category}: ${shape}`);
  }

  lines.push(
    '',
    'Regenerate it from a clean checkout of main:',
    `  ${fallowCommandLine(['health', '--save-baseline', '.fallow-health-baseline.json'], cwd)}`,
    '',
    'See docs/fallow-gate.md — regenerate deliberately, never to turn a red board green.',
  );
  return lines.join('\n');
}
