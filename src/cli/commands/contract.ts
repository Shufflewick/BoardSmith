import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { styleText } from 'node:util';

import { buildFormatFixture, computeFingerprints } from '../../contract/fingerprint.js';
import type { EngineContract, PlatformProtocolVersion } from '../../contract/index.js';
import { computeProtocolHash } from '../../contract/protocol-fingerprint.js';
import { gitNames, gitOutput } from '../lib/git-output.js';
import { npmPackedFiles } from '../lib/npm-packed-files.js';

export interface ContractOptions {
  update?: boolean;
  summary?: string;
  adopt?: boolean;
  regenerateFormat?: boolean;
  mintedSince?: string;
  bumpProtocol?: boolean;
}

const CONTRACT_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../contract/engine-contract.json',
);

const PROTOCOL_PATH = 'src/contract/platform-protocol.json';

const FORMAT_FIXTURE_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../contract/format-fixture.json',
);

function readContract(): EngineContract | null {
  // An installed copy runs from dist/cli.js, where this path does not exist; the contract is a repo-development concern.
  if (!existsSync(CONTRACT_PATH)) return null;
  return JSON.parse(readFileSync(CONTRACT_PATH, 'utf8')) as EngineContract;
}

export function diffContract(
  contract: EngineContract,
  computed: { surfaceHash: string; payloadHash: string; formatHash: string },
): {
  surfaceChanged: boolean;
  payloadChanged: boolean;
  formatChanged: boolean;
  drifted: boolean;
} {
  const surfaceChanged = computed.surfaceHash !== contract.surfaceHash;
  const payloadChanged = computed.payloadHash !== contract.payloadHash;
  // A missing formatHash is drift, not a pass: treating absence as unchanged is how it would stay absent.
  const formatChanged = computed.formatHash !== contract.formatHash;
  return {
    surfaceChanged,
    payloadChanged,
    formatChanged,
    drifted: surfaceChanged || payloadChanged || formatChanged,
  };
}

// --adopt exists because the platform archives each engine build by revision and never overwrites one, so an invisible change needs a number.
export function recordable(
  diff: { drifted: boolean },
  options: { adopt: boolean },
): { record: boolean; reason: "drift" | "adopt" | "nothing" | "adopt-not-needed" } {
  if (diff.drifted) {
    return options.adopt
      ? { record: false, reason: "adopt-not-needed" }
      : { record: true, reason: "drift" };
  }
  if (options.adopt) return { record: true, reason: "adopt" };
  return { record: false, reason: "nothing" };
}

export function nextContract(
  current: EngineContract,
  computed: { surfaceHash: string; payloadHash: string; formatHash: string },
  options: { summary: string; date: string },
): EngineContract {
  const revision = current.revision + 1;

  return {
    revision,
    surfaceHash: computed.surfaceHash,
    payloadHash: computed.payloadHash,
    formatHash: computed.formatHash,
    history: [
      ...current.history,
      {
        revision,
        date: options.date,
        surfaceHash: computed.surfaceHash,
        payloadHash: computed.payloadHash,
        formatHash: computed.formatHash,
        summary: options.summary,
      },
    ],
  };
}

