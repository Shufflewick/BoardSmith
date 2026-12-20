import {
  chunkMdPath,
  readChunkMdIfExists,
  relChunkMdPath,
} from '../lib/project-paths.js';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { styleText } from 'node:util';
import { assertBareName } from '../lib/user-name.js';
import {
  readRunLedgerState,
  stagingSlicesDir,
  type ClassificationRecord,
} from './verify-run.js';
import { atomicWriteFile } from '../lib/atomic-write-file.js';
import {
  RULES_STALENESS_CLEAR,
  clearRulesStalenessMarker,
  parseRulesStaleness,
  verifyImpactStatusCommand,
  type ImpactMapEntry,
  type RepairGate,
} from './verify-impact.js';
import { recordReopen } from './chunk-signoff.js';
import { projectDirOption } from '../lib/user-path.js';
import { shellArg } from '../lib/replay-command.js';

export function selectStaleChunks(entries: ImpactMapEntry[]): ImpactMapEntry[] {
  return entries.filter((entry) => entry.stale === true);
}

export type StagedSliceResolution =
  | { scopeLimited: false; paths: string[] }
  | { scopeLimited: true; reason: string; unresolvedPairId: string };

export function resolveStagedSlicePaths(
  entry: { slug: string; pairIds: string[] },
  classifications: ClassificationRecord[],
  stagedSlicesDir: string,
): StagedSliceResolution {
  const byPairId = new Map(classifications.map((c) => [c.pairId, c]));

  const seen = new Set<string>();
  const paths: string[] = [];

  for (const pairId of entry.pairIds) {
    const record = byPairId.get(pairId);
    if (record === undefined) {
      return {
        scopeLimited: true,
        unresolvedPairId: pairId,
        reason:
          `Chunk "${entry.slug}" cites pairId "${pairId}", but no classification record for it ` +
          `exists in this run's RUN.md ledger — the staged transcription for this pair is ` +
          `unavailable, so the lens loop cannot proceed for this chunk. Reporting scope-limited ` +
          `rather than substituting the live rulebook/ slice.`,
      };
    }
    for (const stagedSlice of record.stagedSlices) {
      const abs = joinStagedPath(stagedSlicesDir, stagedSlice);
      if (!seen.has(abs)) {
        seen.add(abs);
        paths.push(abs);
      }
    }
  }

  return { scopeLimited: false, paths };
}

function joinStagedPath(dir: string, relPath: string): string {
  const dirNormalized = dir.endsWith('/') ? dir.slice(0, -1) : dir;
  return `${dirNormalized}/${relPath}`;
}

export interface AuditRoundHeading {
  absolute: number;
  parenthetical?: string;
  empty: boolean;
}

const AUDIT_ROUND_HEADING_RE = /^### Audit Round (\d+)(?:\s*\(([^)]*)\))?\s*$/gm;

export function parseAuditRounds(chunkMd: string): AuditRoundHeading[] {
  const rounds: AuditRoundHeading[] = [];
  for (const match of chunkMd.matchAll(AUDIT_ROUND_HEADING_RE)) {
    const below = chunkMd.slice(match.index + match[0].length);
    const nextHeading = /^#{1,3} /m.exec(below);
    rounds.push({
      absolute: Number(match[1]),
      ...(match[2] !== undefined ? { parenthetical: match[2] } : {}),
      empty: below.slice(0, nextHeading?.index ?? below.length).trim() === '',
    });
  }
  return rounds;
}

const RUN_PARENTHETICAL_RE = /^verify-repair run (\S+), round (\d+) of \d+$/;

export const VERIFY_RUN_ROUND_BUDGET = 3;

export type VerifyRunRoundPlan =
  | {
      disposition: 'round';
      absoluteRound: number;
      runId: string;
      runRound: number;
      heading: string;
      alreadyOpen: boolean;
    }
  | {
      disposition: 'triage';
      runId: string;
      reason: string;
    };

// Rounds are counted per verify run; the run's latest empty round is planned again so a retry never opens a second (#1302).
export function planVerifyRunRound(chunkMd: string, runId: string): VerifyRunRoundPlan {
  const allRounds = parseAuditRounds(chunkMd);
  const runRounds = allRounds.flatMap((round) => {
    const match = round.parenthetical !== undefined ? RUN_PARENTHETICAL_RE.exec(round.parenthetical) : null;
    return match?.[1] === runId ? [{ ...round, runRound: Number(match[2]) }] : [];
  });
  const latest = runRounds.at(-1);
  if (latest?.empty) {
    return { disposition: 'round', absoluteRound: latest.absolute, runId, runRound: latest.runRound, heading: runRoundHeading(latest.absolute, runId, latest.runRound), alreadyOpen: true };
  }
  if (runRounds.length >= VERIFY_RUN_ROUND_BUDGET) {
    return {
      disposition: 'triage',
      runId,
      reason:
        `Verify run ${runId} has already used its ${VERIFY_RUN_ROUND_BUDGET}-round ` +
        `budget (\`state-machine.md\` "Repair Loop Bound") — remaining findings are triaged with ` +
        `the user rather than dispatching a further round.`,
    };
  }
  const absoluteRound = allRounds.length > 0 ? Math.max(...allRounds.map((r) => r.absolute)) + 1 : 1;
  const runRound = runRounds.length + 1;
  return { disposition: 'round', absoluteRound, runId, runRound, heading: runRoundHeading(absoluteRound, runId, runRound), alreadyOpen: false };
}

