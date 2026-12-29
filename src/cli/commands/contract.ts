import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { styleText } from 'node:util';

import type { EngineContract } from '../../contract/index.js';
import { computePageHash } from '../../contract/page-fingerprint.js';
import { computeRealtimeHash } from '../../contract/realtime-fingerprint.js';
import { computeRulesWireMembers } from '../../contract/rules-wire-fingerprint.js';
import { FIRST_RULES_WIRE } from '../../stepped/manifest.js';
import { REALTIME_PROTOCOL_VERSION } from '../../realtime/protocol.js';
import { PAGE_FORMAT_VERSION } from '../../ui/host/format.js';
import { gitNames, gitOutput } from '../lib/git-output.js';

export interface ContractOptions {
  update?: boolean;
  summary?: string;
  since?: string;
  recordRealtime?: boolean;
  recordPageFormat?: boolean;
  recordRulesWire?: boolean;
}

const CONTRACT_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../contract/engine-contract.json',
);

function readContract(): EngineContract | null {
  // An installed copy runs from dist/cli.js, where this path does not exist; the contract is a repo-development concern.
  if (!existsSync(CONTRACT_PATH)) return null;
  return JSON.parse(readFileSync(CONTRACT_PATH, 'utf8')) as EngineContract;
}

export function nextContract(current: EngineContract, options: { summary: string; date: string }): EngineContract {
  const revision = current.revision + 1;
  return { revision, history: [...current.history, { revision, date: options.date, summary: options.summary }] };
}

// Each recorded version of a message format, by number, and its fingerprint.
export type VersionRecord = Readonly<Record<string, string>>;

// A format whose two sides may come from different BoardSmith versions, so each version's messages are recorded and never change.
export interface MessageFormat {
  readonly name: string;
  readonly version: number;
  readonly constant: string;
  readonly source: string;
  readonly path: string;
  readonly record: string;
  // The two sides that both claim a version.
  readonly sides: string;
  readonly listed: string;
  fingerprint(): string;
}

export const REALTIME: MessageFormat = {
  name: 'real-time protocol',
  version: REALTIME_PROTOCOL_VERSION,
  constant: 'REALTIME_PROTOCOL_VERSION',
  source: 'src/realtime/protocol.ts',
  path: 'src/contract/realtime-protocol.json',
  record: 'boardsmith contract --record-realtime',
  sides: 'a page and a relay',
  listed: 'RealtimeProtocol, in src/contract/realtime-fingerprint.ts',
  fingerprint: computeRealtimeHash,
};

export const PAGE_FORMAT: MessageFormat = {
  name: 'page format',
  version: PAGE_FORMAT_VERSION,
  constant: 'PAGE_FORMAT_VERSION',
  source: 'src/ui/host/format.ts',
  path: 'src/contract/page-format.json',
  record: 'boardsmith contract --record-page-format',
  sides: 'a game page and a host',
  listed: 'PageFormat, in src/contract/page-fingerprint.ts',
  fingerprint: computePageHash,
};

const newestRecorded = (...records: VersionRecord[]): number => Math.max(0, ...records.flatMap(Object.keys).map(Number));

// A page published for an earlier version may still speak it, so a version below the newest recorded is never used again.
function lowered({ constant, version, path, source, record }: MessageFormat, newest: number): string[] {
  if (version >= newest) return [];
  return [
    `${constant} is ${version}, below version ${newest} already recorded in ${path}. A version is never `
    + `used again for other messages; raise ${constant} in ${source} above ${newest} and record it with:\n  ${record}`,
  ];
}

export function formatProblems(format: MessageFormat, base: VersionRecord, head: VersionRecord, computed: string): string[] {
  const { name, version, constant, source, path, record, sides, listed } = format;
  const rewritten = Object.keys(base)
    .filter((recorded) => head[recorded] !== base[recorded])
    .map((recorded) =>
      `This change rewrites the fingerprint of ${name} version ${recorded} in ${path}. `
      + `A recorded version never changes; put it back, raise ${constant} in ${source}, and record the new version with:\n  ${record}`);
  const below = lowered(format, newestRecorded(base, head));
  if (below.length > 0) return [...rewritten, ...below];
  const recorded = head[version];
  if (recorded === undefined) return [...rewritten, `Version ${version} of the ${name} has no recorded fingerprint in ${path}. Record it with:\n  ${record}`];
  if (recorded === computed) return rewritten;
  return [
    ...rewritten,
    `A message, one of its readers, or a constant ${sides} share changed, and ${name} version ${version} records it as it was. `
    + `Built on either side of this change, ${sides} would both claim version ${version} and read each other's messages differently. `
    + `Raise ${constant} in ${source}, then record the new version with:\n  ${record}\nThe messages are listed in ${listed}.`,
  ];
}

