import { styleText } from 'node:util';
import { ingestGapsCommand, relabelDerivedLines } from './ingest-archive.js';
import { checkSliceSources, describeSliceSourceProblems } from './rulebook-sources.js';
import {
  describeUnanchoredExamples,
  reanchorExampleLedger,
  type ReanchorResult,
} from './verify-example-replay.js';
import { projectDirOption } from '../lib/user-path.js';

// Repairs and then fails on purpose: a report-only check gets ignored, and a silent repair leaves the session holding a stale INDEX.md.
export async function ingestCheckCommand(
  options: { project?: string; json?: boolean } = {},
): Promise<void> {
  const projectDir = projectDirOption(options.project);
  const relabel = await relabelDerivedLines({ project: projectDir, quiet: true });
  const gaps = await ingestGapsCommand({ project: projectDir, skipRelabel: true, quiet: true });
  const examples = await reanchorExampleLedger(projectDir);
  const sources = await checkSliceSources(projectDir);
  const sourcesMissing = sources.unattributed.length > 0 || sources.unrecorded.length > 0;
  const check: IngestCheck = {
    relabel,
    gaps,
    examples,
    sourceProblems: sourcesMissing ? describeSliceSourceProblems(sources) : [],
  };

  if (options.json) {
    const result = {
      repaired: wasRepaired(check),
      relabelled: relabel.relabelled,
      gapsWritten: gaps.gapsWritten,
      reanchoredExamples: examples.moved,
      unanchoredExamples: examples.lost,
      unattributedSlices: sources.unattributed,
      unrecordedSliceSources: sources.unrecorded,
    };
    console.log(JSON.stringify(result, null, 2));
  } else {
    reportIngestCheck(check);
  }

  if (wasRepaired(check) || leftUnrepaired(check)) process.exitCode = 1;
}

interface IngestCheck {
  relabel: Awaited<ReturnType<typeof relabelDerivedLines>>;
  gaps: Awaited<ReturnType<typeof ingestGapsCommand>>;
  examples: ReanchorResult;
  sourceProblems: string[];
}

function wasRepaired(check: IngestCheck): boolean {
  return check.relabel.relabelled > 0 || check.gaps.changed || check.examples.moved.length > 0;
}

function leftUnrepaired(check: IngestCheck): boolean {
  return check.sourceProblems.length > 0 || check.examples.lost.length > 0;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

function reportIngestCheck(check: IngestCheck): void {
  if (!wasRepaired(check) && !leftUnrepaired(check)) {
    const n = check.gaps.gapsWritten;
    console.log(
      styleText('green',
        `✓ Ingest synthesis up to date — ${n} open rules ${plural(n, 'gap', 'gaps')}, no Derived/Visual misfiling`,
      ),
    );
    return;
  }
  if (wasRepaired(check)) reportRepairs(check);
  if (check.sourceProblems.length > 0) {
    console.error(styleText('red', 'rulebook/ slices do not all say which document they came from. NOT repaired:'));
    for (const line of check.sourceProblems) console.error(line);
  }
  if (check.examples.lost.length > 0) {
    console.error(styleText('red', 'Recorded worked examples no longer point at their text. NOT repaired:'));
    for (const line of describeUnanchoredExamples(check.examples.lost)) console.error(line);
  }
}

function reportRepairs({ relabel, gaps, examples }: IngestCheck): void {
  console.error(styleText('yellow', 'rulebook/ was out of sync with its slices. It has been REPAIRED:'));
  if (relabel.relabelled) {
    console.error(
      `  • relabelled ${relabel.relabelled} presentation ${plural(relabel.relabelled, 'line', 'lines')} Derived → Visual`,
    );
    for (const c of relabel.changes) {
      console.error(`      ${styleText('gray', `${c.file}:${c.line}`)} matched "${c.matched}"`);
    }
  }
  if (gaps.changed) {
    console.error(
      `  • rewrote ## Open Rules Gaps from the slices — ${gaps.gapsWritten} ${plural(gaps.gapsWritten, 'entry', 'entries')}`,
    );
  }
  if (examples.moved.length > 0) {
    const n = examples.moved.length;
    console.error(
      `  • moved ${n} recorded worked ${plural(n, 'example', 'examples')} to the line ${plural(n, 'its', 'their')} text is now on:`,
    );
    for (const m of examples.moved) console.error(`      ${m.from} → ${m.to}`);
  }
  console.error('');
  console.error(styleText('yellow', 'Re-read rulebook/INDEX.md before continuing — the copy you have is stale.'));
  console.error(styleText('dim', 'Then re-run `npx --no-install boardsmith-pipeline ingest-check`; it will pass once nothing below is left.'));
}
