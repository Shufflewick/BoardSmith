import { styleText } from 'node:util';
import {
  GATE_TRANSITION_MD,
  chunkMdPath,
  chunkSlugs,
  designPath,
  readChunkMdIfExists,
  relChunkMdPath,
} from '../lib/project-paths.js';
import {
  type GateTransition,
  type TransitionedSignoff,
  readGateTransition,
  renderGateTransition,
} from '../lib/gate-transition.js';
import { extractSection } from './build-manifest.js';
import {
  type SignoffRecord,
  SIGNOFF_BASES,
  VERIFIED,
  chunkCodeFiles,
  designerNameProblem,
  parseSignoff,
  readStatus,
  renderSignoff,
  writeSignoffBlock,
} from './chunk-signoff.js';
import { parseInterpretationQuotes, unquotedClaims } from './claim-quotes.js';
import { atomicWriteFile } from '../lib/atomic-write-file.js';
import { verifiedProblem } from '../lib/verify-result.js';
import { projectDirOption } from '../lib/user-path.js';

interface GateTransitionOptions {
  project?: string;
  by: string;
  now?: Date;
}

interface GateTransitionResult {
  ledgerPath: string;
  transitioned: TransitionedSignoff[];
  claims: Record<string, number[]>;
}

async function decideChunk(
  dir: string,
  slug: string,
  text: string,
  status: string,
): Promise<TransitionedSignoff | undefined> {
  if (parseSignoff(text).state !== 'absent') return undefined;
  return {
    slug,
    status,
    reason: 'verified before sign-offs were recorded: its CHUNK.md has no "## Sign-off" section',
    code: await chunkCodeFiles(dir, text),
  };
}

function ceremonyOf(text: string): string | undefined {
  const body = extractSection(text, '## Ceremony')?.replace(/<!--[\s\S]*?-->/g, '');
  return body?.trim().split(/\s+/)[0] || undefined;
}

function hasNoReadableClaims(text: string): boolean {
  if (ceremonyOf(text) === 'light' || ceremonyOf(text) === 'final-acceptance') return false;
  const parsed = parseInterpretationQuotes(text);
  return parsed === undefined || parsed.claims.length + parsed.questions.length === 0;
}

function unreadableClaimsError(slugs: string[]): Error {
  return new Error(
    `The gate transition records every claim of each chunk it covers, and it found no claim in ` +
      `${slugs.map((s) => `design/${relChunkMdPath(s)}`).join(', ')}. A claim is a line starting ` +
      `with its number (\`1. \`), bold or not. Put each of those chunks' claims in that form, keeping ` +
      `their text, and run the transition again. Nothing was written.`,
  );
}

function addToPlan(plan: GateTransition, decided: TransitionedSignoff, text: string): void {
  plan.signoffs.push(decided);
  const claims = unquotedClaims(text);
  if (Object.keys(claims).length) plan.claims[decided.slug] = claims;
}

async function planTransition(dir: string, recorded: string, by: string): Promise<GateTransition> {
  const plan: GateTransition = { recorded, by, signoffs: [], claims: {} };
  const unreadable: string[] = [];
  for (const slug of await chunkSlugs(dir)) {
    const text = (await readChunkMdIfExists(dir, slug)) ?? '';
    const status = readStatus(text) ?? '';
    const decided = status.startsWith(VERIFIED) ? await decideChunk(dir, slug, text, status) : undefined;
    if (!decided) continue;
    addToPlan(plan, decided, text);
    if (hasNoReadableClaims(text)) unreadable.push(slug);
  }
  if (unreadable.length) throw unreadableClaimsError(unreadable);
  return plan;
}

async function applyTransition(dir: string, ledger: GateTransition): Promise<TransitionedSignoff[]> {
  const written: TransitionedSignoff[] = [];
  for (const entry of ledger.signoffs) {
    const text = await readChunkMdIfExists(dir, entry.slug);
    if (text === undefined || parseSignoff(text).state !== 'absent') continue;
    const record: SignoffRecord = {
      basis: 'transition',
      by: ledger.by,
      when: ledger.recorded,
      status: entry.status,
      code: entry.code,
    };
    await atomicWriteFile(chunkMdPath(dir, entry.slug), writeSignoffBlock(text, renderSignoff(record), relChunkMdPath(entry.slug)));
    written.push(entry);
  }
  return written;
}

async function completeTransition(dir: string, existing: GateTransition): Promise<Omit<GateTransitionResult, 'ledgerPath'>> {
  const transitioned = await applyTransition(dir, existing);
  if (!transitioned.length) {
    throw new Error(
      `The gate transition was already recorded on ${existing.recorded} by ${existing.by} ` +
        `(design/${GATE_TRANSITION_MD}); it runs once per project. A chunk verified since is ` +
        `signed off with \`npx --no-install boardsmith-pipeline chunk-signoff <slug>\` and one of ${SIGNOFF_BASES}.`,
    );
  }
  return { transitioned, claims: {} };
}

export async function recordGateTransition(options: GateTransitionOptions): Promise<GateTransitionResult> {
  const dir = projectDirOption(options.project);
  const nameProblem = designerNameProblem(options.by ?? '', '--by');
  if (nameProblem) throw new Error(nameProblem);
  const ledgerPath = designPath(dir, GATE_TRANSITION_MD);

  const existing = await readGateTransition(dir);
  if (existing) return { ledgerPath, ...(await completeTransition(dir, existing)) };

  const unverified = await verifiedProblem(dir);
  if (unverified) throw new Error(`The gate transition was not recorded: ${unverified}`);

  const plan = await planTransition(dir, (options.now ?? new Date()).toISOString(), options.by.trim());
  if (!plan.signoffs.length) {
    return { ledgerPath, transitioned: [], claims: {} };
  }
  await atomicWriteFile(ledgerPath, renderGateTransition(plan));
  const claims = Object.fromEntries(
    Object.entries(plan.claims).map(([slug, recorded]) => [slug, Object.keys(recorded).map(Number)]),
  );
  return { ledgerPath, transitioned: await applyTransition(dir, plan), claims };
}

export async function chunkGateTransitionCommand(options: {
  project?: string;
  by: string;
  json?: boolean;
}): Promise<void> {
  const result = await recordGateTransition(options);
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const claimCount = Object.values(result.claims).reduce((n, c) => n + c.length, 0);
  if (!result.transitioned.length) {
    console.log(
      styleText('green', '✓ No chunk needs the gate transition: every verified chunk has a current sign-off. Nothing was written.'),
    );
    return;
  }
  console.log(styleText('green', `✓ Gate transition recorded in design/${GATE_TRANSITION_MD}`));
  if (result.transitioned.length) {
    console.log(`  Transition sign-offs (${result.transitioned.length}): ${result.transitioned.map((t) => t.slug).join(', ')}`);
  }
  if (claimCount) {
    console.log(
      `  Claims recorded without a quote: ${claimCount} in ${Object.keys(result.claims).length} chunk(s). ` +
        `A claim added or changed from now on needs its quote.`,
    );
  }
}
