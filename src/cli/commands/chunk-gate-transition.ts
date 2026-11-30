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

/**
 * `boardsmith chunk-gate-transition --by <designer>` (#397): the one-time transition for chunks a
 * project verified before the sign-off gate (#291) and the claim-quote gate (#289) existed. Every
 * reader of those gates stays strict and names this command.
 *
 * For each verified chunk it decides, before writing anything:
 *
 *   - a CHUNK.md with no `## Sign-off` section at all was made before #291 scaffolded one: it gets
 *     a `transition` sign-off that keeps its verified Status;
 *   - for each such chunk, every claim in force that has no quote is recorded by number
 *     with a hash of its text, so `claim-quote-check` accepts it while that text is unchanged.
 *     A claim is what `claim-quote-check` reads as one (any `N. ` line, #402). A full-ceremony
 *     chunk in which it finds no claim and no open question has its claims in some other form, and
 *     recording nothing for it would leave every one of them owing a quote once they are
 *     renumbered, so the run refuses before writing anything and names those chunks.
 *
 * A verified chunk whose section was scaffolded empty and never signed was verified by hand under
 * the gate; the transition does not cover it, and it stays refused.
 *
 * It records chunks as done, so it is refused unless the commit checked out, on a clean tree, passed
 * `boardsmith verify` (#452).
 *
 * The decisions go to `design/GATE-TRANSITION.md` first, then to each CHUNK.md. The ledger exists
 * once: a second run only completes chunk writes a crash interrupted, from the ledger, and refuses
 * when there are none. Nothing is written when no chunk needs the transition.
 */

interface GateTransitionOptions {
  project?: string;
  /** The designer recording the transition. */
  by: string;
  /** Tests only. */
  now?: Date;
}

interface GateTransitionResult {
  ledgerPath: string;
  /** Chunks given a `transition` sign-off by this run. */
  transitioned: TransitionedSignoff[];
  /** Claims recorded without a quote, per chunk. Empty on a run that completes an earlier one. */
  claims: Record<string, number[]>;
}

/**
 * The `transition` sign-off for one verified chunk made before #291 scaffolded a `## Sign-off`
 * section, or nothing (its sign-off is current, or it was verified by hand under the gate).
 */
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

/**
 * The chunk's declared ceremony (`full`, `light` or `final-acceptance`, CHUNK.template.md). Only a
 * full-ceremony chunk has an investigate step, so only it owes claims.
 */
function ceremonyOf(text: string): string | undefined {
  const body = extractSection(text, '## Ceremony')?.replace(/<!--[\s\S]*?-->/g, '');
  return body?.trim().split(/\s+/)[0] || undefined;
}

/** A full-ceremony chunk whose `## Interpretation` holds no claim and no open question. */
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

/** Adds one covered chunk's decision and its unquoted claims to the plan. */
function addToPlan(plan: GateTransition, decided: TransitionedSignoff, text: string): void {
  plan.signoffs.push(decided);
  const claims = unquotedClaims(text);
  if (Object.keys(claims).length) plan.claims[decided.slug] = claims;
}

/** Decides the transition for every verified chunk. Writes nothing. */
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

/** Writes each chunk the ledger decides and that does not yet carry it. Returns what it wrote. */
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

/** A second run: completes the chunk writes the recorded ledger decides, or refuses. */
async function completeTransition(dir: string, existing: GateTransition): Promise<Omit<GateTransitionResult, 'ledgerPath'>> {
  const transitioned = await applyTransition(dir, existing);
  if (!transitioned.length) {
    throw new Error(
      `The gate transition was already recorded on ${existing.recorded} by ${existing.by} ` +
        `(design/${GATE_TRANSITION_MD}); it runs once per project. A chunk verified since is ` +
        `signed off with \`boardsmith chunk-signoff <slug> ...\`.`,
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

  // #452: the transition records chunks as done, so the project as it stands must have passed
  // `boardsmith verify`. A run completing an interrupted one (above) already passed this.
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

/** `boardsmith chunk-gate-transition`. Throws (clean one-line message via cli.ts) on refusal. */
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
