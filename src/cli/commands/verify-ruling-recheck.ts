import {
  RULINGS_MD,
  designPath,
  designRulebookDir,
} from '../lib/project-paths.js';
import { promises as fs } from 'node:fs';
import { pathExists, readIfExists } from '../lib/read-if-exists.js';
import { dirname, join } from 'node:path';
import { posixRelative } from '../lib/posix-path.js';
import { styleText } from 'node:util';
import { parseRulings } from './build-manifest.js';
import { allocatedNumber } from '../lib/ledger-entries.js';
import { listFiles } from '../lib/source-files.js';
import {
  fieldWithFenceMarker,
  readFencedJsonLedger,
  writeFencedJsonLedger,
  type FencedJsonLedgerFile,
} from '../lib/fenced-json-ledger.js';
import { withLedgerLock } from '../lib/ledger-lock.js';
import { parsePositiveWholeNumber } from '../../utils/positive-whole-number.js';
import {
  ledgerFilePath,
  latestRunId,
  missingRunMessage,
  readLedgerOrThrow,
  RUN_ID_RE,
  rulingVerdictsLedgerPath,
  stagingSlicesDir,
} from './verify-run.js';
import { projectDirOption } from '../lib/user-path.js';

const RULING_VERDICTS = Object.freeze([
  'still-needed',
  'resolved-by-source',
  'contradicted',
  'undetermined',
] as const);

export type RulingVerdict = (typeof RULING_VERDICTS)[number];

function isRulingVerdict(value: string): value is RulingVerdict {
  return (RULING_VERDICTS as readonly string[]).includes(value);
}

export const RULING_VERDICTS_LEDGER_BEGIN = '<!-- boardsmith:ruling-verdicts:begin -->';
export const RULING_VERDICTS_LEDGER_END = '<!-- boardsmith:ruling-verdicts:end -->';

export interface RulingVerdictRecord {
  number: number;
  verdict: RulingVerdict;
  reasoning: string;
  supersededBy?: number;
}

export function createRulingVerdictRecord(input: {
  number: number;
  verdict: string;
  reasoning: string;
  supersededBy?: number;
}): RulingVerdictRecord {
  if (!Number.isInteger(input.number) || input.number < 1) {
    throw new Error(
      `Invalid ruling number "${input.number}".\n` +
        `Expected a positive whole number naming a RULINGS.md entry.`,
    );
  }
  if (!isRulingVerdict(input.verdict)) {
    throw new Error(
      `Invalid verdict "${input.verdict}" for Ruling ${input.number}.\n` +
        `Expected one of: ${RULING_VERDICTS.join(', ')}.`,
    );
  }
  if (input.reasoning.trim().length === 0) {
    throw new Error(
      `Ruling ${input.number}'s verdict has no recorded reasoning.\n` +
        `The reasoning is the artifact this check exists to produce — a verdict label with no ` +
        `reasoning is not a valid record.`,
    );
  }
  // A field carrying the end fence would cut the ledger body short and orphan later records, so it is refused here.
  const fenced = fieldWithFenceMarker(
    [['reasoning', input.reasoning]],
    [RULING_VERDICTS_LEDGER_BEGIN, RULING_VERDICTS_LEDGER_END],
  );
  if (fenced) {
    throw new Error(
      `Ruling ${input.number}'s reasoning contains the ledger's own fence marker ` +
        `("${fenced.marker}").\n` +
        `Remove it from the reasoning text — it would corrupt the RULING-VERDICTS ledger.`,
    );
  }
  return {
    number: input.number,
    verdict: input.verdict,
    reasoning: input.reasoning,
    ...(input.supersededBy !== undefined ? { supersededBy: input.supersededBy } : {}),
  };
}

export interface RulingEnumerationEntry {
  number: number;
  body: string;
}

export interface SkippedRuling {
  number: number;
  supersededBy: number;
}

export interface UnparsedSupersessionEntry {
  number: number;
  sentences: string[];
}

export interface RulingEnumerationResult {
  enumerated: RulingEnumerationEntry[];
  skipped: SkippedRuling[];
  unparsedSupersession: UnparsedSupersessionEntry[];
}

