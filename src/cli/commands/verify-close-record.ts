import { styleText } from 'node:util';
import { relative } from 'node:path';
import { driftCheckCommand } from './drift-check.js';
import {
  computeVerificationScope,
  recordVerifiedAgainst,
  SCOPE_CODE_ONLY,
  SCOPE_FULL,
  type ScopeReason,
} from './chunk-provenance.js';
import { ledgerFilePath, parseLedgerBody, readLedgerOrThrow } from './verify-run.js';
import { projectDirOption } from '../lib/user-path.js';

// A Close reports and never gates: it exits 0 even with errors, unlike chunk-check, which is why only the writer is shared.

export interface TouchedChunksOptions {
  runId?: string;
}

// Never list chunks/ here: a Close writes only the chunks the pass actually evaluated.
export async function computeTouchedChunks(
  projectDir: string,
  options: TouchedChunksOptions = {},
): Promise<string[]> {
  const drift = await driftCheckCommand({ project: projectDir, quiet: true });
  const slugs = new Set<string>(drift.chunks.map((c) => c.chunk));

  if (options.runId) {
    const ledgerFile = ledgerFilePath(projectDir, options.runId);
    const relLedgerPath = relative(projectDir, ledgerFile);
    const ledgerText = await readLedgerOrThrow(ledgerFile, options.runId, projectDir);
    const { lines } = parseLedgerBody(ledgerText, relLedgerPath);
    for (const line of lines) {
      if (line.type === 'impact') {
        slugs.add(line.record.slug);
      }
    }
  }

  return [...slugs].sort();
}

export interface VerifyCloseRecordResult {
  scope: typeof SCOPE_FULL | typeof SCOPE_CODE_ONLY;
  reason?: ScopeReason;
  runId?: string;
  recorded: Array<{ slug: string; changed: boolean }>;
  errors: Array<{ slug: string; message: string }>;
}

export interface VerifyCloseRecordOptions {
  project?: string;
  run?: string;
  json?: boolean;
}

export async function verifyCloseRecordCommand(
  options: VerifyCloseRecordOptions = {},
): Promise<VerifyCloseRecordResult> {
  const projectDir = projectDirOption(options.project);

  const scope = await computeVerificationScope(projectDir);
  const touched = await computeTouchedChunks(projectDir, { runId: options.run });

  const recorded: Array<{ slug: string; changed: boolean }> = [];
  const errors: Array<{ slug: string; message: string }> = [];

  for (const slug of touched) {
    try {
      const result = await recordVerifiedAgainst(slug, { project: projectDir });
      recorded.push({ slug: result.slug, changed: result.changed });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push({ slug, message });
    }
  }

  const result: VerifyCloseRecordResult = {
    scope: scope.scope,
    reason: scope.reason,
    ...(options.run ? { runId: options.run } : {}),
    recorded,
    errors,
  };

  if (errors.length > 0) {
    console.error(styleText('red', `${errors.length} chunk(s) could not be recorded:`));
    for (const e of errors) {
      console.error(styleText('red', `  ${e.slug}: ${e.message}`));
    }
  }

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  console.log(
    `${result.scope}${result.reason ? ` (${result.reason})` : ''}` +
      (result.runId ? ` — run ${result.runId}` : ''),
  );
  const changedCount = recorded.filter((r) => r.changed).length;
  const currentCount = recorded.length - changedCount;
  console.log(`${changedCount} written, ${currentCount} already current`);

  return result;
}
