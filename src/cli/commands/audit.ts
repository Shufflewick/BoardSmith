import { styleText } from 'node:util';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { requireBoardsmithWorkspace } from '../lib/project-context.js';
import { fallowCommandLine, runTool, runToolCapturingStdout } from '../lib/run-tool.js';
import {
  compareHealthBaselines,
  describeBaselineDrift,
  type HealthBaseline,
} from '../lib/health-baseline.js';
import {
  ACCEPTED_DUPES_FILE,
  DUPES_BASELINE_FILE,
  acceptedFromScan,
  compareAcceptedDupes,
  describeDupesDrift,
  describeReaddressed,
  type AcceptedDupes,
  type DupesScan,
} from '../lib/dupes-baseline.js';
import { githubIssueTracker, sweepDuplicateExports } from '../lib/duplicate-export-sweep.js';
import {
  JSCPD_REPORT_FILE,
  TEMPLATE_DUPES_FILE,
  describeEmptyScan,
  describeTemplateDrift,
  isJscpdReport,
  jscpdTemplateArgs,
  templateScan,
} from '../lib/template-dupes.js';

export interface AuditOptions {
  changes?: boolean;
  duplication?: boolean;
  healthBaseline?: boolean;
  dupesBaseline?: boolean;
  since?: string;
  backlog?: boolean;
  rekeyDupes?: boolean;
  sweep?: boolean;
  fileIssue?: boolean;
}

const HEALTH_BASELINE_FILE = '.fallow-health-baseline.json';

type SaveHealthBaseline = (path: string, cwd: string) => Promise<number>;

const saveHealthBaselineWithFallow: SaveHealthBaseline = (path, cwd) =>
  runTool('fallow', ['health', '--save-baseline', path], { cwd });

