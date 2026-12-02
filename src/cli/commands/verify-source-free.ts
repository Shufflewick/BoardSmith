import { resolve } from 'node:path';
import { styleText } from 'node:util';
import {
  computeVerificationScope,
  SCOPE_CODE_ONLY,
  SCOPE_FULL,
  type ScopeReason,
} from './chunk-provenance.js';
import { projectDirOption } from '../lib/user-path.js';

export interface UncheckedDefectClass {
  defectClass: string;
  wouldHaveBeenCaughtBy: string;
}

export interface SourceFreeCheck {
  command: string;
  checkId: string;
}

export interface VerifyPipelineStep {
  step: number;
  id: string;
  title: string;
  sourceFreeBehavior: 'runs' | 'skipped';
  unchecked: UncheckedDefectClass[];
  check?: SourceFreeCheck;
}

export const VERIFY_PIPELINE_STEPS: readonly VerifyPipelineStep[] = Object.freeze([
  {
    step: 0,
    id: 'state-detection-and-lock',
    title: 'State Detection and Lock (VERIFY-01)',
    sourceFreeBehavior: 'runs',
    unchecked: [],
  },
  {
    step: 1,
    id: 'source-resolution',
    title: 'Source Resolution (VERIFY-01)',
    sourceFreeBehavior: 'runs',
    unchecked: [],
  },
  {
    step: 2,
    id: 'staging-run-and-re-transcription',
    title: 'Staging Run and Re-Transcription (VERIFY-02, VERIFY-07, VERIFY-08)',
    sourceFreeBehavior: 'skipped',
    unchecked: [
      {
        defectClass:
          'rulebook-fidelity drift between the live rules text and the source rulebook',
        wouldHaveBeenCaughtBy: 'the staging-dispatch re-transcription pass',
      },
    ],
  },
  {
    step: 3,
    id: 'classification',
    title: 'Classification (VERIFY-03, VERIFY-07)',
    sourceFreeBehavior: 'skipped',
    unchecked: [
      {
        defectClass: 'wording-change-versus-rules-change discrimination in the live text',
        wouldHaveBeenCaughtBy: 'the classification-dispatch pairwise comparison',
      },
    ],
  },
  {
    step: 4,
    id: 'adjudication-gate-and-impact-map',
    title: 'Adjudication Gate and Impact Map (VERIFY-04, VERIFY-05, VERIFY-06)',
    sourceFreeBehavior: 'skipped',
    unchecked: [
      {
        defectClass: 'unadjudicated contradictions and cross-chunk rules-staleness',
        wouldHaveBeenCaughtBy: 'the adjudication gate and its impact map',
      },
    ],
  },
  {
    step: 5,
    id: 'ruling-re-check',
    title: 'Ruling Re-Check (CHECK-01)',
    sourceFreeBehavior: 'skipped',
    unchecked: [
      {
        defectClass: 'a recorded ruling that no longer matches the current source',
        wouldHaveBeenCaughtBy: 'the ruling-recheck dispatch against fresh staged text',
      },
    ],
  },
  {
    step: 6,
    id: 'repair-dispatch',
    title: 'Repair Dispatch (CHECK-02)',
    sourceFreeBehavior: 'skipped',
    unchecked: [
      {
        defectClass: 'a stale chunk left unrepaired through the build-pipeline audit lenses',
        wouldHaveBeenCaughtBy: 'the repair-dispatch audit-and-repair loop',
      },
    ],
  },
  {
    step: 7,
    id: 'derived-line-re-check',
    title: 'Derived-Line Re-Check (CHECK-04)',
    sourceFreeBehavior: 'runs',
    unchecked: [],
    check: { command: 'verify-derive-check', checkId: 'CHECK-04' },
  },
  {
    step: 8,
    id: 'worked-example-replay',
    title: 'Worked-Example Replay (CHECK-06)',
    sourceFreeBehavior: 'runs',
    unchecked: [],
    check: { command: 'verify-example-replay', checkId: 'CHECK-06' },
  },
  {
    step: 9,
    id: 'close',
    title: 'Close (VERIFY-02)',
    sourceFreeBehavior: 'runs',
    unchecked: [],
  },
] as const);

