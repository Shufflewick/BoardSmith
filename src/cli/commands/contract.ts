import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { styleText } from 'node:util';

import { buildFormatFixture, computeFormatHash } from '../../contract/fingerprint.js';
import type { EngineContract, PlatformProtocolVersion } from '../../contract/index.js';
import { computeProtocolHash } from '../../contract/protocol-fingerprint.js';
import { computeRealtimeHash } from '../../contract/realtime-fingerprint.js';
import { computeRulesWireMembers } from '../../contract/rules-wire-fingerprint.js';
import { REALTIME_PROTOCOL_VERSION } from '../../realtime/protocol.js';
import { gitNames, gitOutput } from '../lib/git-output.js';

export interface ContractOptions {
  update?: boolean;
  summary?: string;
  regenerateFormat?: boolean;
  since?: string;
  bumpProtocol?: boolean;
  recordRealtime?: boolean;
  recordRulesWire?: boolean;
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

const RECORD_FORMAT = 'boardsmith contract --update --summary "<what stored bytes now look like>"';

function readContract(): EngineContract | null {
  // An installed copy runs from dist/cli.js, where this path does not exist; the contract is a repo-development concern.
  if (!existsSync(CONTRACT_PATH)) return null;
  return JSON.parse(readFileSync(CONTRACT_PATH, 'utf8')) as EngineContract;
}

export function nextContract(
  current: EngineContract,
  formatHash: string,
  options: { summary: string; date: string },
): EngineContract {
  const revision = current.revision + 1;
  return {
    revision,
    formatHash,
    history: [...current.history, { revision, date: options.date, formatHash, summary: options.summary }],
  };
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

export type RealtimeRecord = Readonly<Record<string, string>>;

const REALTIME_PATH = 'src/contract/realtime-protocol.json';
const RECORD_REALTIME = 'boardsmith contract --record-realtime';

// A published page and a platform relay that both claim a version must read its messages alike, so a version's fingerprint never changes once recorded.
const newestRecorded = (...records: RealtimeRecord[]): number => Math.max(0, ...records.flatMap(Object.keys).map(Number));

// A page published for an earlier version may still speak it, so a version below the newest recorded is never used again.
function lowered(version: number, newest: number): string[] {
  if (version >= newest) return [];
  return [
    `REALTIME_PROTOCOL_VERSION is ${version}, below version ${newest} already recorded in ${REALTIME_PATH}. A version is never `
    + `used again for another wire; raise REALTIME_PROTOCOL_VERSION in src/realtime/protocol.ts above ${newest} and record it with:\n  ${RECORD_REALTIME}`,
  ];
}

export function realtimeProblems(base: RealtimeRecord, head: RealtimeRecord, version: number, computedHash: string): string[] {
  const rewritten = Object.keys(base)
    .filter((recorded) => head[recorded] !== base[recorded])
    .map((recorded) =>
      `This change rewrites the fingerprint of real-time protocol version ${recorded} in ${REALTIME_PATH}. `
      + 'A recorded version never changes; put it back, raise REALTIME_PROTOCOL_VERSION in src/realtime/protocol.ts, '
      + `and record the new version with:\n  ${RECORD_REALTIME}`);
  const below = lowered(version, newestRecorded(base, head));
  if (below.length > 0) return [...rewritten, ...below];
  const recorded = head[version];
  if (recorded === undefined) {
    return [...rewritten, `Real-time protocol version ${version} has no recorded fingerprint in ${REALTIME_PATH}. Record it with:\n  ${RECORD_REALTIME}`];
  }
  if (recorded === computedHash) return rewritten;
  return [
    ...rewritten,
    'A real-time message, one of its parsers, or a constant a page and its relay share changed, and '
    + `real-time protocol version ${version} records it as it was. A page and a relay built on either side of this change `
    + `would both claim version ${version} and read each other's messages differently. Raise REALTIME_PROTOCOL_VERSION `
    + `in src/realtime/protocol.ts, then record the new version with:\n  ${RECORD_REALTIME}`
    + '\nThe wire is listed in RealtimeProtocol, in src/contract/realtime-fingerprint.ts.',
  ];
}

export function nextRealtime(head: RealtimeRecord, version: number, realtimeHash: string): RealtimeRecord {
  const [below] = lowered(version, newestRecorded(head));
  if (below !== undefined) throw new Error(below);
  const recorded = head[version];
  if (recorded !== undefined && recorded !== realtimeHash) {
    throw new Error(
      `Real-time protocol version ${version} is already recorded with another wire. A page or relay built for it may be published, `
      + 'so raise REALTIME_PROTOCOL_VERSION in src/realtime/protocol.ts, then record the new version.',
    );
  }
  return { ...head, [version]: realtimeHash };
}

const REALTIME_FILE = resolve(CONTRACT_PATH, '../realtime-protocol.json');

function readRealtime(): RealtimeRecord {
  return (JSON.parse(readFileSync(REALTIME_FILE, 'utf8')) as { fingerprints: RealtimeRecord }).fingerprints;
}

async function realtimeAt(repo: string, ref: string): Promise<RealtimeRecord> {
  const listed = await gitNames(repo, ['ls-tree', '--name-only', ref, '--', REALTIME_PATH]);
  if (listed.length === 0) return {};
  return (JSON.parse(await gitOutput(repo, ['show', `${ref}:${REALTIME_PATH}`])) as { fingerprints: RealtimeRecord }).fingerprints;
}

async function reportRealtime(since: string | undefined): Promise<boolean> {
  const repo = resolve(CONTRACT_PATH, '../../..');
  const base = since === undefined ? {} : await realtimeAt(repo, since);
  const problems = realtimeProblems(base, readRealtime(), REALTIME_PROTOCOL_VERSION, computeRealtimeHash());
  if (problems.length === 0) {
    console.log(styleText('green', '✓ The real-time protocol matches the fingerprint recorded for its version.\n'));
    return true;
  }
  console.error(styleText('red', '✗ Real-time protocol\n'));
  for (const problem of problems) console.error(`${problem}\n`);
  console.error(styleText('dim', 'See docs/engine-contract.md.\n'));
  return false;
}

function recordRealtime(options: ContractOptions): void {
  if (options.since !== undefined || options.update || options.regenerateFormat || options.bumpProtocol || options.recordRulesWire) {
    console.error(styleText('red', '\n--record-realtime records the real-time protocol on its own, so it cannot be combined with --since, --update, --regenerate-format, --bump-protocol or --record-rules-wire.\n'));
    console.error('Run each as its own command.\n');
    process.exitCode = 1;
    return;
  }
  const head = readRealtime();
  const realtimeHash = computeRealtimeHash();
  if (head[REALTIME_PROTOCOL_VERSION] === realtimeHash) {
    console.error(styleText('yellow', `\nNothing to record: real-time protocol version ${REALTIME_PROTOCOL_VERSION} already records this wire.\n`));
    process.exitCode = 1;
    return;
  }
  let next: RealtimeRecord;
  try {
    next = nextRealtime(head, REALTIME_PROTOCOL_VERSION, realtimeHash);
  } catch (error) {
    console.error(styleText('red', `\n${(error as Error).message}\n`));
    process.exitCode = 1;
    return;
  }
  writeFileSync(REALTIME_FILE, `${JSON.stringify({ fingerprints: next }, null, 2)}\n`);
  console.log(styleText('green', `\n✓ Real-time protocol version ${REALTIME_PROTOCOL_VERSION}`));
  console.log(styleText('dim', `\nCommit ${REALTIME_PATH}.\n`));
}

// Each recorded version of the rules wire, by number, and the fingerprint of each member it has.
export type RulesWireRecord = Readonly<Record<string, Readonly<Record<string, string>>>>;

const RULES_WIRE_PATH = 'src/contract/rules-wire.json';
const RECORD_RULES_WIRE = 'boardsmith contract --record-rules-wire';

const versionsOf = (record: RulesWireRecord): number[] => Object.keys(record).map(Number).sort((a, b) => a - b);

// A host built for a version calls each of its members, so none may change or go once recorded; each is checked once, against the first version that has it.
function brokenMembers(head: RulesWireRecord, members: Readonly<Record<string, string>>): string[] {
  const firstRecorded = new Map<string, [number, string]>();
  for (const version of versionsOf(head)) {
    for (const [member, recorded] of Object.entries(head[version]!)) if (!firstRecorded.has(member)) firstRecorded.set(member, [version, recorded]);
  }
  return [...firstRecorded].flatMap(([member, [version, recorded]]) => {
    if (!Object.hasOwn(members, member)) {
      return [`The rules wire no longer has ${member}, which version ${version} has, and a host built for version ${version} calls it. Put it back in RulesWire, in src/next/wire.ts.`];
    }
    if (members[member] === recorded) return [];
    return [
      `The rules wire member ${member} changed since version ${version} recorded it, so a host built for version ${version} would call it and get something else. `
      + 'The wire only grows: put it back as it was and add a member with a new name, then record a new version with:\n  ' + RECORD_RULES_WIRE,
    ];
  });
}

function addedMembers(head: RulesWireRecord, members: Readonly<Record<string, string>>): string[] {
  const newest = versionsOf(head).at(-1);
  return Object.keys(members).filter((member) => newest === undefined || !Object.hasOwn(head[newest]!, member));
}

export function rulesWireProblems(base: RulesWireRecord, head: RulesWireRecord, members: Readonly<Record<string, string>>): string[] {
  const rewritten = versionsOf(base)
    .filter((version) => JSON.stringify(head[version]) !== JSON.stringify(base[version]))
    .map((version) => `This change rewrites version ${version} of the rules wire in ${RULES_WIRE_PATH}. A recorded version never changes; put it back.`);
  const versions = versionsOf(head);
  const misnumbered = versions
    .filter((version, index) => version !== index + 1)
    .map((version) => `In ${RULES_WIRE_PATH}, version ${version} is out of place: versions count up from 1, one at a time.`);
  const shrunk = versions.slice(1)
    .filter((version) => Object.entries(head[version - 1] ?? {}).some(([member, recorded]) => head[version]![member] !== recorded))
    .map((version) => `In ${RULES_WIRE_PATH}, version ${version} drops or changes a member of version ${version - 1}. Each version keeps every member of the one before.`);
  const added = addedMembers(head, members);
  const unrecorded = added.length === 0
    ? []
    : [`The rules wire gained ${added.join(', ')} since version ${versions.at(-1) ?? 0}. Record the new version so a host can tell which bundles have it:\n  ${RECORD_RULES_WIRE}`];
  return [...rewritten, ...misnumbered, ...shrunk, ...brokenMembers(head, members), ...unrecorded];
}

export function nextRulesWire(head: RulesWireRecord, members: Readonly<Record<string, string>>): RulesWireRecord {
  const [broken] = brokenMembers(head, members);
  if (broken !== undefined) throw new Error(broken);
  if (addedMembers(head, members).length === 0) throw new Error('Nothing to record: the newest version of the rules wire already has every member.');
  return { ...head, [(versionsOf(head).at(-1) ?? 0) + 1]: members };
}

const RULES_WIRE_FILE = resolve(CONTRACT_PATH, '../rules-wire.json');

function readRulesWire(): RulesWireRecord {
  return (JSON.parse(readFileSync(RULES_WIRE_FILE, 'utf8')) as { versions: RulesWireRecord }).versions;
}

async function rulesWireAt(repo: string, ref: string): Promise<RulesWireRecord> {
  const listed = await gitNames(repo, ['ls-tree', '--name-only', ref, '--', RULES_WIRE_PATH]);
  if (listed.length === 0) return {};
  return (JSON.parse(await gitOutput(repo, ['show', `${ref}:${RULES_WIRE_PATH}`])) as { versions: RulesWireRecord }).versions;
}

async function reportRulesWire(since: string | undefined): Promise<boolean> {
  const repo = resolve(CONTRACT_PATH, '../../..');
  const base = since === undefined ? {} : await rulesWireAt(repo, since);
  const problems = rulesWireProblems(base, readRulesWire(), computeRulesWireMembers());
  if (problems.length === 0) {
    console.log(styleText('green', '✓ The rules wire matches its newest recorded version.\n'));
    return true;
  }
  console.error(styleText('red', '✗ Rules wire\n'));
  for (const problem of problems) console.error(`${problem}\n`);
  console.error(styleText('dim', 'See docs/engine-contract.md.\n'));
  return false;
}

function recordRulesWire(options: ContractOptions): void {
  if (options.since !== undefined || options.update || options.regenerateFormat || options.bumpProtocol || options.recordRealtime) {
    console.error(styleText('red', '\n--record-rules-wire records the rules wire on its own, so it cannot be combined with another option.\n'));
    process.exitCode = 1;
    return;
  }
  const head = readRulesWire();
  const members = computeRulesWireMembers();
  let next: RulesWireRecord;
  try {
    next = nextRulesWire(head, members);
  } catch (error) {
    console.error(styleText('red', `\n${(error as Error).message}\n`));
    process.exitCode = 1;
    return;
  }
  // The rest of the file, such as the carry cap, is kept as it was.
  const file = JSON.parse(readFileSync(RULES_WIRE_FILE, 'utf8')) as Record<string, unknown>;
  writeFileSync(RULES_WIRE_FILE, `${JSON.stringify({ ...file, versions: next }, null, 2)}\n`);
  console.log(styleText('green', `\n✓ Rules wire version ${versionsOf(next).at(-1)}`));
  console.log(styleText('dim', `\nCommit ${RULES_WIRE_PATH}.\n`));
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

function reportFormat(contract: EngineContract, formatHash: string): boolean {
  console.log(styleText('cyan', '\nEngine contract\n'));
  console.log(`  revision        ${contract.revision}`);
  console.log(`  formatHash      ${contract.formatHash}`);

  const head = contract.history[contract.history.length - 1];
  if (head) console.log(styleText('dim', `\n  r${head.revision} (${head.date}) — ${head.summary}`));

  if (formatHash === contract.formatHash) {
    console.log(styleText('green', '\n✓ The engine stores a world\'s partitions in the recorded format.\n'));
    return true;
  }
  console.error(styleText('red', '\n✗ The stored world format changed.\n'));
  console.error('This engine reads or writes a world\'s partitions differently from the format recorded in');
  console.error('src/contract/engine-contract.json. A world bundle built with it declares a new world.formatHash,');
  console.error('and the platform will not move a world stored in the old format onto it. If that is intended,');
  console.error('record it:');
  console.error(styleText('bold', `  ${RECORD_FORMAT}`));
  console.error(styleText('dim', '\nSee docs/engine-contract.md.\n'));
  return false;
}

// The record and the fingerprint are both read from the working tree, so an uncommitted bump checks against the shapes it records.
async function reportProtocol(since: string | undefined): Promise<boolean> {
  const repo = resolve(CONTRACT_PATH, '../../..');
  const base = since === undefined ? [] : await protocolAt(repo, since);
  const problems = protocolProblems(base, readProtocol(), computeProtocolHash());
  if (problems.length === 0) {
    console.log(styleText('green', '✓ The platform protocol matches its newest recorded version.\n'));
    return true;
  }
  console.error(styleText('red', '✗ Platform protocol\n'));
  for (const problem of problems) console.error(`${problem}\n`);
  console.error(styleText('dim', 'See docs/engine-contract.md.\n'));
  return false;
}

export async function contractCommand(options: ContractOptions): Promise<void> {
  const contract = readContract();
  if (contract === null) {
    console.error(styleText('red', '\n`boardsmith contract` only works inside the BoardSmith repository.\n'));
    console.error('It reads and writes src/contract/engine-contract.json, which is a');
    console.error('development-time file — an installed copy of BoardSmith has nothing to record.');
    console.error(styleText('dim', '\nTo see which engine a project is running, check its own installed copy:'));
    console.error(styleText('dim', '  node_modules/boardsmith/src/contract/engine-contract.json\n'));
    process.exitCode = 1;
    return;
  }
  if (options.since !== undefined && (options.update || options.regenerateFormat || options.bumpProtocol)) {
    console.error(styleText('red', '\n--since only checks, so it cannot be combined with --update, --regenerate-format or --bump-protocol.\n'));
    console.error('Record the change first, commit it, then run the check on its own.\n');
    process.exitCode = 1;
    return;
  }
  if (options.summary !== undefined && !options.update && !options.bumpProtocol) {
    console.error(styleText('red', '\n--summary goes with --update or --bump-protocol, and records nothing on its own.\n'));
    console.error('To record an engine revision with it:');
    console.error(styleText('bold', '  boardsmith contract --update --summary "<one sentence for game authors>"\n'));
    process.exitCode = 1;
    return;
  }
  if (options.recordRealtime === true) {
    recordRealtime(options);
    return;
  }
  if (options.recordRulesWire === true) {
    recordRulesWire(options);
    return;
  }
  if (options.bumpProtocol === true) {
    bumpProtocol(options);
    return;
  }
  // Regenerating the corpus strands every world holding the old bytes, so it is its own flag, run before the fingerprint refuses the old corpus.
  if (options.regenerateFormat === true) {
    const fixture = await buildFormatFixture();
    writeFileSync(FORMAT_FIXTURE_PATH, `${JSON.stringify(fixture, null, 2)}\n`);
    console.log(styleText('yellow', '\n! Regenerated src/contract/format-fixture.json.\n'));
    console.log('A world whose partitions were written under the OLD corpus cannot be read by this');
    console.log('engine. On ShufflewickPub such a world cannot move onto a bundle built with it:');
    console.log('the platform refuses the upgrade, because nothing in the new bundle can read it.');
    console.log(styleText('dim', '\nRecord the new format:'));
    console.log(styleText('dim', `  ${RECORD_FORMAT}\n`));
  }

  const formatHash = await computeFormatHash();

  if (!options.update) {
    const formatHolds = reportFormat(contract, formatHash);
    const protocolHolds = await reportProtocol(options.since);
    const realtimeHolds = await reportRealtime(options.since);
    const rulesWireHolds = await reportRulesWire(options.since);
    if (!formatHolds || !protocolHolds || !realtimeHolds || !rulesWireHolds) process.exitCode = 1;
    return;
  }

  const summary = (options.summary ?? '').trim();
  if (!summary) {
    console.error(styleText('red', '\n--summary is required when recording an engine revision.\n'));
    console.error('`boardsmith validate` shows it to a game author whose code stops compiling');
    console.error('after this change, so write it for them, naming what changed:');
    console.error(styleText('bold', '  boardsmith contract --update --summary "Deck defaults to count-only; draw piles report size again"'));
    console.error('');
    process.exitCode = 1;
    return;
  }

  const updated = nextContract(contract, formatHash, {
    summary,
    date: new Date().toISOString().slice(0, 10),
  });

  writeFileSync(CONTRACT_PATH, `${JSON.stringify(updated, null, 2)}\n`);

  console.log(styleText('green', `\n✓ Engine revision ${contract.revision} → ${updated.revision}`));
  if (formatHash !== contract.formatHash) {
    console.log(styleText('yellow', '  The stored world format changed: a world stored in the old format cannot move onto a bundle built with this engine.'));
  }
  console.log(`  Summary: ${summary}`);
  console.log(styleText('dim', '\nCommit src/contract/engine-contract.json.\n'));
}

// Prints why the options cannot record a version, or gives the summary to record it with.
function bumpSummary(options: ContractOptions): string | undefined {
  if (options.update || options.regenerateFormat) {
    console.error(styleText('red', '\n--bump-protocol records a platform protocol version on its own, so it cannot be combined with --update or --regenerate-format.\n'));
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
  console.log(styleText('dim', `\nCommit ${PROTOCOL_PATH}.\n`));
}