export function nextVersion(format: MessageFormat, head: VersionRecord, computed: string): VersionRecord {
  const { name, version, constant, source } = format;
  const [below] = lowered(format, newestRecorded(head));
  if (below !== undefined) throw new Error(below);
  const recorded = head[version];
  if (recorded === computed) throw new Error(`Nothing to record: ${name} version ${version} already records these messages.`);
  if (recorded !== undefined) {
    throw new Error(`Version ${version} of the ${name} is already recorded with other messages, and a page built for it may be published. Raise ${constant} in ${source}, then record the new version.`);
  }
  return { ...head, [version]: computed };
}

const REPO = resolve(CONTRACT_PATH, '../../..');

const fingerprintsIn = (file: string): VersionRecord => (JSON.parse(file) as { fingerprints: VersionRecord }).fingerprints;
const readVersions = ({ path }: MessageFormat): VersionRecord => fingerprintsIn(readFileSync(join(REPO, path), 'utf8'));

async function versionsAt({ path }: MessageFormat, ref: string): Promise<VersionRecord> {
  const listed = await gitNames(REPO, ['ls-tree', '--name-only', ref, '--', path]);
  return listed.length === 0 ? {} : fingerprintsIn(await gitOutput(REPO, ['show', `${ref}:${path}`]));
}

async function reportFormat(format: MessageFormat, since: string | undefined): Promise<boolean> {
  const base = since === undefined ? {} : await versionsAt(format, since);
  const problems = formatProblems(format, base, readVersions(format), format.fingerprint());
  if (problems.length === 0) {
    console.log(styleText('green', `✓ The ${format.name} matches the fingerprint recorded for its version.\n`));
    return true;
  }
  console.error(styleText('red', `✗ The ${format.name}\n`));
  for (const problem of problems) console.error(`${problem}\n`);
  console.error(styleText('dim', 'See docs/engine-contract.md.\n'));
  return false;
}

function recordFormat(format: MessageFormat): void {
  let next: VersionRecord;
  try {
    next = nextVersion(format, readVersions(format), format.fingerprint());
  } catch (error) {
    console.error(styleText('red', `\n${(error as Error).message}\n`));
    process.exitCode = 1;
    return;
  }
  writeFileSync(join(REPO, format.path), `${JSON.stringify({ fingerprints: next }, null, 2)}\n`);
  console.log(styleText('green', `\n✓ Recorded ${format.name} version ${format.version}`));
  console.log(styleText('dim', `\nCommit ${format.path}.\n`));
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
      return [`The rules wire no longer has ${member}, which version ${version} has, and a host built for version ${version} calls it. Put it back in RulesWire, in src/stepped/wire.ts.`];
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
  // The versions before the first are retired: no host runs a bundle of one.
  const rewritten = versionsOf(base)
    .filter((version) => version >= FIRST_RULES_WIRE && JSON.stringify(head[version]) !== JSON.stringify(base[version]))
    .map((version) => `This change rewrites version ${version} of the rules wire in ${RULES_WIRE_PATH}. A recorded version never changes; put it back.`);
  const versions = versionsOf(head);
  const misnumbered = versions
    .filter((version, index) => version !== FIRST_RULES_WIRE + index)
    .map((version) => `In ${RULES_WIRE_PATH}, version ${version} is out of place: versions count up from ${FIRST_RULES_WIRE}, one at a time.`);
  const shrunk = versions.slice(1)
    .filter((version) => Object.entries(head[version - 1] ?? {}).some(([member, recorded]) => head[version]![member] !== recorded))
    .map((version) => `In ${RULES_WIRE_PATH}, version ${version} drops or changes a member of version ${version - 1}. Each version keeps every member of the one before.`);
  const added = addedMembers(head, members);
  const unrecorded = added.length === 0
    ? []
    : [`The rules wire gained ${added.join(', ')} since version ${versions.at(-1) ?? FIRST_RULES_WIRE - 1}. Record the new version so a host can tell which bundles have it:\n  ${RECORD_RULES_WIRE}`];
  return [...rewritten, ...misnumbered, ...shrunk, ...brokenMembers(head, members), ...unrecorded];
}