function runRoundHeading(absoluteRound: number, runId: string, runRound: number): string {
  return `### Audit Round ${absoluteRound} (verify-repair run ${runId}, round ${runRound} of ${VERIFY_RUN_ROUND_BUDGET})`;
}

// Inserts before the section after Findings Ledger, not at document end, since real CHUNK.md files have later sections.
const FINDINGS_LEDGER_RE = /^## Findings Ledger\s*$/m;

export function appendAuditRoundHeading(chunkMd: string, heading: string): string {
  const findingsLedgerMatch = FINDINGS_LEDGER_RE.exec(chunkMd);
  if (!findingsLedgerMatch) throw new Error('This CHUNK.md has no "## Findings Ledger" section, so the round has nowhere to go.');
  const searchFrom = findingsLedgerMatch.index + findingsLedgerMatch[0].length;
  const nextHeadingMatch = /^## /m.exec(chunkMd.slice(searchFrom));
  if (nextHeadingMatch) {
    const insertAt = searchFrom + nextHeadingMatch.index;
    const before = chunkMd.slice(0, insertAt).trimEnd();
    const after = chunkMd.slice(insertAt);
    return `${before}\n\n${heading}\n\n${after}`;
  }
  return `${chunkMd.trimEnd()}\n\n${heading}\n`;
}

export async function writeAppendedAuditRound(
  chunkFile: string,
  chunkMd: string,
  heading: string,
): Promise<string> {
  const updated = appendAuditRoundHeading(chunkMd, heading);
  await atomicWriteFile(chunkFile, updated);
  return updated;
}

function noFindingsLedger(slug: string): string {
  return (
    `${relChunkMdPath(slug)} has no "## Findings Ledger" section, so its rounds have nowhere to go. ` +
    'Add the section build/audit.md describes, then run verify-repair-round again.'
  );
}

async function staleEntryOf(projectDir: string, runId: string | undefined, chunk: string): Promise<{ runId: string; entry: ImpactMapEntry }> {
  const impactStatus = await verifyImpactStatusCommand({ project: projectDir, runId, quiet: true });
  const entry = impactStatus.entries.find((e) => e.slug === chunk);
  const seeStatus = 'run `npx --no-install boardsmith-pipeline verify-impact-status` to see which chunks it covers.';
  if (entry === undefined) throw new Error(`Chunk "${chunk}" is not in run ${impactStatus.runId}'s impact map — ${seeStatus}`);
  if (!entry.stale) throw new Error(`Chunk "${chunk}" is not stale in run ${impactStatus.runId}, so it has nothing to repair — ${seeStatus}`);
  // A run whose map has entries always has an id.
  return { runId: impactStatus.runId!, entry };
}

export async function verifyRepairRoundCommand(options: {
  project?: string;
  runId?: string;
  chunk: string;
  json?: boolean;
}): Promise<VerifyRunRoundPlan> {
  assertBareName('--chunk', options.chunk, "Pass the stale chunk's slug, the name of its directory under design/chunks/.");
  const projectDir = projectDirOption(options.project);
  const { runId } = await staleEntryOf(projectDir, options.runId, options.chunk);

  const chunkMd = await readChunkMdIfExists(projectDir, options.chunk);
  if (chunkMd === undefined) {
    throw new Error(`Chunk "${options.chunk}" has no ${relChunkMdPath(options.chunk)} — check the --chunk slug.`);
  }

  if (!FINDINGS_LEDGER_RE.test(chunkMd)) throw new Error(noFindingsLedger(options.chunk));

  const plan = planVerifyRunRound(chunkMd, runId);
  if (plan.disposition === 'round' && !plan.alreadyOpen) {
    await writeAppendedAuditRound(chunkMdPath(projectDir, options.chunk), chunkMd, plan.heading);
  }

  if (options.json) {
    console.log(JSON.stringify(plan, null, 2));
  } else if (plan.disposition === 'round') {
    console.log(styleText('green', `✓ ${options.chunk}: ${plan.alreadyOpen ? 'still open' : 'opened'} ${plan.heading}`));
  } else {
    console.log(styleText('yellow', `⚠ ${options.chunk}: ${plan.reason}`));
  }
  return plan;
}

export interface RepairCloseResult {
  gate: RepairGate;
  alreadyClosed: boolean;
}

