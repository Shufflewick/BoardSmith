// Read-only and source-free: it never writes, runs tests or reads rulebook/, and a byte-hash test pins that it writes nothing.

import { promises as fs } from 'node:fs';
import { join, relative, sep } from 'node:path';
import {
  FINDING_KINDS,
  type Finding,
  type FindingKind,
  claimsInForce,
  parseBuildManifest,
  parseInterpretationClaims,
  parseRulings,
  resolveManifestPath,
} from './build-manifest.js';
import {
  RULINGS_MD,
  designPath,
  readChunkMdIfExists,
  requireChunkSlugs,
} from '../lib/project-paths.js';
import { ENTRY_NUMBER } from '../lib/ledger-entries.js';
import { listFiles } from '../lib/source-files.js';
import { readIfExists } from '../lib/read-if-exists.js';
import { projectDirOption } from '../lib/user-path.js';

export interface ScannedCitations {
  claims: number[];
  rulings: string[];
  importsRules: boolean;
}

// A Ruling token is never a separator, so `claim 28 / Ruling 9/15` stops the claim list at 28.
function scanTokenList(text: string, start: number, token: RegExp): { tokens: string[]; end: number } {
  const tokens: string[] = [];
  let i = start;
  const SEP = /^(\s*,\s*|\s*\/\s*|\s+and\s+|\s+)/i;

  while (i < text.length) {
    const rest = text.slice(i);
    const sepMatch = SEP.exec(rest);
    let consumed = 0;
    let checkRest = rest;

    if (tokens.length > 0) {
      if (!sepMatch) break;
      consumed = sepMatch[0].length;
      checkRest = rest.slice(consumed);
    } else if (sepMatch) {
      consumed = sepMatch[0].length;
      checkRest = rest.slice(consumed);
    }

    const tokenMatch = token.exec(checkRest);
    if (!tokenMatch) break;

    tokens.push(tokenMatch[0]);
    i += consumed + tokenMatch[0].length;
  }

  return { tokens, end: i };
}