async function packedBlobs(repo: string, ref: string): Promise<Map<string, string>> {
  const dir = mkdtempSync(join(tmpdir(), 'boardsmith-packed-'));
  try {
    // npm applies `files` and its negations to a tree on disk, so the commit is exported, never the working tree.
    await gitOutput(repo, ['archive', '-o', join(dir, 'tree.tar'), ref]);
    execFileSync('tar', ['-xf', 'tree.tar'], { cwd: dir });
    const packed = new Set(npmPackedFiles(dir));
    const blobs = new Map<string, string>();
    for (const line of (await gitOutput(repo, ['ls-tree', '-r', '-z', ref])).split('\0').filter(Boolean)) {
      const tab = line.indexOf('\t');
      const [meta, path] = [line.slice(0, tab), line.slice(tab + 1)];
      if (packed.has(path)) blobs.set(path, meta.split(' ')[2]);
    }
    return blobs;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function unmintedPackedChanges(repo: string, base: string): Promise<string[]> {
  const revisionAt = async (ref: string) =>
    (JSON.parse(await gitOutput(repo, ['show', `${ref}:src/contract/engine-contract.json`])) as { revision: number }).revision;
  if ((await revisionAt('HEAD')) > (await revisionAt(base))) return [];
  if ((await gitNames(repo, ['diff', '--name-only', base, 'HEAD'])).length === 0) return [];
  const [before, after] = await Promise.all([packedBlobs(repo, base), packedBlobs(repo, 'HEAD')]);
  return [...new Set([...before.keys(), ...after.keys()])].filter((path) => before.get(path) !== after.get(path)).sort();
}

const BUMP_PROTOCOL = 'boardsmith contract --bump-protocol --summary "<what changed on the wire, for the platform team>"';

const sameVersion = (a: PlatformProtocolVersion, b: PlatformProtocolVersion | undefined): boolean =>
  b !== undefined && a.version === b.version && a.date === b.date && a.protocolHash === b.protocolHash && a.summary === b.summary;

// A recorded version is never rewritten: the platform holds hosts built for it, so moving its shape would let a bundle and a host that disagree both claim it.
function rewrittenVersions(base: readonly PlatformProtocolVersion[], head: readonly PlatformProtocolVersion[]): string[] {
  return base
    .filter((recorded, index) => !sameVersion(recorded, head[index]))
    .map((recorded) =>
      `This change rewrites version ${recorded.version} of the platform protocol in ${PROTOCOL_PATH}. `
      + 'A recorded version never changes; put it back and record a new one with:\n  ' + BUMP_PROTOCOL);
}

function misnumberedVersions(head: readonly PlatformProtocolVersion[]): string[] {
  return head.slice(1)
    .filter((entry, index) => entry.version !== head[index]!.version + 1)
    .map((entry) => {
      const previous = head[head.indexOf(entry) - 1]!;
      return `In ${PROTOCOL_PATH}, version ${entry.version} follows version ${previous.version}. Each version is one more than the last.`;
    });
}

function unrecordedShapes(head: readonly PlatformProtocolVersion[], computedHash: string): string[] {
  const newest = head.at(-1);
  if (newest === undefined) return [`${PROTOCOL_PATH} records no platform protocol version. Record the first with:\n  ${BUMP_PROTOCOL}`];
  if (newest.protocolHash === computedHash) return [];
  return [
    'A shape that crosses the wire between a game\'s bundle and the platform changed, and platform protocol '
    + `version ${newest.version} records it as it was. Record a new version so the platform can tell bundles `
    + 'built before and after it apart:\n  ' + BUMP_PROTOCOL
    + '\nThe shapes are listed in PlatformProtocol, in src/contract/protocol-fingerprint.ts.',
  ];
}

export function protocolProblems(
  base: readonly PlatformProtocolVersion[],
  head: readonly PlatformProtocolVersion[],
  computedHash: string,
): string[] {
  return [...rewrittenVersions(base, head), ...misnumberedVersions(head), ...unrecordedShapes(head, computedHash)];
}

export function nextProtocol(
  head: readonly PlatformProtocolVersion[],
  protocolHash: string,
  options: { summary: string; date: string },
): PlatformProtocolVersion[] {
  return [...head, { version: (head.at(-1)?.version ?? 0) + 1, date: options.date, protocolHash, summary: options.summary }];
}

const PROTOCOL_FILE = resolve(CONTRACT_PATH, '../platform-protocol.json');

function readProtocol(): PlatformProtocolVersion[] {
  return (JSON.parse(readFileSync(PROTOCOL_FILE, 'utf8')) as { history: PlatformProtocolVersion[] }).history;
}

async function protocolAt(repo: string, ref: string): Promise<PlatformProtocolVersion[]> {
  const listed = await gitNames(repo, ['ls-tree', '--name-only', ref, '--', PROTOCOL_PATH]);
  if (listed.length === 0) return [];
  return (JSON.parse(await gitOutput(repo, ['show', `${ref}:${PROTOCOL_PATH}`])) as { history: PlatformProtocolVersion[] }).history;
}

function reportCheck(contract: EngineContract, diff: ReturnType<typeof diffContract>): void {
  console.log(styleText('cyan', '\nEngine contract\n'));
  console.log(`  revision        ${contract.revision}`);
  console.log(`  surfaceHash     ${contract.surfaceHash}`);
  console.log(`  payloadHash     ${contract.payloadHash}`);
  console.log(`  formatHash      ${contract.formatHash ?? styleText('red', 'none declared')}`);

  const head = contract.history[contract.history.length - 1];
  if (head) console.log(styleText('dim', `\n  r${head.revision} (${head.date}) — ${head.summary}`));

  if (!diff.drifted) {
    console.log(styleText('green', '\n✓ The engine matches its committed contract.\n'));
    return;
  }

  const moved = [
    diff.surfaceChanged && 'exported API surface',
    diff.payloadChanged && 'player-view payload',
    diff.formatChanged && 'world serialization format',
  ].filter(Boolean).join(' and ');

  console.error(styleText('red', `\n✗ Contract drift: the ${moved} changed.\n`));
  console.error('Record it so ShufflewickPub learns about it:');
  console.error(styleText('bold', '  boardsmith contract --update --summary "<one sentence for the platform team>"'));
  console.error(styleText('dim', '\nSee docs/engine-contract.md.\n'));
}

async function reportMinted(base: string): Promise<void> {
  const repo = resolve(CONTRACT_PATH, '../../..');
  // The record and the fingerprint are both read from the working tree, so an uncommitted bump checks against the shapes it records.
  const problems = protocolProblems(await protocolAt(repo, base), readProtocol(), computeProtocolHash());
  if (problems.length === 0) {
    console.log(styleText('green', `\n✓ The platform protocol matches its newest recorded version.\n`));
  } else {
    console.error(styleText('red', '\n✗ Platform protocol\n'));
    for (const problem of problems) console.error(`${problem}\n`);
    console.error(styleText('dim', 'See docs/engine-contract.md.\n'));
    process.exitCode = 1;
  }
  const unminted = await unmintedPackedChanges(repo, base);
  if (unminted.length === 0) {
    console.log(styleText('green', `\n✓ No file the platform packs changed since ${base} without a new engine revision.\n`));
    return;
  }
  console.error(styleText('red', `\n✗ This change alters ${unminted.length} file(s) BoardSmith packs, and mints no engine revision:\n`));
  for (const path of unminted) console.error(`  ${path}`);
  console.error('\nShufflewickPub archives one engine per revision, and refuses to vendor a main that');
  console.error('packs different files under the revision it already holds. Record a revision:');
  console.error(styleText('bold', '  boardsmith contract --update --summary "<one sentence for the platform team>"'));
  console.error('or, when no fingerprint moved (a UI, CLI or docs change):');
  console.error(styleText('bold', '  boardsmith contract --update --adopt --summary "<what changed, for the platform>"'));
  console.error(styleText('dim', '\nThen commit src/contract/engine-contract.json. See docs/engine-contract.md.\n'));
  process.exitCode = 1;
}

export async function contractCommand(options: ContractOptions): Promise<void> {
  const contract = readContract();
  if (contract === null) {
    console.error(styleText('red', '\n`boardsmith contract` only works inside the BoardSmith repository.\n'));
    console.error('It reads and writes src/contract/engine-contract.json, which is a');
    console.error('development-time file — an installed copy of BoardSmith has nothing to record.');
    console.error(styleText('dim', '\nTo see which engine a project is running, check its own vendored copy:'));
    console.error(styleText('dim', '  node_modules/boardsmith/src/contract/engine-contract.json\n'));
    process.exitCode = 1;
    return;
  }
  if (options.mintedSince !== undefined) {
    if (options.update || options.adopt || options.summary !== undefined || options.regenerateFormat || options.bumpProtocol) {
      console.error(styleText('red', '\n--minted-since only checks, so it cannot be combined with --update, --adopt, --summary, --regenerate-format or --bump-protocol.\n'));
      console.error('Record the revision first, commit it, then run the check on its own.\n');
      process.exitCode = 1;
      return;
    }
    await reportMinted(options.mintedSince);
    return;
  }
  if (options.bumpProtocol === true) {
    bumpProtocol(options);
    return;
  }
  // Regenerating the corpus ends every world holding the old bytes, so it is its own flag, run before the fingerprints refuse the old corpus.
  if (options.regenerateFormat === true) {
    const fixture = await buildFormatFixture();
    writeFileSync(FORMAT_FIXTURE_PATH, `${JSON.stringify(fixture, null, 2)}\n`);
    console.log(styleText('yellow', '\n! Regenerated src/contract/format-fixture.json.\n'));
    console.log('Every world whose partitions were written under the OLD corpus can no longer');
    console.log('be read by this engine. On ShufflewickPub those worlds end: there is no');
    console.log('migration, because nothing can read them.');
    console.log(styleText('dim', '\nRecord the new format:'));
    console.log(styleText('dim', '  boardsmith contract --update --summary "<what stored bytes now look like>"\n'));
  }

  const computed = await computeFingerprints();
  const diff = diffContract(contract, computed);

  if (!options.update) {
    reportCheck(contract, diff);
    if (diff.drifted) process.exitCode = 1;
    return;
  }

  const summary = (options.summary ?? '').trim();
  if (!summary) {
    console.error(styleText('red', '\n--summary is required when recording a contract revision.\n'));
    console.error('It is the text ShufflewickPub\'s `npm run vendor:check` shows the person');
    console.error('deciding whether to re-vendor, so write it for them:');
    console.error(styleText('bold', '  boardsmith contract --update --summary "Deck defaults to count-only; draw piles report size again"'));
    console.error('');
    process.exitCode = 1;
    return;
  }

  const verdict = recordable(diff, { adopt: options.adopt === true });
  if (verdict.reason === 'nothing') {
    console.error(styleText('yellow', '\nNothing to record — the API surface, the player-view payload and the world serialization format are all unchanged.\n'));
    console.error('If your change affects the platform in a way neither fingerprint can see');
    console.error('(an exported TYPE, say — see the KNOWN LIMIT in src/contract/fingerprint.ts),');
    console.error('extend the fixture in fingerprint.ts so it does, then re-run this.\n');
    console.error('If nothing a fingerprint COULD see changed and the platform still has to run');
    console.error('this build — a performance fix, which alters no surface, no payload and no');
    console.error('stored byte — it needs a number of its own, because the platform archives an');
    console.error('engine build under its revision and will not overwrite one:');
    console.error(styleText('bold', '  boardsmith contract --update --adopt --summary "<why the platform must run this build>"'));
    console.error('');
    process.exitCode = 1;
    return;
  }
  if (verdict.reason === 'adopt-not-needed') {
    console.error(styleText('yellow', '\n--adopt is for a change no fingerprint can see, and this one moved the contract.\n'));
    console.error('Record it as the ordinary revision it is, without the flag:');
    console.error(styleText('bold', '  boardsmith contract --update --summary "<one sentence for the platform team>"'));
    console.error('');
    process.exitCode = 1;
    return;
  }

  const updated = nextContract(contract, computed, {
    summary,
    date: new Date().toISOString().slice(0, 10),
  });

  writeFileSync(CONTRACT_PATH, `${JSON.stringify(updated, null, 2)}\n`);

  const changed = [
    diff.surfaceChanged && 'exported API surface',
    diff.payloadChanged && 'player-view payload',
    diff.formatChanged && styleText('yellow',
      'world serialization format (a live world may not cross this)',
    ),
    verdict.reason === 'adopt' && 'nothing a fingerprint can see — recorded so the platform can archive and run this build',
  ].filter(Boolean);

  console.log(styleText('green', `\n✓ Engine contract revision ${contract.revision} → ${updated.revision}`));
  console.log(`  Changed: ${changed.join(', ')}`);
  console.log(`  Summary: ${summary}`);
  console.log(styleText('dim', '\nCommit src/contract/engine-contract.json, then re-vendor on the platform:'));
  console.log(styleText('dim', '  cd ~/ShufflewickPub && npm run vendor:boardsmith\n'));
}

// Prints why the options cannot record a version, or gives the summary to record it with.
function bumpSummary(options: ContractOptions): string | undefined {
  if (options.update || options.adopt || options.regenerateFormat) {
    console.error(styleText('red', '\n--bump-protocol records a platform protocol version on its own, so it cannot be combined with --update, --adopt or --regenerate-format.\n'));
    console.error('Run each as its own command.\n');
    return undefined;
  }
  const summary = options.summary?.trim();
  if (!summary) {
    console.error(styleText('red', '\n--summary is required when recording a platform protocol version.\n'));
    console.error('Say what changed on the wire, for the platform team:');
    console.error(styleText('bold', '  boardsmith contract --bump-protocol --summary "Op results carry the seat that acted"\n'));
  }
  return summary;
}

function bumpProtocol(options: ContractOptions): void {
  const summary = bumpSummary(options);
  if (!summary) {
    process.exitCode = 1;
    return;
  }
  const history = readProtocol();
  const protocolHash = computeProtocolHash();
  if (history.at(-1)?.protocolHash === protocolHash) {
    console.error(styleText('yellow', '\nNothing to record: no shape that crosses the wire between a bundle and the platform changed.\n'));
    process.exitCode = 1;
    return;
  }
  const next = nextProtocol(history, protocolHash, { summary, date: new Date().toISOString().slice(0, 10) });
  writeFileSync(PROTOCOL_FILE, `${JSON.stringify({ history: next }, null, 2)}\n`);
  console.log(styleText('green', `\n✓ Platform protocol version ${next.at(-1)!.version}`));
  console.log(styleText('dim', `\nCommit ${PROTOCOL_PATH}. It is a packed file, so the change also mints an engine revision:`));
  console.log(styleText('dim', '  boardsmith contract --update --summary "<one sentence for the platform team>"\n'));
}