export function enumerateRulingsForRecheck(rulingsText: string): RulingEnumerationResult {
  const parsed = parseRulings(rulingsText).map((ruling) => ({
    ...ruling,
    number: allocatedNumber('Ruling', ruling.id),
    supersededBy: ruling.supersededBy === undefined ? undefined : allocatedNumber('Ruling', ruling.supersededBy),
  }));

  const enumerated: RulingEnumerationEntry[] = [];
  const skipped: SkippedRuling[] = [];
  const unparsedSupersession: UnparsedSupersessionEntry[] = [];

  for (const ruling of parsed) {
    if (ruling.supersededBy !== undefined) {
      skipped.push({ number: ruling.number, supersededBy: ruling.supersededBy });
    } else {
      enumerated.push({ number: ruling.number, body: ruling.body });
    }
    if (ruling.unparsedSupersession.length > 0) {
      unparsedSupersession.push({
        number: ruling.number,
        sentences: [...ruling.unparsedSupersession],
      });
    }
  }

  return { enumerated, skipped, unparsedSupersession };
}

export type FreshTranscriptionResolution =
  | { scopeLimited: false; runId: string; stagingDir: string; slicePaths: string[] }
  | { scopeLimited: true; reason: string; missingPath: string };

// Staged transcription only: checking against live slices would re-check code against the text staleness came from.
export async function resolveFreshTranscription(
  projectDir: string,
  runId?: string,
): Promise<FreshTranscriptionResolution> {
  if (runId !== undefined && !RUN_ID_RE.test(runId)) {
    return {
      scopeLimited: true,
      reason:
        `"--run-id ${runId}" is not a valid verify run id (expected the shape ` +
        `YYYY-MM-DDTHH-MM-SSZ) — no fresh transcription can be resolved from it.`,
      missingPath: posixRelative(projectDir, join(designRulebookDir(projectDir), '.verify', runId)),
    };
  }

  let resolvedRunId = runId;
  if (resolvedRunId === undefined) {
    resolvedRunId = await latestRunId(projectDir);
    if (resolvedRunId === undefined) {
      return {
        scopeLimited: true,
        reason:
          'No verify run has been staged under rulebook/.verify/ — a fresh transcription has ' +
          'never been produced for this project. Run `npx --no-install boardsmith-pipeline verify-run-init` first.',
        missingPath: posixRelative(projectDir, join(designRulebookDir(projectDir), '.verify')),
      };
    }
  }

  const stagingDir = stagingSlicesDir(projectDir, resolvedRunId);
  let entryNames: string[];
  try {
    await fs.readdir(stagingDir); // listFiles reads a missing folder as empty; here that has its own message
    entryNames = listFiles(stagingDir, { sourceTree: false, suffixes: ['.md'] }).map((path) => posixRelative(stagingDir, path));
  } catch (err) {
    const missingPath = posixRelative(projectDir, stagingDir);
    // A real run with no usable slices folder is not a missing run, and must never be called one (#1002).
    if (!(await pathExists(ledgerFilePath(projectDir, resolvedRunId)))) {
      return { scopeLimited: true, reason: await missingRunMessage(projectDir, resolvedRunId), missingPath };
    }
    return { scopeLimited: true, reason: slicesUnusableMessage(resolvedRunId, missingPath, err), missingPath };
  }
  // Retired superseded/ drafts never reach the judge; matched by path segment so a file named 01-superseded-cards.md still does.
  const slicePaths = entryNames
    .filter((n) => !n.split(/[\\/]/).includes('superseded'))
    .sort();

  if (slicePaths.length === 0) {
    return {
      scopeLimited: true,
      reason:
        `The staged slices directory for run "${resolvedRunId}" exists but contains no fresh ` +
        `transcription — nothing to re-check a ruling against.`,
      missingPath: posixRelative(projectDir, stagingDir),
    };
  }

  return {
    scopeLimited: false,
    runId: resolvedRunId,
    stagingDir: posixRelative(projectDir, stagingDir),
    slicePaths,
  };
}