const CLAIM_HEAD = /\bclaims?\b\s*/gi;
const RULING_HEAD = /\brulings?\b\s*/gi;
const CLAIM_NUMBER = /^\d+/;
const RULING_ID = new RegExp(`^${ENTRY_NUMBER}`);
const IMPORT_PATH = /(?:from\s+|require\(\s*)['"]([^'"]+)['"]/g;

// A bare `CHUNK.md claim N` is deliberately not special-cased: it names no chunk, so it reads as a bare claim N.
export function scanTestCitations(sourceText: string): ScannedCitations {
  const claims = new Set<number>();
  const rulings = new Set<string>();

  for (const m of sourceText.matchAll(CLAIM_HEAD)) {
    const { tokens } = scanTokenList(sourceText, m.index + m[0].length, CLAIM_NUMBER);
    tokens.forEach((n) => claims.add(Number(n)));
  }
  for (const m of sourceText.matchAll(RULING_HEAD)) {
    const { tokens } = scanTokenList(sourceText, m.index + m[0].length, RULING_ID);
    tokens.forEach((id) => rulings.add(id));
  }

  let importsRules = false;
  for (const m of sourceText.matchAll(IMPORT_PATH)) {
    if (/rules\//i.test(m[1])) {
      importsRules = true;
      break;
    }
  }

  return {
    claims: [...claims].sort((a, b) => a - b),
    rulings: [...rulings],
    importsRules,
  };
}

export type ClaimResolution =
  | { status: 'resolved'; chunk: string }
  | { status: 'ambiguous'; candidates: string[] }
  | { status: 'unresolved'; reason: 'no-owner' | 'no-live-claim' };

// If rung 3 would discard every rung-2 survivor they stay, and the result is ambiguous; narrowing never reports nothing.
export function resolveClaimCitation(
  claimNumber: number,
  owners: string[],
  liveClaims: Record<string, number[]>,
  authoring: Record<string, boolean>,
): ClaimResolution {
  if (owners.length === 0) return { status: 'unresolved', reason: 'no-owner' };

  const validCandidates = owners.filter((chunk) => (liveClaims[chunk] ?? []).includes(claimNumber));
  if (validCandidates.length === 0) return { status: 'unresolved', reason: 'no-live-claim' };
  if (validCandidates.length === 1) return { status: 'resolved', chunk: validCandidates[0] };

  const authoringCandidates = validCandidates.filter((chunk) => authoring[chunk]);
  const survivors = authoringCandidates.length > 0 ? authoringCandidates : validCandidates;
  if (survivors.length === 1) return { status: 'resolved', chunk: survivors[0] };
  return { status: 'ambiguous', candidates: survivors };
}

export interface TraceCheckResult {
  findings: Finding[];
  counts: Record<FindingKind, number>;
  totals: {
    chunks: number;
    claims: number;
    rulings: number;
    testFiles: number;
    claimCitations: number;
    rulingCitations: number;
  };
  unparsedSupersessions: Array<{ ruling: string; sentence: string }>;
}

function emptyCounts(): Record<FindingKind, number> {
  const counts = {} as Record<FindingKind, number>;
  for (const kind of FINDING_KINDS) counts[kind] = 0;
  return counts;
}

function pushFinding(findings: Finding[], counts: Record<FindingKind, number>, f: Finding): void {
  findings.push(f);
  counts[f.kind]++;
}

function relPosix(projectDir: string, absPath: string): string {
  return relative(projectDir, absPath).split(sep).join('/');
}

export async function traceCheckCommand(
  options: { project?: string; json?: boolean } = {},
): Promise<TraceCheckResult> {
  const projectDir = projectDirOption(options.project);
  const slugs = await requireChunkSlugs(projectDir);

  const findings: Finding[] = [];
  const counts = emptyCounts();

  const liveClaims: Record<string, number[]> = {};
  const inForce: Record<string, number[]> = {};
  const fileOwners: Record<string, Record<string, boolean>> = {};
  const claimCoverage: Record<string, Set<number>> = {};

  for (const slug of slugs) {
    const chunkText = await readChunkMdIfExists(projectDir, slug);
    if (chunkText === undefined) continue;

    liveClaims[slug] = parseInterpretationClaims(chunkText);
    inForce[slug] = claimsInForce(chunkText);
    claimCoverage[slug] = new Set();

    const manifest = parseBuildManifest(chunkText);
    if (!manifest.tabular) {
      pushFinding(findings, counts, {
        kind: 'manifest-file-missing',
        chunk: slug,
        subject: 'Build Manifest',
        detail: 'manifest is not table-shaped',
      });
    }
    for (const rowIndex of manifest.pathlessRowIndexes) {
      pushFinding(findings, counts, {
        kind: 'manifest-file-missing',
        chunk: slug,
        subject: `row ${rowIndex}`,
        detail: `row ${rowIndex} has no path token`,
      });
    }
    for (const entry of manifest.entries) {
      const byChunk = (fileOwners[entry.path] ??= {});
      byChunk[slug] = (byChunk[slug] ?? false) || entry.authoring;
    }
  }

  const testsDir = join(projectDir, 'tests');
  const walked = listFiles(testsDir, { sourceTree: true, suffixes: ['.test.ts'] });
  const discovered = new Map<string, string>();
  for (const abs of walked) discovered.set(relPosix(projectDir, abs), abs);

  for (const filePath of Object.keys(fileOwners)) {
    if (!filePath.endsWith('.test.ts')) continue;
    if (discovered.has(filePath)) continue;
    const resolved = resolveManifestPath(projectDir, filePath);
    if (resolved === 'escapes') {
      const owningChunks = Object.keys(fileOwners[filePath]);
      pushFinding(findings, counts, {
        kind: 'manifest-file-missing',
        chunk: owningChunks[0] ?? '',
        subject: filePath,
        detail: `manifest path escapes the project root: ${filePath}`,
      });
      continue;
    }
    discovered.set(filePath, resolved);
  }

  let claimCitationTotal = 0;
  let rulingCitationTotal = 0;
  const citedRulings = new Set<string>();

  for (const [relPath, absPath] of [...discovered.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const sourceText = await readIfExists(absPath, (p) => fs.readFile(p, 'utf-8'));
    if (sourceText === undefined) continue;

    const { claims, rulings, importsRules } = scanTestCitations(sourceText);
    claimCitationTotal += claims.length;
    rulingCitationTotal += rulings.length;
    for (const r of rulings) citedRulings.add(r);

    const owners = Object.keys(fileOwners[relPath] ?? {}).sort();

    if (owners.length === 0) {
      pushFinding(findings, counts, {
        kind: 'unassociated-test',
        chunk: '',
        subject: relPath,
        detail: "no chunk's Build Manifest lists this test file",
      });
      for (const claimNumber of claims) {
        pushFinding(findings, counts, {
          kind: 'unresolved-claim-ref',
          chunk: '',
          subject: `claim ${claimNumber}`,
          detail: `${relPath} cites claim ${claimNumber}, but the file is unassociated (no owning chunk)`,
        });
      }
      continue;
    }

    if (claims.length === 0 && rulings.length === 0 && importsRules) {
      pushFinding(findings, counts, {
        kind: 'test-unlinked',
        chunk: owners.join(', '),
        subject: relPath,
        detail: `${relPath} imports src/rules/ but cites neither a claim nor a ruling`,
      });
    }

    const authoringForFile: Record<string, boolean> = {};
    for (const chunk of owners) authoringForFile[chunk] = fileOwners[relPath][chunk];

    for (const claimNumber of claims) {
      const resolution = resolveClaimCitation(claimNumber, owners, liveClaims, authoringForFile);
      if (resolution.status === 'resolved') {
        claimCoverage[resolution.chunk]?.add(claimNumber);
      } else if (resolution.status === 'ambiguous') {
        pushFinding(findings, counts, {
          kind: 'ambiguous-claim-ref',
          chunk: resolution.candidates.join(', '),
          subject: `claim ${claimNumber} in ${relPath}`,
          detail: `candidates: ${resolution.candidates.join(', ')}`,
        });
      } else {
        pushFinding(findings, counts, {
          kind: 'unresolved-claim-ref',
          chunk: owners.join(', '),
          subject: `claim ${claimNumber}`,
          detail: `${relPath} cites claim ${claimNumber}; owners checked: ${owners.join(', ')}; none has a live claim ${claimNumber}`,
        });
      }
    }
  }

  for (const slug of slugs) {
    for (const claimNumber of inForce[slug] ?? []) {
      if (!claimCoverage[slug]?.has(claimNumber)) {
        pushFinding(findings, counts, {
          kind: 'claim-untested',
          chunk: slug,
          subject: `claim ${claimNumber}`,
          detail: `Interpretation claim ${claimNumber} has no resolved citing test`,
        });
      }
    }
  }

  const rulingsText = await readIfExists(designPath(projectDir, RULINGS_MD), (p) => fs.readFile(p, 'utf-8'));
  const parsedRulings = rulingsText === undefined ? [] : parseRulings(rulingsText);

  for (const ruling of parsedRulings) {
    if (ruling.supersededBy !== undefined) continue;
    if (!citedRulings.has(ruling.id)) {
      pushFinding(findings, counts, {
        kind: 'ruling-untested',
        chunk: '',
        subject: `Ruling ${ruling.id}`,
        detail: `no test file cites Ruling ${ruling.id}`,
      });
    }
  }

  const unparsedSupersessions: Array<{ ruling: string; sentence: string }> = [];
  for (const ruling of parsedRulings) {
    for (const sentence of ruling.unparsedSupersession) {
      unparsedSupersessions.push({ ruling: ruling.id, sentence });
    }
  }

  const totals = {
    chunks: slugs.length,
    claims: Object.values(inForce).reduce((sum, arr) => sum + arr.length, 0),
    rulings: parsedRulings.length,
    testFiles: discovered.size,
    claimCitations: claimCitationTotal,
    rulingCitations: rulingCitationTotal,
  };

  const result: TraceCheckResult = { findings, counts, totals, unparsedSupersessions };

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  printHumanReport(result);
  return result;
}

const MAX_ITEMS_PER_KIND = 10;

function printHumanReport(result: TraceCheckResult): void {
  const { totals, counts, findings, unparsedSupersessions } = result;

  console.log(
    `Traceability sweep — ${totals.chunks} chunks, ${totals.claims} claims, ${totals.rulings} rulings, ` +
      `${totals.testFiles} test files, ${totals.claimCitations} claim citations, ${totals.rulingCitations} ruling citations`,
  );
  console.log(FINDING_KINDS.map((kind) => `${kind}: ${counts[kind]}`).join('  '));

  for (const kind of FINDING_KINDS) {
    const kindFindings = findings.filter((f) => f.kind === kind);
    if (kindFindings.length === 0) continue;

    console.log(`\n${kind} (${kindFindings.length})`);
    const shown = kindFindings.slice(0, MAX_ITEMS_PER_KIND);
    for (const f of shown) {
      console.log(`  [${f.chunk || '-'}] ${f.subject}: ${f.detail}`);
    }
    const remaining = kindFindings.length - shown.length;
    if (remaining > 0) {
      console.log(`  +${remaining} more — run --json for the full list`);
    }
  }

  if (unparsedSupersessions.length > 0) {
    console.log(`\nunparsed supersessions (${unparsedSupersessions.length})`);
    for (const u of unparsedSupersessions) {
      console.log(`  Ruling ${u.ruling}: ${u.sentence}`);
    }
  }
}