export function nextRulesWire(head: RulesWireRecord, members: Readonly<Record<string, string>>): RulesWireRecord {
  const [broken] = brokenMembers(head, members);
  if (broken !== undefined) throw new Error(broken);
  if (addedMembers(head, members).length === 0) throw new Error('Nothing to record: the newest version of the rules wire already has every member.');
  return { ...head, [(versionsOf(head).at(-1) ?? FIRST_RULES_WIRE - 1) + 1]: members };
}

const RULES_WIRE_FILE = resolve(CONTRACT_PATH, '../rules-wire.json');

function readRulesWire(): RulesWireRecord {
  return (JSON.parse(readFileSync(RULES_WIRE_FILE, 'utf8')) as { versions: RulesWireRecord }).versions;
}

async function rulesWireAt(ref: string): Promise<RulesWireRecord> {
  const listed = await gitNames(REPO, ['ls-tree', '--name-only', ref, '--', RULES_WIRE_PATH]);
  if (listed.length === 0) return {};
  return (JSON.parse(await gitOutput(REPO, ['show', `${ref}:${RULES_WIRE_PATH}`])) as { versions: RulesWireRecord }).versions;
}

async function reportRulesWire(since: string | undefined): Promise<boolean> {
  const base = since === undefined ? {} : await rulesWireAt(since);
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

function recordRulesWire(): void {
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

export async function contractCommand(options: ContractOptions): Promise<void> {
  const contract = readContract();
  if (contract === null) {
    console.error(styleText('red', '\n`boardsmith contract` only works inside the BoardSmith repository.\n'));
    console.error('It reads and writes src/contract/engine-contract.json, which is a');
    console.error('development-time file — an installed copy of BoardSmith has nothing to record.');
    console.error(styleText('dim', '\nTo see which engine a project is running, check its own installed copy:'));
    console.error(styleText('dim', '  node_modules/@boardsmith/engine/src/contract/engine-contract.json\n'));
    process.exitCode = 1;
    return;
  }
  if (options.since !== undefined && options.update) {
    console.error(styleText('red', '\n--since only checks, so it cannot be combined with --update.\n'));
    console.error('Record the change first, commit it, then run the check on its own.\n');
    process.exitCode = 1;
    return;
  }
  if (options.summary !== undefined && !options.update) {
    console.error(styleText('red', '\n--summary goes with --update, and records nothing on its own.\n'));
    console.error('To record an engine revision with it:');
    console.error(styleText('bold', '  boardsmith contract --update --summary "<one sentence for game authors>"\n'));
    process.exitCode = 1;
    return;
  }
  const recording = [
    ...(options.recordRealtime === true ? [{ flag: '--record-realtime', record: () => recordFormat(REALTIME) }] : []),
    ...(options.recordPageFormat === true ? [{ flag: '--record-page-format', record: () => recordFormat(PAGE_FORMAT) }] : []),
    ...(options.recordRulesWire === true ? [{ flag: '--record-rules-wire', record: recordRulesWire }] : []),
  ];
  const [asked] = recording;
  if (asked !== undefined) {
    if (recording.length > 1 || options.since !== undefined || options.update) {
      console.error(styleText('red', `\n${asked.flag} records one thing on its own, so it cannot be combined with another option. Run each as its own command.\n`));
      process.exitCode = 1;
      return;
    }
    asked.record();
    return;
  }
  if (!options.update) {
    const realtimeHolds = await reportFormat(REALTIME, options.since);
    const pagesHold = await reportFormat(PAGE_FORMAT, options.since);
    const rulesWireHolds = await reportRulesWire(options.since);
    if (!realtimeHolds || !pagesHold || !rulesWireHolds) process.exitCode = 1;
    return;
  }

  const summary = (options.summary ?? '').trim();
  if (!summary) {
    console.error(styleText('red', '\n--summary is required when recording an engine revision.\n'));
    console.error('`boardsmith validate` shows it to a game author whose code stops compiling');
    console.error('after this change, so write it for them, naming what changed:');
    console.error(styleText('bold', '  boardsmith contract --update --summary "A pick\'s options are typed by its schema field"'));
    console.error('');
    process.exitCode = 1;
    return;
  }

  const updated = nextContract(contract, {
    summary,
    date: new Date().toISOString().slice(0, 10),
  });

  writeFileSync(CONTRACT_PATH, `${JSON.stringify(updated, null, 2)}\n`);

  console.log(styleText('green', `\n✓ Engine revision ${contract.revision} → ${updated.revision}`));
  console.log(`  Summary: ${summary}`);
  console.log(styleText('dim', '\nCommit src/contract/engine-contract.json.\n'));
}