function slicesUnusableMessage(runId: string, slicesPath: string, err: unknown): string {
  const code = (err as NodeJS.ErrnoException).code;
  const run = `Verify run "${runId}"`;
  // Re-init of the same id would only make an empty folder; its records block restaging there.
  const remedies =
    `If the run was committed, run \`git restore ${slicesPath}\` in the project folder; ` +
    `otherwise start a new run with \`npx --no-install boardsmith-pipeline verify-run-init\`.`;
  if (code === 'ENOENT') {
    return `${run}'s staged transcription is missing: ${slicesPath} does not exist. ${remedies}`;
  }
  if (code === 'ENOTDIR') {
    return `${run}'s staged transcription is missing: ${slicesPath} is a file, not a folder. Move that file aside. ${remedies}`;
  }
  if (code === undefined) return `${run}'s staged transcription at ${slicesPath} could not be read: ${(err as Error).message}`;
  return `${run}'s staged transcription at ${slicesPath} could not be read (${code}). Check its permissions.`;
}

export interface RulingRecheckReportRow {
  number: number;
  verdict: RulingVerdict | 'pending';
  reasoning: string;
}

export interface VerifyRulingRecheckResult {
  runId?: string;
  scopeLimited: boolean;
  scopeLimitedReason?: string;
  rows: RulingRecheckReportRow[];
  skipped: SkippedRuling[];
  unparsedSupersession: UnparsedSupersessionEntry[];
  verdictCounts: Record<RulingVerdict, number>;
}

function emptyVerdictCounts(): Record<RulingVerdict, number> {
  const counts = {} as Record<RulingVerdict, number>;
  for (const v of RULING_VERDICTS) counts[v] = 0;
  return counts;
}

async function readRulingsMd(projectDir: string): Promise<string> {
  const text = await readIfExists(designPath(projectDir, RULINGS_MD), (p) => fs.readFile(p, 'utf-8'));
  if (text === undefined) {
    throw new Error(
      `No RULINGS.md found in this project directory.\n` +
        `Pass --project <dir> to target the bs-project this run should read.`,
    );
  }
  return text;
}

export async function verifyRulingRecheckCommand(
  options: {
    project?: string;
    runId?: string;
    verdicts?: Map<number, { verdict: RulingVerdict; reasoning: string }>;
    json?: boolean;
  } = {},
): Promise<VerifyRulingRecheckResult> {
  const projectDir = projectDirOption(options.project);
  const { enumerated, skipped, unparsedSupersession } = enumerateRulingsForRecheck(await readRulingsMd(projectDir));
  const transcription = await resolveFreshTranscription(projectDir, options.runId);

  const recorded = new Map<number, { verdict: RulingVerdict; reasoning: string }>();
  if (!transcription.scopeLimited) {
    for (const r of await readRulingVerdicts(projectDir, transcription.runId)) {
      recorded.set(r.number, { verdict: r.verdict, reasoning: r.reasoning });
    }
  }

  const verdictCounts = emptyVerdictCounts();
  const rows: RulingRecheckReportRow[] = enumerated.map((entry) => {
    const supplied = options.verdicts?.get(entry.number) ?? recorded.get(entry.number);
    if (supplied) {
      verdictCounts[supplied.verdict]++;
      return { number: entry.number, verdict: supplied.verdict, reasoning: supplied.reasoning };
    }
    return { number: entry.number, verdict: 'pending', reasoning: '' };
  });

  const result: VerifyRulingRecheckResult = {
    runId: transcription.scopeLimited ? undefined : transcription.runId,
    scopeLimited: transcription.scopeLimited,
    scopeLimitedReason: transcription.scopeLimited ? transcription.reason : undefined,
    rows,
    skipped,
    unparsedSupersession,
    verdictCounts,
  };

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  if (transcription.scopeLimited) {
    console.log(styleText('yellow', `⚠ Scope-limited: ${transcription.reason}`));
  }
  console.log(
    styleText('green', `✓ Ruling re-check — ${rows.length} ruling(s), ${skipped.length} skipped`),
  );
  for (const row of rows) {
    console.log(`  Ruling ${row.number}: ${row.verdict}`);
  }
  return result;
}

async function replaceRulingVerdicts(
  projectDir: string,
  runId: string,
  records: RulingVerdictRecord[],
): Promise<{ ledgerPath: string }> {
  return writeFencedJsonLedger(rulingVerdictsLedgerFile(projectDir, runId), records);
}

function rulingVerdictsLedgerFile(projectDir: string, runId: string): FencedJsonLedgerFile {
  return {
    projectDir,
    path: rulingVerdictsLedgerPath(projectDir, runId),
    begin: RULING_VERDICTS_LEDGER_BEGIN,
    end: RULING_VERDICTS_LEDGER_END,
    name: 'ruling-verdicts',
    remedy: "Delete the file to re-record this run's CHECK-01 verdicts from scratch.",
    heading: `# Ruling Verdicts — run ${runId}`,
  };
}

