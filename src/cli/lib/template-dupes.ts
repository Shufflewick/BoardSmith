// jscpd exits 0 whatever it finds, so its report is turned into a content-keyed record that fails on a new clone (#596).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DupesScan, compareAcceptedDupes } from './dupes-baseline.js';
import { toPosix } from './posix-path.js';

export const TEMPLATE_DUPES_FILE = '.jscpd-accepted.json';

const SCAN_ROOT = 'src';

export const JSCPD_REPORT_FILE = 'jscpd-report.json';

const MIN_LINES = 10;
const MIN_TOKENS = 100;

export function jscpdTemplateArgs(outputDir: string): string[] {
  return [
    SCAN_ROOT,
    '--format', 'vue',
    '--min-lines', String(MIN_LINES),
    '--min-tokens', String(MIN_TOKENS),
    '--reporters', 'json',
    '--output', outputDir,
    '--silent',
  ];
}

export function describeEmptyScan(sources: number): string {
  return `jscpd analyzed ${sources} files under ${SCAN_ROOT}/: either there are no .vue files there, `
    + `or none is large enough to analyze (at least ${MIN_LINES} lines and ${MIN_TOKENS} tokens). `
    + 'The template duplication check checked nothing.';
}

// fallow already gates script blocks; counting their clones here too would need two acceptances for one clone.
const SCRIPT_FORMATS = new Set(['javascript', 'typescript', 'jsx', 'tsx']);

interface JscpdLocation {
  name: string;
  start: number;
  end: number;
}

export interface JscpdReport {
  duplicates: {
    format: string;
    lines: number;
    firstFile: JscpdLocation;
    secondFile: JscpdLocation;
  }[];
  statistics: { total: { sources: number } };
}

export function isJscpdReport(value: unknown): value is JscpdReport {
  const report = value as Partial<JscpdReport> | null;
  return Array.isArray(report?.duplicates) && typeof report?.statistics?.total?.sources === 'number';
}

function sourcePath(name: string): string {
  return `${SCAN_ROOT}/${toPosix(name).replace(/\.vue:[\w-]+$/, '.vue')}`;
}

export function templateScan(report: Pick<JscpdReport, 'duplicates'>, cwd: string): DupesScan {
  const sources = new Map<string, string[]>();
  const instance = (location: JscpdLocation) => {
    const file = sourcePath(location.name);
    let lines = sources.get(file);
    if (lines === undefined) {
      lines = readFileSync(join(cwd, file), 'utf-8').split('\n');
      sources.set(file, lines);
    }
    return {
      file,
      start_line: location.start,
      end_line: location.end,
      fragment: lines.slice(location.start - 1, location.end).join('\n'),
    };
  };
  return {
    clone_groups: report.duplicates
      .filter((clone) => !SCRIPT_FORMATS.has(clone.format))
      .map((clone) => ({
        line_count: clone.lines,
        instances: [instance(clone.firstFile), instance(clone.secondFile)],
      })),
  };
}

type TemplateDrift = ReturnType<typeof compareAcceptedDupes>[number];

export function describeTemplateDrift(drift: TemplateDrift[], recordExists: boolean): string {
  const added = drift.filter((entry) => entry.direction === 'new');
  const gone = drift.filter((entry) => entry.direction === 'gone');
  const row = (sign: string, entry: TemplateDrift) =>
    `  ${sign} ${entry.content} · ${entry.lines} lines · ${entry.files.join(', ')}`;
  const lines = [
    `${TEMPLATE_DUPES_FILE} does not match this tree's Vue template and style duplication `
      + `(${added.length} unaccepted, ${gone.length} accepted but absent).`,
    '',
  ];
  if (added.length > 0) {
    lines.push('TEMPLATE DUPLICATION NOTHING HAS ACCEPTED:', '', ...added.map((entry) => row('+', entry)), '');
  }
  if (gone.length > 0) {
    lines.push(
      'ACCEPTED TEMPLATE DUPLICATION THAT IS GONE. The allowance outlived the clone:',
      '',
      ...gone.map((entry) => row('-', entry)),
      '',
      'Drop them with `boardsmith audit --rekey-dupes` and commit the file it rewrites.',
      '',
    );
  }
  lines.push(
    'Fix the duplication, or accept it deliberately. See docs/fallow-gate.md',
    '§ "Vue template duplication is gated by jscpd (#596)".',
  );
  if (!recordExists) {
    lines.push(
      '',
      `This project keeps no ${TEMPLATE_DUPES_FILE} yet. To accept this tree's template`,
      'duplication as it stands, run `boardsmith audit --rekey-dupes`, which creates it.',
    );
  }
  return lines.join('\n');
}