export async function runHealthBaselineCheck(
  cwd: string,
  saveBaseline: SaveHealthBaseline = saveHealthBaselineWithFallow,
): Promise<{ code: number; report: string; skipped?: true }> {
  const committedPath = join(cwd, HEALTH_BASELINE_FILE);
  if (!existsSync(committedPath)) {
    return {
      code: 0,
      skipped: true,
      report: `Skipped: this project keeps no ${HEALTH_BASELINE_FILE}, so there is nothing to drift.`,
    };
  }

  const scratch = mkdtempSync(join(tmpdir(), 'boardsmith-health-'));
  const freshPath = join(scratch, 'fresh-baseline.json');
  try {
    // fallow health exits non-zero on this repo's backlog yet still writes the baseline, so the file is the signal, not the exit code.
    const code = await saveBaseline(freshPath, cwd);
    if (!existsSync(freshPath)) {
      return {
        code: 1,
        report:
          `\`fallow health --save-baseline\` wrote no baseline to compare against `
          + `(exit ${code}), so drift in ${HEALTH_BASELINE_FILE} cannot be ruled out.`,
      };
    }

    const committed = JSON.parse(readFileSync(committedPath, 'utf-8')) as HealthBaseline;
    const fresh = JSON.parse(readFileSync(freshPath, 'utf-8')) as HealthBaseline;
    const drift = compareHealthBaselines(committed, fresh);

    if (drift.length === 0) {
      return { code: 0, report: `${HEALTH_BASELINE_FILE} still describes this tree.` };
    }
    return { code: 1, report: describeBaselineDrift(drift, cwd) };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

type ScanDupes = (baselinePath: string, cwd: string) => Promise<{ code: number; stdout: string }>;

const scanDupesWithFallow: ScanDupes = (baselinePath, cwd) =>
  runToolCapturingStdout(
    'fallow',
    ['dupes', '--format', 'json', '--quiet', '--save-baseline', baselinePath],
    { cwd },
  );

interface DupesReading {
  accepted: AcceptedDupes;
  baseline: string;
}

async function readDupes(
  cwd: string,
  scan: ScanDupes,
): Promise<{ reading: DupesReading } | { failure: string }> {
  const scratch = mkdtempSync(join(tmpdir(), 'boardsmith-dupes-'));
  const baselinePath = join(scratch, 'fresh-baseline.json');
  try {
    // fallow dupes exits non-zero past a threshold yet still reports and writes the baseline, so the output is the signal.
    const { code, stdout } = await scan(baselinePath, cwd);
    let parsed: unknown;
    try {
      parsed = JSON.parse(stdout);
    } catch {
      parsed = undefined;
    }
    const groups = (parsed as DupesScan | undefined)?.clone_groups;
    if (!Array.isArray(groups) || !existsSync(baselinePath)) {
      return {
        failure:
          `\`fallow dupes\` exited ${code} without a readable report or baseline, so drift in `
          + `${ACCEPTED_DUPES_FILE} cannot be ruled out.\n`
          + `Run \`${fallowCommandLine(['dupes'], cwd)}\` here to see what it says.`,
      };
    }
    return {
      reading: {
        accepted: acceptedFromScan({ clone_groups: groups }),
        baseline: readFileSync(baselinePath, 'utf-8'),
      },
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const asJson = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

function writeDerived(cwd: string, reading: DupesReading): void {
  writeFileSync(join(cwd, ACCEPTED_DUPES_FILE), asJson(reading.accepted));
  writeFileSync(join(cwd, DUPES_BASELINE_FILE), reading.baseline);
}

// Re-addresses only after the content matched exactly, so it can never accept a clone group the record did not already accept (#256).
export async function runDupesBaselineCheck(
  cwd: string,
  scan: ScanDupes = scanDupesWithFallow,
): Promise<{ code: number; report: string; skipped?: true }> {
  const acceptedPath = join(cwd, ACCEPTED_DUPES_FILE);
  if (!existsSync(acceptedPath)) {
    return {
      code: 0,
      skipped: true,
      report: `Skipped: this project keeps no ${ACCEPTED_DUPES_FILE}, so there is nothing to drift.`,
    };
  }

  const read = await readDupes(cwd, scan);
  if ('failure' in read) return { code: 1, report: read.failure };

  const committed = JSON.parse(readFileSync(acceptedPath, 'utf-8')) as AcceptedDupes;
  const drift = compareAcceptedDupes(committed, read.reading.accepted);
  if (drift.length > 0) return { code: 1, report: describeDupesDrift(drift) };

  const baselinePath = join(cwd, DUPES_BASELINE_FILE);
  const moved = Math.max(
    misaddressedGroups(existsSync(baselinePath) ? readFileSync(baselinePath, 'utf-8') : '', read.reading.baseline),
    movedEntries(committed, read.reading.accepted),
  );
  if (moved === 0) {
    return {
      code: 0,
      report: `${ACCEPTED_DUPES_FILE} and ${DUPES_BASELINE_FILE} still describe this tree.`,
    };
  }

  writeDerived(cwd, read.reading);
  return { code: 0, report: describeReaddressed(moved) };
}

function addressesIn(baseline: string): string[] {
  if (baseline === '') return [];
  const parsed = JSON.parse(baseline) as { clone_groups?: unknown };
  return Array.isArray(parsed.clone_groups) ? (parsed.clone_groups as string[]) : [];
}

function misaddressedGroups(committed: string, fresh: string): number {
  const known = new Set(addressesIn(committed));
  return addressesIn(fresh).filter((address) => !known.has(address)).length;
}

function movedEntries(committed: AcceptedDupes, fresh: AcceptedDupes): number {
  const shape = (groups: AcceptedDupes): string[] =>
    (groups.accepted ?? []).map((group) => `${group.content}|${group.lines}|${group.files.join(',')}`).sort();
  const was = shape(committed);
  const is = shape(fresh);
  return is.filter((entry, index) => entry !== was[index]).length;
}

export async function rekeyDupesBaseline(
  cwd: string,
  scan: ScanDupes = scanDupesWithFallow,
): Promise<{ code: number; report: string }> {
  const read = await readDupes(cwd, scan);
  if ('failure' in read) return { code: 1, report: read.failure };

  const acceptedPath = join(cwd, ACCEPTED_DUPES_FILE);
  const born = !existsSync(acceptedPath);
  const groups = (n: number): string => `${n} accepted clone ${n === 1 ? 'group' : 'groups'}`;
  const count = read.reading.accepted.accepted.length;
  if (born) {
    writeDerived(cwd, read.reading);
    return {
      code: 0,
      report:
        `Recorded ${count} clone ${count === 1 ? 'group' : 'groups'} as this tree's accepted `
        + `duplication, in ${ACCEPTED_DUPES_FILE} and ${DUPES_BASELINE_FILE}.`,
    };
  }

  const committed = JSON.parse(readFileSync(acceptedPath, 'utf-8')) as AcceptedDupes;
  const drift = compareAcceptedDupes(committed, read.reading.accepted);
  if (drift.some((entry) => entry.direction === 'new')) {
    return {
      code: 1,
      report:
        'Nothing was written. Re-keying only re-addresses debt whose CONTENT still '
        + 'matches, and drops accepted debt that is gone. This tree holds duplication '
        + 'the record does not accept:\n\n'
        + describeDupesDrift(drift),
    };
  }

  writeDerived(cwd, read.reading);
  const dropped = drift.length;
  return {
    code: 0,
    report:
      (dropped > 0 ? `Dropped ${groups(dropped)} whose duplication is gone. ` : '')
      + `Re-addressed ${groups(count)}; every one matched by content, so no debt was forgiven.`,
  };
}

type ScanTemplates = (outputDir: string, cwd: string) => Promise<number>;

const scanTemplatesWithJscpd: ScanTemplates = async (outputDir, cwd) =>
  (await runToolCapturingStdout('jscpd', jscpdTemplateArgs(outputDir), { cwd })).code;

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    return undefined;
  }
}

interface TemplateReading {
  fresh: AcceptedDupes;
  sources: number;
  recorded: string | null;
  drift: ReturnType<typeof compareAcceptedDupes>;
}

async function readTemplateDupes(
  cwd: string,
  scan: ScanTemplates,
): Promise<TemplateReading | { failure: string }> {
  const scratch = mkdtempSync(join(tmpdir(), 'boardsmith-jscpd-'));
  let code: number;
  let parsed: unknown;
  try {
    code = await scan(scratch, cwd);
    parsed = readJson(join(scratch, JSCPD_REPORT_FILE));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  // jscpd 5.3.2 exits 0 unless a gate it was given fires; this run gives none, so any other code means the scan failed.
  if (code !== 0 || !isJscpdReport(parsed)) {
    return {
      failure:
        `jscpd exited ${code} without a readable report, so template duplication against `
        + `${TEMPLATE_DUPES_FILE} cannot be ruled out.\n`
        + 'jscpd prints its own error above this line.',
    };
  }
  const fresh = acceptedFromScan(templateScan(parsed, cwd));
  const recordPath = join(cwd, TEMPLATE_DUPES_FILE);
  const recorded = existsSync(recordPath) ? readFileSync(recordPath, 'utf-8') : null;
  const committed: AcceptedDupes = recorded === null ? { accepted: [] } : (JSON.parse(recorded) as AcceptedDupes);
  return { fresh, sources: parsed.statistics.total.sources, recorded, drift: compareAcceptedDupes(committed, fresh) };
}

export async function runTemplateDupesCheck(
  cwd: string,
  scan: ScanTemplates = scanTemplatesWithJscpd,
): Promise<{ code: number; report: string; nothingToCheck?: boolean }> {
  const read = await readTemplateDupes(cwd, scan);
  if ('failure' in read) return { code: 1, report: read.failure };
  if (read.drift.length > 0) {
    return { code: 1, report: describeTemplateDrift(read.drift, read.recorded !== null) };
  }
  const fresh = asJson(read.fresh);
  if (read.recorded !== null && read.recorded !== fresh) {
    writeFileSync(join(cwd, TEMPLATE_DUPES_FILE), fresh);
    return {
      code: 0,
      report:
        `Re-addressed ${TEMPLATE_DUPES_FILE}: every clone matched by content, so no debt was `
        + 'forgiven; only the files it names moved. Commit it with your change.',
    };
  }
  if (read.sources === 0) {
    return {
      code: 0,
      nothingToCheck: true,
      report: describeEmptyScan(read.sources),
    };
  }
  if (read.recorded === null) {
    return { code: 0, report: `No Vue template or style duplication, so no ${TEMPLATE_DUPES_FILE} is needed.` };
  }
  return { code: 0, report: `${TEMPLATE_DUPES_FILE} still describes this tree's template duplication.` };
}

export async function rekeyTemplateDupes(
  cwd: string,
  scan: ScanTemplates = scanTemplatesWithJscpd,
): Promise<{ code: number; report: string }> {
  const read = await readTemplateDupes(cwd, scan);
  if ('failure' in read) return { code: 1, report: read.failure };
  const count = (n: number) => `${n} template ${n === 1 ? 'clone' : 'clones'}`;
  if (read.recorded !== null && read.drift.some((entry) => entry.direction === 'new')) {
    return {
      code: 1,
      report:
        `Nothing was written to ${TEMPLATE_DUPES_FILE}. Re-keying only drops accepted `
        + 'duplication that is gone. This tree holds template duplication the record does not accept:\n\n'
        + describeTemplateDrift(read.drift, true),
    };
  }
  writeFileSync(join(cwd, TEMPLATE_DUPES_FILE), asJson(read.fresh));
  return {
    code: 0,
    report:
      read.recorded === null
        ? `Recorded ${count(read.fresh.accepted.length)} as this tree's accepted duplication, in ${TEMPLATE_DUPES_FILE}.`
        : `Dropped ${count(read.drift.length)} whose duplication is gone from ${TEMPLATE_DUPES_FILE}; no debt was forgiven.`,
  };
}

type AuditOutcome = 'pass' | 'fail' | 'nothing-to-check' | 'skipped';

interface FallowAuditRunner {
  capture: (args: string[]) => Promise<{ code: number; stdout: string }>;
  stream: (args: string[]) => Promise<number>;
  rerun: string;
}

const fallowAuditRunner = (cwd: string): FallowAuditRunner => ({
  capture: (args) => runToolCapturingStdout('fallow', ['audit', ...args], { cwd }),
  stream: (args) => runTool('fallow', ['audit', ...args], { cwd }),
  rerun: fallowCommandLine(['audit'], cwd),
});

interface FallowAuditReport {
  verdict: string;
  changed_files_count: number;
  base_ref: string;
}

function isFallowAuditReport(value: unknown): value is FallowAuditReport {
  const report = value as Partial<FallowAuditReport> | null;
  return (
    typeof report === 'object'
    && report !== null
    && typeof report.verdict === 'string'
    && typeof report.changed_files_count === 'number'
    && typeof report.base_ref === 'string'
  );
}

const files = (n: number) => `${n} changed file${n === 1 ? '' : 's'}`;

export async function runChangedFilesAudit(
  runner: FallowAuditRunner,
  since?: string,
): Promise<{ outcome: AuditOutcome; report: string }> {
  const scope = since ? ['--changed-since', since] : [];
  const { code, stdout } = await runner.capture([...scope, '--format', 'json', '--quiet']);

  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    parsed = undefined;
  }
  if (!isFallowAuditReport(parsed)) {
    return {
      outcome: 'fail',
      report:
        `\`fallow audit\` exited ${code} without a readable JSON verdict, so nothing was audited.\n`
        + `Run \`${runner.rerun}\` here to see what it reported.`,
    };
  }

  if (parsed.changed_files_count === 0) {
    return {
      outcome: 'nothing-to-check',
      report:
        `No files changed against ${parsed.base_ref}, so this audit checked nothing.\n`
        + 'Audit a wider range with `boardsmith audit --since <ref>`, or report the whole '
        + 'repository with `boardsmith audit --backlog`.',
    };
  }

  const scoped = `${files(parsed.changed_files_count)} vs ${parsed.base_ref}`;
  if (parsed.verdict === 'pass') {
    return {
      outcome: 'pass',
      report: `No new findings in ${scoped} (the repo's baselines applied).`,
    };
  }

  await runner.stream(scope);

  // Only fallow's own `fail` blocks; promoting `warn` would invent a stricter rule and gate on noise people learn to ignore.
  return {
    outcome: parsed.verdict === 'fail' ? 'fail' : 'pass',
    report: `fallow audit verdict: ${parsed.verdict} — ${scoped}.`,
  };
}

interface Audit {
  name: string;
  run: (cwd: string) => Promise<AuditOutcome>;
}

const outcomeOf = (code: number): AuditOutcome => (code === 0 ? 'pass' : 'fail');

function buildAudits(
  options: AuditOptions,
): Record<'changes' | 'duplication' | 'healthBaseline' | 'dupesBaseline', Audit> {
  return {
    changes: {
      name: 'changed files',
      run: async (cwd) => {
        const { outcome, report } = await runChangedFilesAudit(fallowAuditRunner(cwd), options.since);
        console.log(outcome === 'pass' ? styleText('dim', report) : styleText('yellow', report));
        return outcome;
      },
    },
    duplication: {
      name: 'template duplication',
      run: async (cwd) => {
        const { code, report, nothingToCheck } = await runTemplateDupesCheck(cwd);
        console.log(code === 0 && !nothingToCheck ? styleText('dim', report) : styleText('yellow', report));
        return nothingToCheck ? 'nothing-to-check' : outcomeOf(code);
      },
    },
    healthBaseline: {
      name: 'health baseline',
      run: async (cwd) => {
        const { code, report, skipped } = await runHealthBaselineCheck(cwd);
        console.log(code === 0 && !skipped ? styleText('dim', report) : styleText('yellow', report));
        return skipped ? 'skipped' : outcomeOf(code);
      },
    },
    dupesBaseline: {
      name: 'dupes baseline',
      run: async (cwd) => {
        const { code, report, skipped } = await runDupesBaselineCheck(cwd);
        console.log(code === 0 && !skipped ? styleText('dim', report) : styleText('yellow', report));
        return skipped ? 'skipped' : outcomeOf(code);
      },
    },
  };
}

async function reportBacklog(cwd: string): Promise<void> {
  console.log(styleText('cyan', '\nWhole-repository dead-code backlog...\n'));
  await runTool('fallow', [], { cwd });
  console.log(
    styleText('yellow',
      '\nThis is a report of the whole repository, baselines set aside — not a verdict on '
      + 'your change.\nThe gate is `boardsmith audit`; see docs/fallow-gate.md.\n',
    ),
  );
}

async function backlogAction(cwd: string, conflicting: boolean): Promise<void> {
  if (conflicting) {
    console.error(styleText('red', 'Error: --backlog is a whole-repository report, not one of the gate\'s checks.'));
    console.error(styleText('dim', 'Run `boardsmith audit --backlog` on its own.'));
    process.exit(1);
  }
  await reportBacklog(cwd);
}

async function sweepAction(cwd: string, conflicting: boolean, fileIssue: boolean): Promise<void> {
  if (conflicting) {
    console.error(styleText('red', 'Error: --sweep is a whole-repository report, not one of the gate\'s checks.'));
    console.error(styleText('dim', 'Run `boardsmith audit --sweep` on its own, optionally with --file-issue.'));
    process.exit(1);
  }
  console.log(styleText('cyan', '\nSweeping the whole repository for duplicate exports...\n'));
  const { code, report } = await sweepDuplicateExports(cwd, {
    tracker: fileIssue ? githubIssueTracker(cwd) : undefined,
  });
  console.log(code === 0 ? styleText('yellow', report) : styleText('red', report));
  console.log('');
  if (code !== 0) process.exit(code);
}

// Runs alone: auditing against a duplication baseline this same run rewrote would grade its own homework.
async function rekeyAction(cwd: string, conflicting: boolean): Promise<void> {
  if (conflicting) {
    console.error(styleText('red', 'Error: --rekey-dupes rewrites the duplication baseline, it does not audit.'));
    console.error(styleText('dim', 'Run `boardsmith audit --rekey-dupes` on its own, then `boardsmith audit`.'));
    process.exit(1);
  }
  let failed = false;
  for (const rekey of [rekeyDupesBaseline, rekeyTemplateDupes]) {
    const { code, report } = await rekey(cwd);
    console.log(code === 0 ? styleText('green', report) : styleText('yellow', report));
    failed ||= code !== 0;
  }
  if (failed) process.exit(1);
}

// dupesBaseline runs first because it re-addresses the file `changes` reads; the other order reproduces the false block of #232.
export const AUDIT_ORDER = ['dupesBaseline', 'changes', 'duplication', 'healthBaseline'] as const;

function selectedAudits(options: AuditOptions, selectors: boolean): Audit[] {
  const all = buildAudits(options);
  return AUDIT_ORDER.filter((key) => !selectors || options[key]).map((key) => all[key]);
}

async function runAudits(
  cwd: string,
  audits: readonly Audit[],
): Promise<{ failed: string[]; checked: string[]; skipped: string[] }> {
  const failed: string[] = [];
  const checked: string[] = [];
  const skipped: string[] = [];
  for (const audit of audits) {
    console.log(styleText('cyan', `\nAuditing ${audit.name}...\n`));
    const outcome = await audit.run(cwd);
    if (outcome === 'fail') failed.push(audit.name);
    if (outcome === 'skipped') skipped.push(audit.name);
    else if (outcome !== 'nothing-to-check') checked.push(audit.name);
  }
  return { failed, checked, skipped };
}

export async function auditCommand(options: AuditOptions): Promise<void> {
  const cwd = process.cwd();

  requireBoardsmithWorkspace(cwd);

  const selectors = Boolean(
    options.changes || options.duplication || options.healthBaseline || options.dupesBaseline,
  );

  if (options.sweep) {
    return sweepAction(
      cwd,
      selectors || Boolean(options.since) || Boolean(options.backlog) || Boolean(options.rekeyDupes),
      Boolean(options.fileIssue),
    );
  }
  if (options.fileIssue) {
    console.error(styleText('red', 'Error: --file-issue files what --sweep finds, so it needs --sweep.'));
    console.error(styleText('dim', 'Run `boardsmith audit --sweep --file-issue`.'));
    process.exit(1);
  }
  if (options.backlog) {
    return backlogAction(cwd, selectors || Boolean(options.since) || Boolean(options.rekeyDupes));
  }
  if (options.rekeyDupes) return rekeyAction(cwd, selectors || Boolean(options.since));

  const { failed, checked, skipped } = await runAudits(cwd, selectedAudits(options, selectors));

  if (failed.length > 0) {
    console.error(styleText('red', `\nAudit reported findings: ${failed.join(', ')}\n`));
    process.exit(1);
  }

  const { clean, line } = auditVerdict(checked, skipped);
  console.log(styleText(clean ? 'green' : 'yellow', `\n${line}\n`));
}

export function auditVerdict(checked: readonly string[], skipped: readonly string[]): { clean: boolean; line: string } {
  const skips = skipped.length > 0 ? ` Skipped: ${skipped.join(', ')} (see above for why).` : '';
  if (checked.length === 0) return { clean: false, line: `Audit checked nothing — no verdict to give.${skips}` };
  if (skips) return { clean: false, line: `Audit passed (${checked.join(', ')}).${skips}` };
  return { clean: true, line: `Audit clean (${checked.join(', ')})` };
}