export async function recordRulingVerdicts(
  projectDir: string,
  runId: string,
  records: RulingVerdictRecord[],
): Promise<{ ledgerPath: string }> {
  const ledgerPath = rulingVerdictsLedgerPath(projectDir, runId);
  await fs.mkdir(dirname(ledgerPath), { recursive: true });
  return withLedgerLock(ledgerPath, async () => {
    const existing = await readRulingVerdicts(projectDir, runId);
    const incoming = new Set(records.map((r) => r.number));
    const merged = [...existing.filter((r) => !incoming.has(r.number)), ...records];
    return replaceRulingVerdicts(projectDir, runId, merged);
  });
}

// Every line goes back through createRulingVerdictRecord, so a hand-edited ledger fails loudly; never cast to the record type.
export async function readRulingVerdicts(
  projectDir: string,
  runId: string,
): Promise<RulingVerdictRecord[]> {
  return readFencedJsonLedger(rulingVerdictsLedgerFile(projectDir, runId), (r) =>
    createRulingVerdictRecord({
      number: Number(r.number),
      verdict: String(r.verdict ?? ''),
      reasoning: String(r.reasoning ?? ''),
      supersededBy: r.supersededBy !== undefined ? Number(r.supersededBy) : undefined,
    }),
  );
}

export interface VerifyRulingRecordResult {
  runId: string;
  number: number;
  verdict: RulingVerdict;
  ledgerPath: string;
  recordCount: number;
}

// An out-of-enum --verdict throws rather than softening as verify-classify-record does: this enum has no unclassified member.
export async function verifyRulingRecordCommand(
  options: {
    project?: string;
    runId?: string;
    number?: string;
    verdict?: string;
    reasoning?: string;
    json?: boolean;
  } = {},
): Promise<VerifyRulingRecordResult> {
  const projectDir = projectDirOption(options.project);

  const runId = options.runId;
  if (runId === undefined || !RUN_ID_RE.test(runId)) {
    throw new Error(
      `"--run-id ${runId ?? '<missing>'}" is not a valid verify run id (expected the shape ` +
        `YYYY-MM-DDTHH-MM-SSZ).\n` +
        `Pass the run id this verdict was judged against — the one \`boardsmith ` +
        `verify-ruling-recheck\` reports.`,
    );
  }

  // Before anything is written: a mistyped id must not create a run folder that sorts as latest.
  await readLedgerOrThrow(ledgerFilePath(projectDir, runId), runId, projectDir);

  const number = parsePositiveWholeNumber('--number', options.number ?? '');

  const { enumerated, skipped } = enumerateRulingsForRecheck(await readRulingsMd(projectDir));
  if (!enumerated.some((e) => e.number === number)) {
    const supersededBy = skipped.find((s) => s.number === number)?.supersededBy;
    if (supersededBy !== undefined) {
      throw new Error(
        `Ruling ${number} is superseded by Ruling ${supersededBy}, so it is not dispatched for ` +
          `re-check and carries no verdict.\n` +
          `Record a verdict for Ruling ${supersededBy} instead.`,
      );
    }
    throw new Error(
      `Ruling ${number} is not an entry in this project's RULINGS.md.\n` +
        `Valid ruling numbers for re-check: ${enumerated.map((e) => e.number).join(', ')}.\n` +
        `Run \`npx --no-install boardsmith-pipeline verify-ruling-recheck --run-id ${runId}\` to see the dispatch list.`,
    );
  }

  const record = createRulingVerdictRecord({
    number,
    verdict: String(options.verdict ?? ''),
    reasoning: String(options.reasoning ?? ''),
  });

  const { ledgerPath } = await recordRulingVerdicts(projectDir, runId, [record]);
  const recordCount = (await readRulingVerdicts(projectDir, runId)).length;

  const result: VerifyRulingRecordResult = {
    runId,
    number: record.number,
    verdict: record.verdict,
    ledgerPath,
    recordCount,
  };

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  console.log(
    styleText('green', `✓ Ruling ${record.number}: ${record.verdict}`) +
      styleText('dim', ` — recorded in ${ledgerPath} (${recordCount} verdict(s) total)`),
  );
  return result;
}