export const SOURCE_FREE_ADDITIONAL_CHECKS: readonly SourceFreeCheck[] = Object.freeze([
  { command: 'trace-check', checkId: 'CHECK-03' },
  { command: 'drift-check', checkId: 'CHECK-05' },
] as const);

export interface SourceFreeUncheckedEntry extends UncheckedDefectClass {
  stepId: string;
}

export interface SourceFreeReport {
  sourceFree: boolean;
  scope: typeof SCOPE_FULL | typeof SCOPE_CODE_ONLY;
  reason?: ScopeReason;
  stepsRun: VerifyPipelineStep[];
  stepsSkipped: VerifyPipelineStep[];
  uncheckedDefectClasses: SourceFreeUncheckedEntry[];
  checksRun: SourceFreeCheck[];
}

// Takes only projectDir: source-free mode follows disk state, never a caller's claim, so do not add an override.
export async function computeSourceFreeReport(projectDir: string): Promise<SourceFreeReport> {
  const verificationScope = await computeVerificationScope(projectDir);
  const sourceFree = verificationScope.scope === SCOPE_CODE_ONLY;

  const stepsSkippedAll = VERIFY_PIPELINE_STEPS.filter(
    (s) => s.sourceFreeBehavior === 'skipped',
  ).slice();

  const stepsRun = sourceFree
    ? VERIFY_PIPELINE_STEPS.filter((s) => s.sourceFreeBehavior === 'runs').slice()
    : VERIFY_PIPELINE_STEPS.slice();
  const stepsSkipped = sourceFree ? stepsSkippedAll : [];
  const uncheckedDefectClasses: SourceFreeUncheckedEntry[] = sourceFree
    ? stepsSkippedAll.flatMap((step) =>
        step.unchecked.map((entry) => ({ ...entry, stepId: step.id })),
      )
    : [];

  const checksRun: SourceFreeCheck[] = [
    ...SOURCE_FREE_ADDITIONAL_CHECKS,
    ...VERIFY_PIPELINE_STEPS.filter((s) => s.check).map((s) => s.check as SourceFreeCheck),
  ];

  return {
    sourceFree,
    scope: verificationScope.scope,
    reason: verificationScope.reason,
    stepsRun,
    stepsSkipped,
    uncheckedDefectClasses,
    checksRun,
  };
}

export interface VerifySourceFreeCheckOptions {
  project?: string;
  json?: boolean;
}

export async function verifySourceFreeCheckCommand(
  options: VerifySourceFreeCheckOptions = {},
): Promise<SourceFreeReport> {
  const projectDir = projectDirOption(options.project);
  const report = await computeSourceFreeReport(projectDir);

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    return report;
  }

  if (report.sourceFree) {
    console.log(
      styleText('yellow',
        `⚠ Source-free mode — scope: ${report.scope}${
          report.reason ? ` (${report.reason})` : ''
        }`,
      ),
    );
    console.log(
      `  ${report.stepsRun.length} of ${VERIFY_PIPELINE_STEPS.length} pipeline step(s) run; ` +
        `${report.stepsSkipped.length} skipped for lack of input.`,
    );
    console.log(`  ${report.checksRun.length} source-free check(s) still run:`);
    for (const check of report.checksRun) {
      console.log(`    - ${check.command} (${check.checkId})`);
    }
    console.log(`  ${report.uncheckedDefectClasses.length} defect class(es) go unchecked:`);
    for (const entry of report.uncheckedDefectClasses) {
      console.log(`    - ${entry.defectClass} — would have been caught by ${entry.wouldHaveBeenCaughtBy}`);
    }
  } else {
    console.log(styleText('green', `✓ Full scope — every pipeline step runs; nothing is skipped.`));
    console.log(`  ${report.checksRun.length} source-free check(s) among the steps that ran:`);
    for (const check of report.checksRun) {
      console.log(`    - ${check.command} (${check.checkId})`);
    }
  }

  return report;
}
