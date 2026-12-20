import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { styleText } from 'node:util';
import { runToolCapturingStdout } from '../lib/run-tool.js';
import {
  chunkDescribeTitle,
  renderChunkExampleTests,
  type ChunkExampleTests,
} from './example-test-emit.js';
import {
  createExampleReplayRecord,
  recordExampleReplayVerdicts,
  type ExampleReplayRecord,
} from './verify-example-replay.js';
import { readIfExists } from '../lib/read-if-exists.js';
import { projectDirOption } from '../lib/user-path.js';

interface VerifyExampleRunOptions {
  project?: string;
  chunk?: string;
  json?: boolean;
}

interface VerifyExampleRunResult {
  chunk: string;
  relTestFilePath: string;
  records: ExampleReplayRecord[];
}

interface VitestJsonReport {
  testResults: {
    name: string;
    message?: string;
    assertionResults: {
      ancestorTitles: string[];
      title: string;
      status: string;
      failureMessages: string[];
    }[];
  }[];
}

async function runVitestReport(projectDir: string, relTestFilePath: string): Promise<VitestJsonReport> {
  const outDir = await fs.mkdtemp(join(tmpdir(), 'boardsmith-example-run-'));
  const outFile = join(outDir, 'report.json');
  try {
    // The exit code is not the verdict: vitest exits non-zero when a test fails, and a failing test is disagrees, not a tool failure.
    await runToolCapturingStdout(
      'vitest',
      ['run', relTestFilePath, '--reporter=json', `--outputFile=${outFile}`],
      { cwd: projectDir },
    );
    const text = await readIfExists(outFile, (p) => fs.readFile(p, 'utf-8'));
    if (text === undefined) {
      throw new Error(
        `vitest wrote no report for ${relTestFilePath}.\n` +
          `Run \`boardsmith test ${relTestFilePath}\` in the project to see why — usually the ` +
          `project's vitest config does not include tests/examples/.`,
      );
    }
    return JSON.parse(text) as VitestJsonReport;
  } finally {
    await fs.rm(outDir, { recursive: true, force: true });
  }
}