// The marker clear is the last write, so a close is done exactly when this run's marker reads clear.
export async function verifyRepairCloseCommand(options: {
  project?: string;
  runId?: string;
  chunk: string;
  json?: boolean;
}): Promise<RepairCloseResult> {
  assertBareName('--chunk', options.chunk, "Pass the stale chunk's slug, the name of its directory under design/chunks/.");
  const projectDir = projectDirOption(options.project);
  const { runId, entry } = await staleEntryOf(projectDir, options.runId, options.chunk);
  const { gate } = entry;
  const { record } = parseRulesStaleness((await readChunkMdIfExists(projectDir, options.chunk)) ?? '');
  const apply = `\`npx --no-install boardsmith-pipeline verify-impact-apply --project ${shellArg(projectDir)} --run-id ${shellArg(runId)}\``;
  if (record === undefined) {
    throw new Error(`${relChunkMdPath(options.chunk)} has no rules-staleness marker to clear. Run ${apply} first, then close the repair again.`);
  }
  if (record.runId !== runId) {
    throw new Error(
      `${relChunkMdPath(options.chunk)}'s rules-staleness marker belongs to run ${record.runId}, not ${runId}. ` +
        `Close the repair against run ${record.runId}, or, if run ${runId} has not marked this chunk yet, run ${apply} first.`,
    );
  }

  const alreadyClosed = record.marker === RULES_STALENESS_CLEAR;
  if (!alreadyClosed) {
    if (!gate.clearMarker) {
      throw new Error(`${options.chunk} was not closed: ${gate.reason} Its rules-staleness marker stays set.`);
    }
    if (gate.disposition === 'reopen-playtest') {
      await recordReopen(options.chunk, {
        project: projectDir,
        reason: `Verify run ${runId} repaired this chunk against a changed rulebook and its code changed, so the designer playtests it again.`,
      });
    }
    await clearRulesStalenessMarker(projectDir, options.chunk, record);
  }

  const result: RepairCloseResult = { gate, alreadyClosed };
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (alreadyClosed) {
    console.log(styleText('green', `✓ ${options.chunk}: already closed; its rules-staleness marker is clear`));
  } else {
    console.log(styleText('green', `✓ ${options.chunk}: ${gate.disposition}; rules-staleness cleared, Status: ${gate.nextStatus}`));
    console.log(`  ${gate.reason}`);
  }
  return result;
}

export interface RepairStatusRow {
  slug: string;
  scopeLimited: boolean;
  slicePaths?: string[];
  scopeLimitedReason?: string;
  roundPlan: VerifyRunRoundPlan;
}

export interface VerifyRepairStatusResult {
  runId?: string;
  rows: RepairStatusRow[];
  warnings: string[];
}

export async function verifyRepairStatusCommand(
  options: { project?: string; runId?: string; json?: boolean } = {},
): Promise<VerifyRepairStatusResult> {
  const projectDir = projectDirOption(options.project);

  const impactStatus = await verifyImpactStatusCommand({
    project: projectDir,
    runId: options.runId,
    json: false,
    // quiet, or the composed commands print human reports ahead of this command's --json output.
    quiet: true,
  });
  const runId = impactStatus.runId;
  const staleEntries = selectStaleChunks(impactStatus.entries);

  const warnings = [...impactStatus.warnings];
  const rows: RepairStatusRow[] = [];

  if (staleEntries.length > 0 && runId !== undefined) {
    const { classifications } = await readRunLedgerState(projectDir, runId);
    const stagedDir = stagingSlicesDir(projectDir, runId);

    for (const entry of staleEntries) {
      const resolution = resolveStagedSlicePaths(entry, classifications, stagedDir);

      let chunkMd = '';
      try {
        chunkMd = await fs.readFile(chunkMdPath(projectDir, entry.slug), 'utf-8');
      } catch {
        warnings.push(
          `[repair-status] chunk "${entry.slug}" is marked stale but has no readable ` +
            `chunks/${entry.slug}/CHUNK.md — its round plan could not be computed.`,
        );
        continue;
      }

      if (!FINDINGS_LEDGER_RE.test(chunkMd)) {
        warnings.push(`[repair-status] ${noFindingsLedger(entry.slug)}`);
        continue;
      }
      const roundPlan = planVerifyRunRound(chunkMd, runId);

      rows.push({
        slug: entry.slug,
        scopeLimited: resolution.scopeLimited,
        ...(resolution.scopeLimited
          ? { scopeLimitedReason: resolution.reason }
          : { slicePaths: resolution.paths }),
        roundPlan,
      });
    }
  }

  const result: VerifyRepairStatusResult = { runId, rows, warnings };

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  console.log(styleText('green', `✓ Repair status — ${rows.length} stale chunk(s)`));
  for (const row of rows) {
    if (row.scopeLimited) {
      console.log(styleText('yellow', `  ${row.slug}: scope-limited — ${row.scopeLimitedReason}`));
    } else if (row.roundPlan.disposition === 'triage') {
      console.log(`  ${row.slug}: round budget exhausted — ${row.roundPlan.reason}`);
    } else {
      console.log(`  ${row.slug}: next round ${row.roundPlan.heading}`);
    }
  }
  for (const warning of warnings) {
    console.log(styleText('yellow', `⚠ ${warning}`));
  }
  return result;
}