function failureSummary(messages: readonly string[]): string {
  const text = messages.join('\n').replace(/\u001b\[[0-9;]*m/g, '');
  const lines = text.split('\n');
  const stackStart = lines.findIndex((line) => /^\s+at\s/.test(line));
  const summary = (stackStart === -1 ? lines : lines.slice(0, stackStart)).join('\n').trim();
  return summary.length > 0 ? summary : 'The test failed without a message.';
}

const NO_ASSERTIONS_FAILURE = 'Error: expected any number of assertion, but got none';

async function fileResultFor(
  report: VitestJsonReport,
  tests: ChunkExampleTests,
): Promise<VitestJsonReport['testResults'][number]> {
  // Real path on both sides: under a symlinked directory such as macOS's /var, the composed path and vitest's differ.
  const realTestFilePath = await fs.realpath(tests.testFilePath);
  const fileResult = report.testResults.find((r) => resolve(r.name) === realTestFilePath);
  if (!fileResult) {
    throw new Error(
      `vitest did not run ${tests.relTestFilePath}.\n` +
        `Check that the project's vitest config includes tests/examples/, then run this again.`,
    );
  }
  return fileResult;
}

function observeExample(
  record: ChunkExampleTests['executable'][number],
  fileResult: VitestJsonReport['testResults'][number],
  chunkTitle: string,
  relTestFilePath: string,
): ExampleReplayRecord {
  const results = fileResult.assertionResults.filter(
    (a) => a.ancestorTitles[0] === chunkTitle && a.ancestorTitles[1] === record.exampleId,
  );
  const where = `${record.slicePath}:${record.lineNumber}`;
  if (results.length === 0) {
    throw new Error(
      `The test for the worked example at ${where} did not run.\n` +
        `${fileResult.message ? `vitest said: ${fileResult.message}\n` : ''}` +
        `Fix the translated test (re-dispatch the translator and record its return again), ` +
        `emit, and run this again. Nothing was recorded.`,
    );
  }
  const notRun = results.find((a) => a.status !== 'passed' && a.status !== 'failed');
  if (notRun) {
    throw new Error(
      `The test "${notRun.title}" for the worked example at ${where} was ${notRun.status}, so ` +
        `it observed nothing.\nA worked-example test must run. Re-dispatch the translator and ` +
        `record its return again. Nothing was recorded.`,
    );
  }
  const failed = results.filter((a) => a.status === 'failed');
  const unasserted = failed.find((a) => failureSummary(a.failureMessages) === NO_ASSERTIONS_FAILURE);
  if (unasserted) {
    throw new Error(
      `The test "${unasserted.title}" for the worked example at ${where} makes no assertions, so ` +
        `it observed nothing.\nA worked-example test must check the outcome with expect(...). ` +
        `Re-dispatch the translator and record its return again. Nothing was recorded.`,
    );
  }
  const observed = {
    exampleId: record.exampleId,
    slicePath: record.slicePath,
    lineNumber: record.lineNumber,
    lineText: record.lineText,
    kind: record.kind,
    expected: record.expected,
    supportingQuoteLines: [...record.supportingQuoteLines],
    provenance: record.provenance,
    testFilePath: relTestFilePath,
    translation: record.translation,
    extractionHash: record.extractionHash,
    ...(record.evaluatedForChunk ? { evaluatedForChunk: record.evaluatedForChunk } : {}),
  };
  if (failed.length === 0) {
    return createExampleReplayRecord({
      ...observed,
      verdict: 'agrees',
      reason: 'The emitted test passed against the game.',
    });
  }
  return createExampleReplayRecord({
    ...observed,
    verdict: 'disagrees',
    reason: 'The emitted test failed against the game.',
    observed: failureSummary(failed.flatMap((a) => a.failureMessages)),
  });
}

function printRunResult(result: VerifyExampleRunResult): void {
  if (result.records.length === 0) {
    console.log(styleText('green', `✓ ${result.relTestFilePath} has no translated examples to run.`));
    return;
  }
  const disagrees = result.records.filter((r) => r.verdict === 'disagrees');
  console.log(
    styleText('green',
      `✓ Ran ${result.relTestFilePath}: ${result.records.length - disagrees.length} agree, ` +
        `${disagrees.length} disagree.`,
    ),
  );
  for (const record of disagrees) {
    console.log(styleText('yellow', `  ⚠ ${record.slicePath}:${record.lineNumber} — ${record.observed}`));
  }
}

export async function verifyExampleRunCommand(
  options: VerifyExampleRunOptions = {},
): Promise<VerifyExampleRunResult> {
  const projectDir = projectDirOption(options.project);
  if (!options.chunk) {
    throw new Error('verify-example-run requires --chunk <slug>.');
  }
  const chunk = options.chunk;
  const tests = await renderChunkExampleTests(projectDir, chunk);

  const onDisk = await readIfExists(tests.testFilePath, (path) => fs.readFile(path, 'utf-8'));
  if (onDisk !== tests.fileText) {
    throw new Error(
      `${tests.relTestFilePath} is ${onDisk === undefined ? 'missing' : 'out of date with the ledger'}.\n` +
        `Run \`npx --no-install boardsmith-pipeline verify-example-emit --chunk ${chunk}\` first, then run this again.`,
    );
  }

  const result: VerifyExampleRunResult = { chunk, relTestFilePath: tests.relTestFilePath, records: [] };
  if (tests.executable.length > 0) {
    const report = await runVitestReport(projectDir, tests.relTestFilePath);
    const fileResult = await fileResultFor(report, tests);
    const chunkTitle = chunkDescribeTitle(chunk);
    result.records = tests.executable.map((record) =>
      observeExample(record, fileResult, chunkTitle, tests.relTestFilePath),
    );
    await recordExampleReplayVerdicts(projectDir, result.records);
  }

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    printRunResult(result);
  }
  return result;
}
