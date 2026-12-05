import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

import formatFixtureGolden from './format-fixture.json' with { type: 'json' };
import type { WorldHostMessage, WorldUiMessage } from '../ui/world/worldProtocol.js';
import { WORLD_ENGINE_METHODS } from '../world/contract.js';
import { WORLD_REFUSALS } from '../world/refusals.js';
import { RETIRED_OPTIONS } from '../engine/flow/retired-options.js';
import {
  INPUT_DELAY_STEPS,
  MAX_STEPS_PER_SECOND,
  parsePageMessage,
  parseRelayAddressAnswer,
  parseRelayAddressRequest,
  parseRelayMessage,
  REALTIME_BRIDGE_SOURCE,
  REALTIME_HOST_PARAM,
  REALTIME_PROTOCOL_VERSION,
  REALTIME_RELAY_PATH,
  STEPS_PER_SECOND,
  type PageMessage,
  type RelayAddressAnswer,
  type RelayAddressRequest,
  type RelayMessage,
} from '../realtime/protocol.js';
import type { InputValue } from '../realtime/game.js';
import type { WorldEngine } from '../world/contract.js';
import type {
  WorldCreatedPartition,
  WorldGenesis,
  WorldMigrated,
  WorldMigrateContext,
  WorldSerialized,
} from '../world/runner.js';
import type { WorldRunnerOptions } from '../world/definition.js';
import type { GameRunner } from '../runtime/runner.js';
import type { ActionCheckpointWindow } from '../engine/utils/snapshot.js';

const FORMAT_FIXTURE_GOLDEN = formatFixtureGolden as unknown as FormatFixture;

// true claims the fixture drives the verb and a string says why it does not; engine-contract.test.ts instruments the engine and proves both.
export const WORLD_FIXTURE_COVERAGE: Record<(typeof WORLD_ENGINE_METHODS)[number], true | string> = {
  hydrate: true,
  applyCommand: true,
  offerPartitions: true,
  offersFor: true,
  residency: true,
  viewsFor: true,
  viewPartitions: true,

  migratePartition: 'A world MOVING BETWEEN state versions (#200), which happens once, at '
    + 'startup, before any player is in it -- never on the path this fixture drives. What it '
    + 'produces is ordinary partition bytes, whose STORED FORM is `formatHash`\'s subject; what '
    + 'this verb decides is which transformation runs, and that is unfingerprinted.',

  migrateBaseline: 'What a world MOVING BETWEEN state versions says once its bytes are in the '
    + "host's hands (ShufflewickPub #407): the roots it just serialized are what storage now "
    + 'holds, so nothing is outstanding on them. It happens once, at startup, before any player '
    + 'is in the world, and it produces NOTHING -- it moves the engine\'s own baselines, which '
    + 'no payload carries.',

  surveyPartition: 'The FIRST pass of a bounded cross-root migration (ShufflewickPub #449), '
    + 'which happens once, at startup, before any player is in the world. It reads one root '
    + 'through the same read-only projection a declaration reads through and produces NO bytes '
    + 'at all -- what it accumulates is the author\'s own digest, whose shape is the bundle\'s '
    + 'and not this engine\'s. The fixture drives no migration.',

  migrateSources: 'The ORIGINAL bytes of other roots, read while one root is transformed (#275). '
    + 'It happens once, at startup, before any player is in the world, and it produces NOTHING '
    + 'AT ALL: it hydrates the originals a page declared into a second, throwaway game, hands '
    + 'them to the hooks read-only, and drops them with the call. What the hooks then write is '
    + 'ordinary partition bytes, whose STORED FORM is `formatHash`\'s subject.',

  migrateFinalize: 'The last phase of a world MOVING BETWEEN state versions (ShufflewickPub '
    + '#379), which happens once, at startup, before any player is in it. It derives one root\'s '
    + 'value from another\'s, and like `migratePartition` its ANSWER is ordinary partition bytes '
    + 'while the deriving itself is unfingerprinted.',

  migrateDerive: 'One source root SPLIT into itself plus the roots it answers (#246), which '
    + 'happens once, at startup, before any player is in the world. What it produces is an '
    + 'ordinary partition record per new root, exactly as `createMigratedPartitions` does; what '
    + 'it decides is which split runs, and that is the bundle\'s and unfingerprinted.',

  createMigratedPartitions: 'The other half of a world MOVING BETWEEN state versions (#218), '
    + 'which happens once, at startup, before any player is in it. What it produces is an '
    + 'ordinary partition record, exactly as `genesis` does.',
  createPartition: 'A root built the first time a declaration reaches for a name the store has '
    + 'never held (#218). The fixture\'s world starts with every partition it names, so nothing '
    + 'here ever misses -- and what it produces is an ordinary partition record.',

  pickPartitions: 'What re-asking ONE pick needs resident (ShufflewickPub #378). The fixture '
    + 'takes no action and walks no offer, so nothing here re-asks a pick. Its declaration is '
    + '`offerPartitions` for one selection, and that IS driven.',
  resolvePick: 'One selection, re-evaluated with the args a player has bound so far (#378). The '
    + 'fixture binds none -- it enumerates the offer and stops -- and what this produces is an '
    + 'ordinary `PickMetadata`, which the offer\'s own selections already fingerprint.',

  quotePartitions: 'What quoting a DRAFT needs resident (#248). The fixture drafts nothing -- it '
    + 'enumerates the offer and stops -- and this is the offer\'s own declaration walk run to the '
    + 'end with args bound, which `offerPartitions` already drives.',
  resolveQuote: 'What a draft would cost, according to the game (#248). The fixture drafts '
    + 'nothing, so no action is mid-answer here. What it produces is the bundle\'s own lines of '
    + 'text -- the arithmetic is the GAME\'s and not this engine\'s -- and the read-only '
    + 'facilities it runs them under are the offer\'s, which IS driven.',

  nextElementId: 'The world\'s durable id allocation stamp (ShufflewickPub #377), which a host '
    + 'reads after every write that could have minted an id. The fixture mints nothing -- it '
    + 'neither runs genesis nor creates a root -- so the number never moves here. What it '
    + 'reports is one integer, and the shape of it is covered by the surface fingerprint.',

  commandNeeds: 'The declaration walk a DISPATCH drives -- partitions, and the chairs a '
    + 'world-owned phase declares (ShufflewickPub #423) -- and the fixture drives none. '
    + "The offer's own walk, the same two-round shape, is covered; an offer belongs to a seat "
    + 'and a seated action may declare no chair at all, so there is nothing of #423 for the '
    + 'offer to carry.',
  evict: 'Residency policy is the host\'s, not the world\'s. The fixture never drops a '
    + 'partition, so what eviction leaves behind is unfingerprinted.',
  onEvent: 'The clock\'s road: scheduling, recurrence, keyed cancellation and event routing '
    + 'by scope. Nothing here schedules and nothing here is due.',
  seat: 'Seats are handed to the constructor, so nobody sits DOWN mid-fixture. Standing up is '
    + 'driven -- a departure through the world\'s `vacate` verb, see `applyCommand` -- because '
    + 'it has no constructor form: it is the one roster change a world that is already built makes.',
  serializePartitions: 'What a checkpoint WRITES. Nothing in THIS fixture writes, so a '
    + 'dirtied partition\'s stored form moves neither of the two hashes this table is about. It '
    + 'is not unfingerprinted, though: `formatHash` drives it over a committed corpus, which is '
    + 'the whole of that hash (ShufflewickPub #390).',
};

export const WORLD_VERBS_THE_FIXTURE_DRIVES: readonly (keyof WorldEngine)[] = WORLD_ENGINE_METHODS
  .filter((name) => WORLD_FIXTURE_COVERAGE[name] === true)
  .sort();

const SRC = dirname(dirname(fileURLToPath(import.meta.url)));

// What surfaceHash covers. Only what the platform loads at runtime; boardsmith/view-patch is left out because listing it would re-route live worlds by surfaceHash (#1865).
const SURFACE_ENTRYPOINTS = [
  {
    specifier: 'boardsmith',
    source: join(SRC, 'engine/index.ts'),
    module: () => import('../engine/index.js'),
  },
  {
    specifier: 'boardsmith/session',
    source: join(SRC, 'session/index.ts'),
    module: () => import('../session/index.js'),
  },
  // The games worker re-exports this entrypoint as its commit validator, so a rename here silently removes it.
  {
    specifier: 'boardsmith/persistence',
    source: join(SRC, 'persistence/index.ts'),
    module: () => import('../persistence/index.js'),
  },
  {
    specifier: 'boardsmith/world',
    source: join(SRC, 'world/index.ts'),
    module: () => import('../world/index.js'),
  },
] as const satisfies readonly SurfaceEntrypoint[];

// The platform's real-time relay and the host of a real-time page import these; they are hashed into payloadHash, since a world runner never loads them and surfaceHash routes worlds (#1914).
const PROTOCOL_ENTRYPOINTS = [
  {
    specifier: 'boardsmith/realtime/protocol',
    source: join(SRC, 'realtime/protocol.ts'),
    module: () => import('../realtime/protocol.js'),
  },
] as const satisfies readonly SurfaceEntrypoint[];

export const PLATFORM_ENTRYPOINTS = [...SURFACE_ENTRYPOINTS, ...PROTOCOL_ENTRYPOINTS] as const;

// satisfies makes a new message kind refuse to compile until it is added here; each is read back through the parser that receives it.
const REALTIME_WIRE_FIXTURE = {
  relay: [
    {
      type: 'snapshot',
      version: REALTIME_PROTOCOL_VERSION,
      match: { id: 'match-1', seed: 'seed-1', seats: 2 },
      seat: 1,
      base: { from: 'state', step: 9, checksum: 7, state: { pawns: [{ x: 1 }] } },
      steps: [{ inputs: { 1: { move: 'left' } }, reveal: 12 }],
      status: { paused: false, stepsPerSecond: STEPS_PER_SECOND },
    },
    { type: 'step', index: 10, step: { inputs: {}, reveal: 3 } },
    { type: 'capture', step: 10, base: { from: 'state', step: 9, checksum: 7, state: { pawns: [{ x: 1 }] } }, steps: [{ inputs: {}, reveal: 3 }] },
    { type: 'status', status: { paused: true, stepsPerSecond: MAX_STEPS_PER_SECOND } },
    { type: 'refused', reason: 'This match is full.' },
  ] satisfies RelayMessage<InputValue>[],
  page: [
    { type: 'hello', version: REALTIME_PROTOCOL_VERSION, match: { id: 'match-1', seed: 'seed-1', seats: 2 }, seat: 2, held: { step: 9, checksum: 7 } },
    { type: 'input', step: 12, input: { move: 'down' } },
    { type: 'checksums', snapshot: 1, from: 10, checksums: [1, 2] },
    { type: 'state', step: 10, state: { pawns: [] } },
    { type: 'control', command: 'speed', stepsPerSecond: 40 },
  ] satisfies PageMessage<InputValue>[],
  hostRequest: [
    { source: REALTIME_BRIDGE_SOURCE, type: 'relay-request', version: REALTIME_PROTOCOL_VERSION, requestId: 'relay-0' },
  ] satisfies RelayAddressRequest[],
  hostAnswer: [
    { source: REALTIME_BRIDGE_SOURCE, type: 'relay-address', requestId: 'relay-0', url: 'wss://relay.example/table-1?code=one-time' },
    { source: REALTIME_BRIDGE_SOURCE, type: 'relay-refused', requestId: 'relay-1', reason: 'You are no longer seated at this table.' },
  ] satisfies RelayAddressAnswer[],
};

// The format, its limits and what each parser reads back, so a relay and a bundle built on different revisions can tell they differ.
async function computeRealtimeProtocol(): Promise<unknown> {
  return {
    version: REALTIME_PROTOCOL_VERSION,
    limits: { stepsPerSecond: STEPS_PER_SECOND, maxStepsPerSecond: MAX_STEPS_PER_SECOND, inputDelaySteps: INPUT_DELAY_STEPS, relayPath: REALTIME_RELAY_PATH },
    bridge: { hostParam: REALTIME_HOST_PARAM, source: REALTIME_BRIDGE_SOURCE },
    relay: REALTIME_WIRE_FIXTURE.relay.map((message) => parseRelayMessage(JSON.stringify(message))),
    page: REALTIME_WIRE_FIXTURE.page.map((message) => parsePageMessage(JSON.stringify(message))),
    hostRequest: REALTIME_WIRE_FIXTURE.hostRequest.map(parseRelayAddressRequest),
    hostAnswer: REALTIME_WIRE_FIXTURE.hostAnswer.map(parseRelayAddressAnswer),
    surface: await describeSurface(PROTOCOL_ENTRYPOINTS),
  };
}

// satisfies makes a new required field refuse to compile until it is added here; an optional field must be added by hand or no hash sees it.
const WORLD_WIRE_FIXTURE = {
  world_state: {
    source: 'shufflewick-world',
    type: 'world_state',
    phase: 'watching',
    view: { player: 2, state: { id: 0, className: 'Game', children: [{ className: 'Card', placeholder: 0 }] }, phase: 'started' },
    placeholders: [-7],
    seat: 2,
    revision: 41,
    notice: 'The fire is low.',
    worldName: 'Contract Fixture World',
    presence: [2, 5],
    players: [
      { seat: 2, name: 'Ivy', color: '#3aa06a' },
      { seat: 5, name: 'Rook' },
    ],
  },
  world_offers: {
    source: 'shufflewick-world',
    type: 'world_offers',
    revision: 41,
    actions: [
      {
        name: 'move',
        prompt: 'Walk somewhere',
        disabled: 'You are carrying too much',
        selections: [
          {
            name: 'to',
            type: 'element',
            prompt: 'Which way?',
            validElements: [
              {
                id: 7,
                display: 'The cellar',
                refs: [{ ref: { id: 7 }, role: 'highlight' }],
                disabled: 'The door is barred',
              },
            ],
          },
          { name: 'paces', type: 'number', prompt: 'How far?', min: 1, max: 9, integer: true },
          { name: 'note', type: 'text', prompt: 'Say why' },
        ],
      },
    ],
  },
  world_events: {
    source: 'shufflewick-world',
    type: 'world_events',
    events: [
      {
        scope: 'room:cellar',
        payload: { said: 'the fire is low', by: 2 },
        text: 'Ivy says the fire is low.',
        type: 'speech',
      },
      { scope: 'world', payload: { dawn: true } },
    ],
  },
  world_response: {
    source: 'shufflewick-world',
    type: 'world_response',
    requestId: 'wc-1',
    ok: false,
    message: 'There is no door that way.',
  },
  world_command: {
    source: 'shufflewick-world-ui',
    type: 'world_command',
    requestId: 'wc-1',
    order: { id: 'order-1', at: 1_700_000_000_000 },
    action: 'move',
    args: { to: 7 },
  },
  world_ready: {
    source: 'shufflewick-world-ui',
    type: 'world_ready',
  },
} satisfies {
  world_state: Extract<WorldHostMessage, { type: 'world_state' }>;
  world_offers: Extract<WorldHostMessage, { type: 'world_offers' }>;
  world_events: Extract<WorldHostMessage, { type: 'world_events' }>;
  world_response: Extract<WorldHostMessage, { type: 'world_response' }>;
  world_command: Extract<WorldUiMessage, { type: 'world_command' }>;
  world_ready: Extract<WorldUiMessage, { type: 'world_ready' }>;
};

// Fixed so the ids the world fixtures mint, and so the hashes, are the same on every run (#482).
const WORLD_FIXTURE_ELEMENT_ID_KEY = '00112233445566778899aabb';

const WORLD_DURABILITY_FIXTURE = {
  wake: { elementIdKey: WORLD_FIXTURE_ELEMENT_ID_KEY, nextElementId: 1_000_011 },
  genesis: {
    partitions: {
      world: { parentId: 0, json: { id: 1_000_000, className: 'World' } },
      'room:cellar': { parentId: 1_000_000, json: { id: 1_000_001, className: 'Room' } },
    },
    nextElementId: 1_000_002,
  },
  checkpoint: {
    partitions: { 'room:cellar': '{"id":1000001,"className":"Room"}' },
    nextElementId: 1_000_009,
  },
  created: {
    partition: { parentId: 1_000_000, json: { id: 1_000_009, className: 'Room' } },
    nextElementId: 1_000_010,
  },
  migrated: {
    partitions: { 'room:cellar': '{"id":1000001,"className":"Room"}' },
    created: { 'room:attic': { parentId: 1_000_000, json: { id: 1_000_010, className: 'Room' } } },
    nextElementId: 1_000_011,
  },
  migrateWhole: { from: 1, to: 2 },
  migratePage: { from: 1, to: 2, allNames: ["room:a", "room:b"], runCreate: true },
  migrateSurveyPass: {
    from: 1,
    to: 2,
    allNames: ["room:a", "room:b"],
    pass: "survey",
    digest: '{"total":3}',
    maxDigestBytes: 65_536,
  },
  surveyed: {
    partitions: {},
    created: {},
    digest: '{"total":7}',
    nextElementId: 1_000_011,
  },
  migrateJoinPage: {
    from: 1,
    to: 2,
    allNames: ["room:a", "room:b"],
    pass: "transform",
    digest: '{"total":7}',
    maxDigestBytes: 65_536,
    sources: { "room:b": { parentId: 1_000_000, json: { id: 1_000_001, className: 'Room' } } },
  },
} satisfies {
  wake: Pick<WorldRunnerOptions, 'elementIdKey' | 'nextElementId'>;
  genesis: WorldGenesis;
  checkpoint: WorldSerialized;
  created: WorldCreatedPartition;
  migrated: WorldMigrated;
  migrateWhole: WorldMigrateContext;
  migratePage: WorldMigrateContext;
  migrateSurveyPass: WorldMigrateContext;
  surveyed: WorldMigrated;
  migrateJoinPage: WorldMigrateContext;
};

// Key order is not part of the contract; sorting keeps an innocuous reorder from moving the hash.
export function canonicalize(value: unknown): string {
  return JSON.stringify(sortDeep(value));
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Map || value instanceof Set) {
    throw new Error(
      `canonicalize was given a ${value.constructor.name}, which JSON renders as {} whatever it holds. ` +
        'Convert it to a plain object or array before fingerprinting it.',
    );
  }
  if (typeof (value as { toJSON?: unknown }).toJSON === 'function') {
    return sortDeep((value as { toJSON(): unknown }).toJSON());
  }

  const source = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(source).sort()) {
    sorted[key] = sortDeep(source[key]);
  }
  return sorted;
}

function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex').slice(0, 16);
}

interface SurfaceEntrypoint {
  readonly specifier: string;
  readonly source: string;
  readonly module: () => Promise<unknown>;
}

// Their constructors are not globals, so the global check in isBuiltin cannot see them.
const HIDDEN_BUILTINS: ReadonlySet<unknown> = new Set(
  [async function () {}, function* () {}, async function* () {}].flatMap((fn) => {
    const fnPrototype = Object.getPrototypeOf(fn) as { prototype?: unknown };
    return [fnPrototype, fnPrototype.prototype];
  }),
);

function isBuiltin(link: object, owner: unknown): boolean {
  if (link === Object.prototype || link === Function.prototype || HIDDEN_BUILTINS.has(link)) return true;
  return typeof owner === 'function' && (globalThis as Record<string, unknown>)[owner.name] === owner;
}

const WELL_KNOWN_SYMBOLS = new Map<symbol, string>(
  Object.getOwnPropertyNames(Symbol)
    .filter((name) => typeof (Symbol as unknown as Record<string, unknown>)[name] === 'symbol')
    .map((name) => [(Symbol as unknown as Record<string, symbol>)[name]!, `[Symbol.${name}]`]),
);

function keyName(key: string | symbol): string {
  if (typeof key === 'string') return key;
  const wellKnown = WELL_KNOWN_SYMBOLS.get(key);
  if (wellKnown !== undefined) return wellKnown;
  const registered = Symbol.keyFor(key);
  return registered !== undefined ? `[Symbol.for(${registered})]` : `[symbol ${key.description ?? ''}]`;
}

function memberKind(descriptor: PropertyDescriptor): string {
  if (descriptor.get && descriptor.set) return 'accessor';
  if (descriptor.get) return 'get';
  if (descriptor.set) return 'set';
  // Class methods are defined non-enumerable; fields are plain assignments.
  return typeof descriptor.value === 'function' && !descriptor.enumerable ? 'method' : 'field';
}

function chainMembers(
  start: object,
  ownerOf: (link: object) => unknown,
  skip: ReadonlySet<string>,
  into: Map<string, string>,
): void {
  for (let link: object | null = start; link !== null; link = Object.getPrototypeOf(link)) {
    if (isBuiltin(link, ownerOf(link))) return;
    ownMembers(link, skip, into);
  }
}

function ownMembers(target: object, skip: ReadonlySet<string>, into: Map<string, string>): void {
  for (const key of Reflect.ownKeys(target)) {
    const name = keyName(key);
    if (skip.has(name) || into.has(name)) continue;
    into.set(name, memberKind(Object.getOwnPropertyDescriptor(target, key)!));
  }
}

const NOTHING_SKIPPED: ReadonlySet<string> = new Set();

function isPlainObject(value: unknown): value is object {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

const FUNCTION_OWN = new Set(['length', 'name', 'prototype', 'arguments', 'caller']);

// Names and kinds only: types are erased from rules.js, and hashing them would mint a new surface, keeping an old runner alive, on every refinement.
function describeExport(name: string, value: unknown, fields: readonly string[]): string {
  if (isPlainObject(value)) {
    const keys = new Map<string, string>();
    ownMembers(value, NOTHING_SKIPPED, keys);
    const members = [...keys].map(([member, kind]) => `${kind} ${member}`).sort();
    return members.length > 0 ? `${name}{${members.join(',')}}` : name;
  }
  if (typeof value !== 'function') return name;

  const instance = new Map<string, string>();
  for (const field of fields) instance.set(field, 'field');
  if (value.prototype !== undefined) {
    chainMembers(value.prototype as object, (link) => (link as { constructor?: unknown }).constructor, new Set(['constructor']), instance);
  }
  const statics = new Map<string, string>();
  chainMembers(value, (link) => link, FUNCTION_OWN, statics);

  const members = [
    ...[...instance].map(([member, kind]) => `${kind} ${member}`),
    ...[...statics].map(([member, kind]) => `static ${kind} ${member}`),
  ].sort();
  return members.length > 0 ? `${name}{${members.join(',')}}` : name;
}

// A computed key is written as the source spells it because the compiler's own name for it carries a per-program id.
function fieldName(program: ts.Program, property: ts.Symbol): string | undefined {
  if (!(property.flags & ts.SymbolFlags.Property)) return undefined;
  const declaration = property.valueDeclaration ?? property.declarations?.[0];
  if (declaration === undefined || program.isSourceFileDefaultLibrary(declaration.getSourceFile())) return undefined;
  const declared = ts.getNameOfDeclaration(declaration);
  if (declared === undefined) return property.name;
  if (ts.isPrivateIdentifier(declared)) return undefined;
  return ts.isComputedPropertyName(declared) ? `[${declared.expression.getText()}]` : property.name;
}

function fieldsOf(entrypoints: readonly SurfaceEntrypoint[]): Map<string, Map<string, string[]>> {
  const config = ts.readConfigFile(join(dirname(SRC), 'tsconfig.json'), ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(SRC));
  // Ambient types name no class member; leaving them out keeps the hash independent of what else is installed.
  const program = ts.createProgram(
    entrypoints.map((entry) => entry.source),
    { ...options, types: [], noEmit: true },
  );
  const checker = program.getTypeChecker();

  const byEntry = new Map<string, Map<string, string[]>>();
  for (const entry of entrypoints) {
    const file = program.getSourceFile(entry.source);
    const moduleSymbol = file && checker.getSymbolAtLocation(file);
    if (moduleSymbol === undefined) {
      throw new Error(
        `The engine contract cannot read ${entry.source}, the source of '${entry.specifier}'. ` +
          'Point the entrypoint\'s `source` at the TypeScript file its `module` loads.',
      );
    }
    const exports = new Map<string, string[]>();
    for (const exported of checker.getExportsOfModule(moduleSymbol)) {
      const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
      if (!(symbol.flags & ts.SymbolFlags.Value)) continue;
      const construct = checker.getTypeOfSymbol(symbol).getConstructSignatures()[0];
      const fields = construct
        ? checker
            .getPropertiesOfType(construct.getReturnType())
            .flatMap((property) => fieldName(program, property) ?? [])
        : [];
      exports.set(exported.name, fields);
    }
    byEntry.set(entry.specifier, exports);
  }
  return byEntry;
}

export async function describeSurface(entrypoints: readonly SurfaceEntrypoint[]): Promise<string[]> {
  const fields = fieldsOf(entrypoints);
  const lines: string[] = [];
  for (const entry of entrypoints) {
    const module = (await entry.module()) as Record<string, unknown>;
    const declared = fields.get(entry.specifier)!;
    const described = Object.keys(module)
      .sort()
      .map((name) => {
        const own = declared.get(name);
        if (own === undefined) {
          throw new Error(
            `'${entry.specifier}' exports '${name}' at runtime, but ${entry.source} declares no value of that name, ` +
              'so the engine contract cannot read its instance fields. The entrypoint\'s `module` and `source` ' +
              'must be the same file.',
          );
        }
        return describeExport(name, module[name], own);
      });
    lines.push(`${entry.specifier}: ${described.join(',')}`);
  }
  return lines;
}

// Shapes only, never function bodies: those are payloadHash's job, and hashing them would move this hash on every internal edit.
export async function computeSurfaceHash(): Promise<string> {
  const lines: string[] = [];

  // Codes and owners only, never the why prose: the platform's park ladder branches on both, and prose would move the hash on every rewording.
  const refusals = Object.entries(WORLD_REFUSALS)
    .map(([code, entry]) => `${code}:${entry.owner}`)
    .sort();
  lines.push(`world-refusals: ${refusals.join(',')}`);

  // Types carry option keys, so the surface cannot see one, but a key a builder now refuses breaks rules built when it was accepted (#1843).
  const retired = Object.entries(RETIRED_OPTIONS)
    .flatMap(([builder, options]) => Object.keys(options).map((key) => `${builder}.${key}`))
    .sort();
  lines.push(`retired-options: ${retired.join(',')}`);

  lines.push(...(await describeSurface(SURFACE_ENTRYPOINTS)));

  return sha256(lines.join('\n'));
}

function assertCoversFlowLayer(views: unknown[]): void {
  const missing: string[] = [];

  if (views.length === 0) missing.push('no player views at all');

  const states = views.map(
    (view) => (view as Record<string, unknown>).flowState as Record<string, unknown> | undefined,
  );

  if (states.some((state) => state === undefined)) missing.push('flowState');

  // Both seats must come back active: a simultaneous step resolves turns from awaitingPlayers, and getting that wrong once shipped a blank action bar.
  const active = states.filter(
    (state) => state?.isMyTurn === true && (state.availableActions as string[] | undefined)?.length,
  );
  if (active.length !== views.length) {
    missing.push(
      `simultaneous-turn resolution (${active.length}/${views.length} seats got isMyTurn + availableActions)`,
    );
  }

  if (missing.length === 0) return;

  throw new Error(
    `The engine-contract fixture is no longer exercising the flow layer (missing: ${missing.join(', ')}).\n`
    + 'payloadHash would still change and still look healthy while covering board '
    + 'serialization only — silently narrowing what the contract actually verifies.\n'
    + 'Fix the fixture in src/contract/fingerprint.ts rather than removing this check.',
  );
}

function assertCoversElementBindings(position: unknown): void {
  assertPositionIsCloneable(position);
  assertPositionCarriesMarkers(position);
}

// Checked before hashing: a live element's parent back-references send sortDeep into infinite recursion with an error nobody can act on.
function assertPositionIsCloneable(position: unknown): void {
  try {
    structuredClone(position);
  } catch (cause) {
    throw new Error(
      "The engine-contract fixture's flow position is no longer structured-cloneable.\n"
      + 'A live GameElement/Player is reaching the serialized position, which in production '
      + 'throws DataCloneError out of the broadcast (BSMITH-04). `getPosition` must run BOTH '
      + '`variables` and every frame\'s `data` through `encodeFlowValue`.\n'
      + 'See src/engine/flow/engine.ts getPosition, and '
      + 'src/engine/flow/flow-state-clone.test.ts for the general test.',
      { cause },
    );
  }
}

function assertPositionCarriesMarkers(position: unknown): void {
  const { variables, frameData } = (position ?? {}) as {
    variables?: Record<string, unknown>;
    frameData?: Record<string, Record<string, unknown>>;
  };

  const missing: string[] = [];
  if (!hasElementMarker(variables)) missing.push('position.variables');
  if (!hasElementMarker(frameData)) missing.push('position.frameData');
  if (missing.length === 0) return;

  throw new Error(
    `The engine-contract fixture is no longer binding a live element into ${missing.join(' or ')}.\n`
    + 'payloadHash would still change and still look healthy while no longer covering the '
    + 'flow-state serialize path (BSMITH-04) at all.\n'
    + 'Fix the fixture in src/contract/fingerprint.ts rather than removing this check.',
  );
}

function hasElementMarker(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (typeof record.__flowElementId === 'number') return true;
  return Object.values(record).some(hasElementMarker);
}

function assertCovers(
  what: string,
  covers: readonly (readonly [string, boolean])[],
  consequence: string,
): void {
  const missing = covers.filter(([, held]) => !held).map(([label]) => label);
  if (missing.length === 0) return;

  throw new Error(
    `The engine-contract fixture is no longer exercising ${what} (missing: ${missing.join(', ')}).\n`
    + `${consequence}\n`
    + 'Fix the fixture in src/contract/fingerprint.ts rather than removing this check.',
  );
}

function assertCoversWorldView(
  view: unknown,
  facts: {
    seats: number;
    residentNames: readonly string[];
    declaredNames: readonly string[];
    state: unknown;
  },
): void {
  const projected = (view ?? {}) as {
    player?: unknown;
    phase?: unknown;
    state?: { children?: unknown[] };
  };
  const unnamedResident = facts.residentNames.filter(
    (name) => !facts.declaredNames.includes(name),
  );

  const covers: readonly (readonly [string, boolean])[] = [
    ['a world envelope carrying `phase`', 'phase' in projected],
    ['a world envelope carrying NO viewer (`player` is back)', projected.player === undefined],
    ['a projected tree (the view has no children)', (projected.state?.children ?? []).length > 0],
    [`a multi-seat world (it has ${facts.seats})`, facts.seats >= 2],
    ['a resident partition the declaration does NOT name', unnamedResident.length > 0],
    ['a player reference inside a named partition', hasPlayerReference(facts.state)],
  ];

  assertCovers(
    'a world projection',
    covers,
    'payloadHash would still change and still look healthy while covering what every seat '
    + 'in every world receives not at all.',
  );
}

function hasPlayerReference(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (typeof record.__playerRef === 'number') return true;
  return Object.values(record).some(hasPlayerReference);
}

function assertCoversWorldRedaction(bodies: readonly unknown[]): void {
  const encoded = bodies.map((body) => JSON.stringify(body));
  const covers: readonly (readonly [string, boolean])[] = [
    [
      'a reader shown the contents of a room whose visibility is DECLARED',
      encoded.some((body) => body.includes('"well"')),
    ],
    [
      'a reader shown NOTHING of that same room',
      encoded.some((body) => !body.includes('"well"')),
    ],
    [
      'a redaction that names NO seat (a grant roster is on the wire)',
      encoded.every(
        (body) => !body.includes('addPlayers') && !body.includes('exceptPlayers'),
      ),
    ],
  ];

  assertCovers(
    "a world's per-seat redaction",
    covers,
    'payloadHash would still change and still look healthy while covering the visibility '
    + 'boundary every seat in every scoped world is held behind not at all.',
  );
}

function assertCoversWorldOffer(facts: {
  selectionShapes: readonly (readonly string[])[];
  menuPlacements: readonly { group?: readonly string[]; order?: number }[];
  multilineTextIsOffered: boolean;
  prefilledLabelledNumberIsOffered: boolean;
  activityWatermarkIsRendered: boolean;
  ownLandIsBare: boolean;
  everyNeighbourIsGreyed: boolean;
  hiddenNeighbourIsOffered: boolean;
}): void {
  const shapes = facts.selectionShapes;
  const placements = facts.menuPlacements;

  const covers: readonly (readonly [string, boolean])[] = [
    ['an action with no selection at all', shapes.some((shape) => shape.length === 0)],
    ['an action whose selection is a number', shapes.some((shape) => shape.join() === 'number')],
    ['an action whose selection is an element', shapes.some((shape) => shape.join() === 'element')],
    ['an action whose selection is multiline text', facts.multilineTextIsOffered],
    [
      'an action whose number selection opens pre-filled and labelled',
      facts.prefilledLabelledNumberIsOffered,
    ],
    ["a prompt that renders the watching seat's activity watermark", facts.activityWatermarkIsRendered],
    [
      'an action placed in a nested menu group',
      placements.some((placement) => (placement.group?.length ?? 0) > 1),
    ],
    [
      'an action ordered but not grouped',
      placements.some((placement) => placement.order !== undefined && placement.group === undefined),
    ],
    [
      'an action with no menu placement at all',
      placements.some((placement) => placement.group === undefined && placement.order === undefined),
    ],
    ["the looker's own land bare, so the disabled reason is live", facts.ownLandIsBare],
    ['every neighbour at full growth, so every candidate is greyed', facts.everyNeighbourIsGreyed],
    ['a neighbour the looker cannot see, so its candidate is labelled by the engine', facts.hiddenNeighbourIsOffered],
  ];

  assertCovers(
    'a world offer',
    covers,
    'payloadHash would still change and still look healthy while covering which verbs every '
    + 'seat in every world is offered not at all -- which is how BoardSmith #187 shipped with '
    + 'the contract still reading revision 41.',
  );
}

async function computeWorldDeclaration(): Promise<unknown> {
  const engine = await import('../engine/index.js');
  const { createWorld, readWorldDefinition, worldAction, worldClockAction } =
    await import('../world/index.js');
  const { Game, Space } = engine as any;

  class DeclarationHolding extends Space<any> {}
  class DeclarationWorld extends Game<any, any> {
    constructor(options: any) {
      super(options);
      this.registerElements([DeclarationHolding]);
    }
  }

  const abandon = worldAction<any>('abandon')
    .needs(() => [])
    .execute(() => {});

  const settle = worldClockAction<any>('settle')
    .needs(() => [])
    .execute(() => {});

  const world = {
    maxPlayers: 3,
    actions: [abandon, settle],
    view: (seat: number) => [`holding:${seat}`],
    vacate: 'abandon',
    referral: { founding: 'abandon', onGrant: 'settle', onJoin: 'settle' },
  };

  const built = createWorld({
    definition: {
      gameClass: DeclarationWorld as any,
      world,
    },
    seed: 'engine-contract-declaration',
    elementIdKey: WORLD_FIXTURE_ELEMENT_ID_KEY,
    seats: new Map([['stays', 1], ['leaves', 2]]),
  });

  const departed = await built.runner.apply({
    player: 'leaves',
    command: { name: 'abandon', args: {} },
    timing: null,
    arrivedAt: 0,
    allowance: { unkeyed: 0, keys: [], worldPending: 0 },
    presence: [],
    activity: { seat: 2, at: null, since: 0 },
    declaredActivity: [],
    declaredNotices: [],
  });
  const seatedAfterDeparture = {
    vacated: departed.vacated,
    stays: await declarationRefusal(built, 'stays'),
    leaves: await declarationRefusal(built, 'leaves'),
  };

  return {
    seatCount: built.seatCount,
    vacate: built.vacate,
    referral: readWorldDefinition({ world: world as any }).referral,
    seatedAfterDeparture,
  };
}

// The code is hashed rather than the message, so a wording change does not move the hash.
async function declarationRefusal(built: any, player: string): Promise<string> {
  try {
    built.runner.commandNeeds(player, { name: "abandon", args: {} }, 0, []);
    return "declared";
  } catch (error: any) {
    return typeof error?.code === "string" ? error.code : "threw without a code";
  }
}

async function computeWorldFixture(): Promise<{
  view: unknown;
  audience: unknown;
  rounds: (readonly string[])[];
  offer: unknown;
}> {
  const engine = await import('../engine/index.js');
  const { BoardSmithWorldEngine, seatView, worldAction } = await import('../world/index.js');
  const { Game, Player, Space } = engine as any;

  const SEATS = 5;
  const COMMONS = 'commons';
  const LOOKER = 'p1';
  const LOOKER_SEAT = 1;
  const holdingPartition = (seat: number): string => `holding:${seat}`;

  const neighboursOf = (seat: number): number[] => [
    seat === 1 ? SEATS : seat - 1,
    seat === SEATS ? 1 : seat + 1,
  ];

  const GROWTH_CAP = 2;
  const isBare = (holding: any): boolean => holding.standing < GROWTH_CAP;
  const isAtFullGrowth = (holding: any): boolean => holding.standing >= GROWTH_CAP;

  class WorldFixtureHolding extends Space<any> {
    seat = 0;
    standing = 0;
  }
  class WorldFixtureCommons extends Space<any> {
    embers = 0;
  }
  class WorldFixtureWorld extends Game<any, any> {
    constructor(options: any) {
      super(options);
      // Registered in the class constructor: world mode has no handler re-bind on adoption, so a grafted element's needs must come from its own class.
      this.registerElements([WorldFixtureHolding, WorldFixtureCommons]);
    }
  }

  const holdingOf = (game: any, seat: number): any => {
    const found = game.first(WorldFixtureHolding, `holding-${seat}`);
    if (!found) throw new Error(`the world fixture has no holding for seat ${seat}`);
    return found;
  };

  const look = worldAction<any>('look')
    .prompt('Look about you')
    .needs(({ player }: any) => [holdingPartition(player.seat)])
    .needs(({ world, player }: any) =>
      isBare(world.partition(holdingPartition(player.seat))) ? [COMMONS] : [],
    )
    .execute((_args: unknown, ctx: any) => {
      ctx.world.emit(holdingPartition(ctx.player.seat), { looked: true });
    });

  const kindle = worldAction<any>('kindle')
    .prompt('Put logs on the common fire')
    .order(10)
    .needs(() => [COMMONS])
    .enterNumber('logs', {
      prompt: 'How many?',
      min: 1,
      max: 9,
      integer: true,
      initial: 3,
      display: (logs: number) => (logs < 4 ? 'a gentle fire' : logs < 7 ? 'a good blaze' : 'a bonfire'),
    })
    .execute((args: any, ctx: any) => {
      (ctx.world.partition(COMMONS) as any).embers += args.logs;
    });

  const post = worldAction<any>('post')
    .prompt('Leave word on the common notice board')
    .needs(() => [COMMONS])
    .enterText('notice', {
      prompt: 'What to post',
      minLength: 2,
      maxLength: 240,
      maxBytes: 480,
      pattern: { regex: /\S/, message: 'Write something to post.' },
      multiline: true,
    })
    .execute((args: any, ctx: any) => {
      (ctx.world.partition(COMMONS) as any).notice = args.notice;
    });

  const neighbourPick = {
    prompt: ({ world }: any) =>
      world.activity === null
        ? "Whose land?"
        : `Whose land? (away ${world.now - world.activity.inactiveSince}ms)`,
    needs: ({ player }: any) => neighboursOf(player.seat).map(holdingPartition),
    elements: ({ game, player }: any) =>
      neighboursOf(player.seat).map((seat: number) => holdingOf(game, seat)),
    prepare: ({ game, player }: any) => holdingOf(game, player.seat).standing,
    disabled: (holding: any, _ctx: any, ownStanding: number) =>
      isAtFullGrowth(holding) ? `Already at full growth, and yours stands at ${ownStanding}` : false,
  };

  const tend = worldAction<any>('tend')
    .prompt("Put timber back on a neighbour's land")
    .group('Land', 'Clearing')
    .order(30)
    .needs(({ player }: any) => [holdingPartition(player.seat)])
    .disabled(({ game, player }: any) =>
      isBare(holdingOf(game, player.seat)) ? 'Your own land is bare' : false,
    )
    .chooseElement('neighbour', neighbourPick)
    .execute((args: any) => {
      args.neighbour.standing += 1;
    });

  const raze = worldAction<any>('raze')
    .prompt("Clear a neighbour's land")
    .needs(({ player }: any) => [holdingPartition(player.seat)])
    .chooseElement('neighbour', neighbourPick)
    .execute((args: any) => {
      args.neighbour.standing = 0;
    });

  const newWorld = (): any =>
    new WorldFixtureWorld({
      playerCount: SEATS,
      seed: 'engine-contract-world-fixture',
      worldMode: true,
      elementIdKey: WORLD_FIXTURE_ELEMENT_ID_KEY,
    });

  const born = newWorld();
  const stored = new Map<string, { parentId: number; json: unknown }>();
  const commons = born.create(WorldFixtureCommons, 'commons', { embers: 3 });

  // A granted, an ungranted and a denied reader in one fan-out, so a redaction change moves payloadHash (ShufflewickPub #414).
  const wellhouse = commons.create(WorldFixtureCommons, 'wellhouse', { embers: 1 });
  wellhouse.create(WorldFixtureHolding, 'well', { seat: 0, standing: 1 });
  wellhouse.contentsHidden();
  wellhouse.addZoneVisibleTo(LOOKER_SEAT);
  const noticeboard = commons.create(WorldFixtureCommons, 'noticeboard', { embers: 0 });
  noticeboard.create(WorldFixtureHolding, 'notice', { seat: 0, standing: 1 });
  noticeboard.hideContentsFrom(2);

  stored.set(COMMONS, { parentId: born.id, json: throughStorage(commons.toJSON()) });
  for (let seat = 1; seat <= SEATS; seat += 1) {
    const holding = born.create(WorldFixtureHolding, `holding-${seat}`, { seat, standing: seat });
    holding.player = born.players[seat - 1];
    if (seat === neighboursOf(LOOKER_SEAT)[1]) holding.hideFrom(LOOKER_SEAT);
    stored.set(holdingPartition(seat), {
      parentId: born.id,
      json: throughStorage(holding.toJSON()),
    });
  }

  const seats = new Map<string, number>();
  for (let seat = 1; seat <= SEATS; seat += 1) seats.set(`p${seat}`, seat);

  const live = newWorld();
  const world = new BoardSmithWorldEngine({
    game: live,
    seats,
    store: {
      async read(name: string) {
        return stored.get(name);
      },
      forget() {},
    },
    actions: [look, kindle, tend, raze, post],
    view: (seat: number) => [COMMONS, holdingPartition(seat)],
  });

  await world.hydrate([holdingPartition(4)]);

  const looked = await world.viewsFor([LOOKER]);
  const lookerSeat = looked.seats[0]!;
  if (lookerSeat.refused) throw lookerSeat.failure;
  const view = seatView(looked.bodies[lookerSeat.at], lookerSeat.placeholders) as { state?: unknown };
  assertCoversWorldView(view, {
    seats: live.players.length,
    residentNames: world.residency().map((partition: { name: string }) => partition.name),
    declaredNames: world.viewPartitions(LOOKER),
    state: view.state,
  });

  const told = await world.viewsFor([LOOKER, 'p2', 'nobody']);
  assertCoversWorldRedaction(told.bodies);
  const audience = {
    bodies: told.bodies,
    seats: told.seats.map((seat) =>
      seat.refused
        ? {
            player: seat.player,
            refused: true,
            message: seat.failure instanceof Error ? seat.failure.message : String(seat.failure),
          }
        : { player: seat.player, refused: false, at: seat.at, placeholders: seat.placeholders },
    ),
  };

  const rounds: (readonly string[])[] = [];
  for (;;) {
    // Stamped with the offer's own instant so the walk and offersFor agree about what time it is (#375).
    const needs = world.offerPartitions(LOOKER, OFFER_STAMP.now);
    rounds.push(needs);
    if (needs.length === 0) break;
    await world.hydrate(needs);
  }
  const offer = await world.offersFor(LOOKER, OFFER_STAMP);

  await world.hydrate(neighboursOf(LOOKER_SEAT).map(holdingPartition));

  assertCoversWorldOffer({
    selectionShapes: [look, kindle, tend, raze, post].map((definition) =>
      definition.selections.map((selection) => selection.type),
    ),
    multilineTextIsOffered: offer.some((verb: { selections?: readonly unknown[] }) =>
      (verb.selections ?? []).some(
        (pick) => (pick as { type?: string; multiline?: boolean }).multiline === true,
      ),
    ),
    prefilledLabelledNumberIsOffered: offer.some((verb: { selections?: readonly unknown[] }) =>
      (verb.selections ?? []).some((pick) => {
        const number = pick as {
          type?: string;
          initial?: number;
          valueLabels?: Record<string, string>;
        };
        return (
          number.type === 'number' &&
          number.initial !== undefined &&
          number.valueLabels !== undefined
        );
      }),
    ),
    activityWatermarkIsRendered: offer.some(
      (verb: { prompt?: unknown; selections?: readonly { prompt?: unknown }[] }) =>
        [verb.prompt, ...(verb.selections ?? []).map((pick) => pick.prompt)].some(
          (text) =>
            typeof text === 'string' &&
            text.includes(`away ${OFFER_STAMP.now - OFFER_STAMP.activity.at}ms`),
        ),
    ),
    menuPlacements: offer.map((verb: { group?: readonly string[]; order?: number }) => ({
      group: verb.group,
      order: verb.order,
    })),
    ownLandIsBare: isBare(holdingOf(live, LOOKER_SEAT)),
    everyNeighbourIsGreyed: neighboursOf(LOOKER_SEAT).every((seat) =>
      isAtFullGrowth(holdingOf(live, seat)),
    ),
    hiddenNeighbourIsOffered: neighboursOf(LOOKER_SEAT).some((seat) =>
      !holdingOf(live, seat).isVisibleTo(LOOKER_SEAT),
    ),
  });

  return { view, audience, rounds, offer };
}

// Fixed like the seed: a fingerprint that read a clock would drift on its own.
const OFFER_STAMP = {
  now: 1_700_000_000_000,
  presence: [1] as readonly number[],
  activity: { seat: 1, at: 1_699_000_000_000, since: 1_600_000_000_000 },
};

function throughStorage(json: unknown): unknown {
  return JSON.parse(JSON.stringify(json));
}

export async function computePayloadHash(): Promise<string> {
  const engine = await import('../engine/index.js');
  const { GameRunner } = await import('../runtime/index.js');
  const { buildSpectatorView } = await import('../session/utils.js');
  const { buildViews } = await import('../session/stateless-ops.js');
  const { PickHandler } = await import('../session/pick-handler.js');
  const {
    Game, Space, Piece, Player, Deck, Hand, Action,
    actionStep, simultaneousActionStep, sequence, eachPlayer, setVar,
  } = engine;

  class FixturePlayer extends Player<any, any> {
    static visibleAttributes = ['hasBid'];
    hasBid = false;
    secretPlan = 'hold';
  }

  class FixtureCard extends Piece<any> {
    suit!: string;
    rank!: string;
  }

  class FixtureGame extends Game<any, any> {
    static PlayerClass = FixturePlayer;

    constructor(options: any) {
      super(options);

      this.registerAction(
        Action.create('bid').execute((_args: unknown, ctx: any) => {
          ctx.player.hasBid = true;
          return { success: true };
        }),
      );
      this.registerAction(
        Action.create('draw').execute(() => ({ success: true })),
      );
      this.registerAction(
        Action.create('discard')
          .chooseFrom('cards', {
            choices: (ctx: any) => ctx.game.first(Hand, `hand-${ctx.player.seat}`).all(FixtureCard),
            multiSelect: { min: 2, max: 2, confirm: true },
          })
          .execute(() => ({ success: true })),
      );
      this.registerAction(
        Action.create('pass')
          .chooseFrom('gift', { choices: (ctx: any) => ctx.game.all(FixtureCard).map((card: any) => ({ card })) })
          .execute(() => ({ success: true })),
      );

      this.setFlow({
        root: sequence(
          simultaneousActionStep({
            actions: ['bid'],
            playerDone: (_ctx: unknown, p: any) => p.hasBid,
          }),
          setVar('dealer', (ctx: any) => ctx.game.getPlayer(1)),
          eachPlayer({
            do: actionStep({
              actions: ['draw', 'discard', 'pass'],
              player: (ctx: any) => ctx.game.getPlayer(2),
              timed: { watchSeconds: () => 123 },
            }),
          }),
        ),
      });
    }
  }

  const runner = new GameRunner({
    GameClass: FixtureGame,
    gameType: 'engine-contract-fixture',
    gameOptions: {
      playerCount: 2,
      playerNames: ['Alice', 'Bob'],
      seed: 'engine-contract-fixture',
      // Element ids are keyed by a per-game secret (#447); a fixed key keeps the hashed views identical from run to run.
      elementIdKey: '0123456789abcdef',
    },
    // Every checkpoint kept, so the stored window below holds older checkpoints as well as the newest.
    checkpoints: { history: 'full' },
  }) as any;

  const game = runner.game as any;

  const drawPile = game.create(Deck, 'draw-pile');
  for (let i = 0; i < 8; i += 1) {
    drawPile.create(FixtureCard, `draw-${i}`, { suit: 'H', rank: String(i + 1) });
  }

  const discard = game.create(Space, 'discard');
  discard.contentsCountOnly();
  discard.create(FixtureCard, 'discard-0', { suit: 'S', rank: 'K' });

  const secretPile = game.create(Space, 'secret-pile');
  secretPile.contentsHidden();
  secretPile.create(FixtureCard, 'secret-0', { suit: 'D', rank: 'A' });
  secretPile.create(FixtureCard, 'secret-1', { suit: 'D', rank: '2' }).addVisibleTo(1);
  const secretBox = secretPile.create(Space, 'secret-box');
  secretBox.create(FixtureCard, 'secret-2', { suit: 'D', rank: '3' }).addVisibleTo(1);

  for (const player of game.all(Player)) {
    const hand = game.create(Hand, `hand-${player.seat}`);
    hand.player = player;
    hand.contentsVisibleToOwner();
    for (let i = 0; i < 3; i += 1) {
      hand.create(FixtureCard, `hand-${player.seat}-${i}`, { suit: 'C', rank: String(i + 1) });
    }
  }

  game.persist = { entries: [{ key: 'hall-of-fame', value: 'Alice' }] };
  game.persistPrivate = { entries: [{ key: 'player:alice/sheet', value: { hp: 3 } }] };

  engine.actionTempState(game, game.getPlayer(1), 'peek').set('cardId', 'hand-2-0');

  const cut = game.create(FixtureCard, 'cut-0', { suit: 'S', rank: 'Q' });
  cut.remove();
  game.lastCut = cut;

  game.animate('drew', { card: game.first(FixtureCard, 'hand-1-0') });

  runner.start();

  const views = runner.getAllPlayerViews();
  assertCoversFlowLayer(views);

  const openingFlowState = runner.getFlowState();

  const seatCount = game.players.length;
  const published = (): { flowState: unknown; state: Record<string, unknown> }[] =>
    [buildSpectatorView(runner), ...buildViews(runner, seatCount)] as { flowState: unknown; state: Record<string, unknown> }[];
  const seatViews = (): unknown[] =>
    published().map(({ flowState, state }) => {
      const { gameInstanceId, ...rest } = state;
      if (JSON.stringify({ flowState, rest }).includes(String(gameInstanceId))) {
        throw new Error(
          'The engine-contract fixture found the random game instance id inside a published view '
          + 'other than as its own field, so payloadHash would change on every run. Keep it to '
          + 'PlayerGameState.gameInstanceId.',
        );
      }
      return { flowState, state: rest };
    });
  const openingSeatViews = seatViews();

  const publishedStateFields = Object.keys(published()[1]!.state).sort();

  // Views are captured before advancing, at the simultaneous step assertCoversFlowLayer pins; the position needs the next step's element bindings.
  for (const player of game.all(Player)) {
    const bid = runner.performAction('bid', player.seat, {});
    if (!bid.success) {
      throw new Error(
        `The engine-contract fixture could not advance past its simultaneous step `
        + `(seat ${player.seat}: ${bid.error ?? 'unknown error'}). The flow position below `
        + 'would then be fingerprinted at the wrong place. Fix the fixture.',
      );
    }
  }

  const flowPosition = game.getFlowState()?.position;
  assertCoversElementBindings(flowPosition);

  const sequentialViews = runner.getAllPlayerViews();
  assertSeatThatCannotAct(sequentialViews);
  const sequentialSeatViews = seatViews();

  const pickChoices = new PickHandler(runner).getPickChoices('discard', 'cards', 2);
  const heldPickChoices = new PickHandler(runner).getPickChoices('pass', 'gift', 2);

  const storedWinners = runner.getSnapshot().winners;
  if (!Array.isArray(storedWinners)) {
    throw new Error(
      'The engine-contract fixture\'s snapshot carries no winners array. A host reads the outcome '
      + 'from it (#536); fix createSnapshot before recording the contract.',
    );
  }

  const storedCheckpoints = storedCheckpointsOf(runner);

  // A generator that drew differently from the same stored randomState would deal a restored game different cards, so state and next draws are hashed (#483).
  const storedRandomState = runner.getSnapshot().randomState;
  const nextDraws = [game.random(), game.random(), game.random(), game.random()];

  const worldDeclaration = await computeWorldDeclaration();
  const {
    view: worldView,
    audience: worldAudience,
    rounds: worldRounds,
    offer: worldOffer,
  } = await computeWorldFixture();
  return sha256(
    canonicalize({
      views,
      openingFlowState,
      openingSeatViews,
      sequentialSeatViews,
      pickChoices,
      heldPickChoices,
      publishedStateFields,
      flowPosition,
      sequentialViews,
      storedWinners,
      storedCheckpoints,
      storedRandomState,
      nextDraws,
      worldWire: WORLD_WIRE_FIXTURE,
      worldDurability: WORLD_DURABILITY_FIXTURE,
      worldView,
      worldAudience,
      worldRounds,
      worldOffer,
      worldDeclaration,
      realtimeProtocol: await computeRealtimeProtocol(),
    }),
  );
}

// A host reads the stored checkpoint window (its size check walks it), so a change to how checkpoints are stored moves payloadHash (#1939).
function storedCheckpointsOf(runner: GameRunner): ActionCheckpointWindow {
  const window = runner.getSnapshot().actionCheckpoints;
  if (!window?.older.length) {
    throw new Error(
      'The engine-contract fixture\'s snapshot keeps no checkpoint older than the newest, so how older checkpoints '
      + 'are stored would go unfingerprinted. Fix the fixture.',
    );
  }
  return window;
}

function assertSeatThatCannotAct(views: unknown[]): void {
  const idle = views.filter((view) => {
    const flow = (view as { flowState?: { isMyTurn?: boolean; availableActions?: unknown } }).flowState;
    return flow?.isMyTurn === false && Array.isArray(flow.availableActions) && flow.availableActions.length === 0;
  });
  if (idle.length === 0) {
    throw new Error(
      'The engine-contract fixture has no seat that cannot act with availableActions: [] at its '
      + 'sequential step, so the hash would not see how such a seat is reported (#498). Fix the fixture.',
    );
  }
}

// A round trip over committed bytes, not a hash of output: a writer-only hash missed r46 refusing bytes r44 wrote. Checkpoint shape stays in payloadHash.

interface FormatFixturePartition {
  readonly parentId: number;
  readonly json: unknown;
}

// Regenerate only for a deliberate format break: it makes every world holding the old bytes unreadable.
interface FormatFixture {
  // Recorded with the corpus because the bytes are readable only with the key that wrote them.
  readonly elementIdKey: string;
  readonly nextElementId: number;
  readonly partitions: Readonly<Record<string, FormatFixturePartition>>;
}

const FORMAT_FIXTURE_SEATS = 3;
// Fixed so a regeneration that changed nothing else writes the same bytes.
const FORMAT_FIXTURE_ELEMENT_ID_KEY = '0f0e0d0c0b0a090807060504';
const FORMAT_FIXTURE_LEDGER = 'ledger';
const FORMAT_FIXTURE_VAULT = 'vault';

// Vault first: the ledger holds a reference into it, so it has to exist.
const FORMAT_FIXTURE_ORDER: readonly string[] = [FORMAT_FIXTURE_VAULT, FORMAT_FIXTURE_LEDGER];

async function formatFixtureWorld(options: {
  elementIdKey: string;
  nextElementId: number;
  store: { read(name: string): Promise<FormatFixturePartition | undefined>; forget(): void };
}): Promise<any> {
  const engineModule = await import('../engine/index.js');
  const { BoardSmithWorldEngine } = await import('../world/index.js');
  const { Game, Player, Space, Piece } = engineModule;

  class FormatFixturePlayer extends Player<any, any> {}

  class FormatFixtureCoin extends Piece<any> {
    denomination = 0;
  }

  class FormatFixtureChest extends Space<any> {
    sealed = false;
  }

  class FormatFixtureVault extends Space<any> {
    depth = 0;
  }

  class FormatFixtureLedger extends Space<any> {
    owner: any = undefined;
    reserve: any = undefined;
    tallies: Map<string, number> = new Map();
    marks: Set<string> = new Set();
    terrain: Uint8Array = new Uint8Array();
    audit: unknown[] = [];
    header: Record<string, unknown> = {};
  }

  class FormatFixtureWorld extends Game<any, any> {
    static PlayerClass = FormatFixturePlayer;

    constructor(gameOptions: any) {
      super(gameOptions);
      // Registered in the class constructor: world mode has no handler re-bind on adoption, so a grafted element's needs must come from its own class.
      this.registerElements([
        FormatFixtureCoin,
        FormatFixtureChest,
        FormatFixtureVault,
        FormatFixtureLedger,
      ]);
    }
  }

  const game = new FormatFixtureWorld({
    playerCount: FORMAT_FIXTURE_SEATS,
    seed: 'engine-contract-format-fixture',
    worldMode: true,
    elementIdKey: options.elementIdKey,
  });

  const build = (built: any, name: string): any => {
    if (name === FORMAT_FIXTURE_VAULT) {
      const vault = built.create(FormatFixtureVault, 'vault', { depth: 2 });
      const strongbox = vault.create(FormatFixtureChest, 'strongbox', { sealed: true });
      strongbox.contentsHidden();
      const ingot = strongbox.create(FormatFixtureCoin, 'ingot', { denomination: 50 });
      ingot.showOnlyTo(1);
      const purse = vault.create(FormatFixtureChest, 'purse', { sealed: false });
      purse.contentsCountOnly();
      for (const denomination of [5, 10]) purse.create(FormatFixtureCoin, `coin-${denomination}`, { denomination });
      purse.shuffle();
      return vault;
    }
    if (name === FORMAT_FIXTURE_LEDGER) {
      const ledger = built.create(FormatFixtureLedger, 'ledger');
      ledger.owner = built.players[0];
      ledger.reserve = built.first(FormatFixtureCoin, 'ingot');
      ledger.tallies = new Map([
        ['grain', 12],
        ['timber', 7],
      ]);
      ledger.marks = new Set(['sealed', 'audited']);
      ledger.terrain = new Uint8Array([0, 1, 2, 253, 254, 255]);
      ledger.audit = [1, 'two', null, true, [3, 4], { note: 'nested' }];
      ledger.header = { season: 3, deep: { deeper: [5, { deepest: true }] } };
      const page = ledger.create(FormatFixtureChest, 'page-1', { sealed: false });
      page.create(FormatFixtureCoin, 'penny', { denomination: 1 });
      return ledger;
    }
    return undefined;
  };

  return new BoardSmithWorldEngine({
    game,
    seats: new Map<string, number>(
      Array.from({ length: FORMAT_FIXTURE_SEATS }, (_unused, index) => [
        `p${index + 1}`,
        index + 1,
      ]),
    ),
    store: options.store,
    actions: [],
    view: () => FORMAT_FIXTURE_ORDER,
    createPartition: build,
    nextElementId: options.nextElementId,
  });
}

const EMPTY_FORMAT_STORE = {
  async read(): Promise<FormatFixturePartition | undefined> {
    return undefined;
  },
  forget(): void {},
};

// Ids start at WORLD_PARTITION_ID_FLOOR so the corpus does not depend on how many seats the fixture's construction spent.
export async function buildFormatFixture(): Promise<FormatFixture> {
  const { WORLD_PARTITION_ID_FLOOR } = (await import('../engine/index.js')) as any;
  const engine = await formatFixtureWorld({
    elementIdKey: FORMAT_FIXTURE_ELEMENT_ID_KEY,
    nextElementId: WORLD_PARTITION_ID_FLOOR,
    store: EMPTY_FORMAT_STORE,
  });

  const partitions: Record<string, FormatFixturePartition> = {};
  for (const name of FORMAT_FIXTURE_ORDER) {
    const created = engine.createPartition(name) as FormatFixturePartition | undefined;
    if (created === undefined) {
      throw new Error(
        `The format fixture's builder answered nothing for partition "${name}". Every name in `
        + 'FORMAT_FIXTURE_ORDER must be built by the hook in formatFixtureWorld.',
      );
    }
    partitions[name] = { parentId: created.parentId, json: throughStorage(created.json) };
  }

  return { elementIdKey: FORMAT_FIXTURE_ELEMENT_ID_KEY, nextElementId: engine.nextElementId(), partitions };
}

async function reserializeFormatFixture(
  golden: FormatFixture,
  names: readonly string[],
): Promise<{ nextElementId: number; partitions: Record<string, unknown> }> {
  const engine = await formatFixtureWorld({
    elementIdKey: golden.elementIdKey,
    nextElementId: golden.nextElementId,
    store: {
      async read(name: string) {
        return golden.partitions[name];
      },
      forget(): void {},
    },
  });

  await engine.hydrate(names);
  const written = (await engine.serializePartitions(names)) as Record<string, string>;
  const partitions: Record<string, unknown> = {};
  for (const name of names) partitions[name] = JSON.parse(written[name] as string);
  return { nextElementId: engine.nextElementId(), partitions };
}

function assertCoversFormat(what: string, bytes: unknown): void {
  const text = JSON.stringify(bytes) ?? '';
  assertCovers(
    `${what} of a world's stored bytes`,
    [
      ['a player reference (__playerRef)', text.includes('"__playerRef"')],
      ['a cross-partition element reference (__elementId)', text.includes('"__elementId"')],
      ['a Map (__map)', text.includes('"__map"')],
      ['a Set (__set)', text.includes('"__set"')],
      ['a typed array (__typedArray)', text.includes('"__typedArray"')],
      ['explicit element visibility', text.includes('"visibility"')],
      ['explicit zone visibility', text.includes('"zoneVisibility"')],
      ['a named element', text.includes('"name"')],
      ['nested children', text.includes('"children"')],
      [
        "ids above the world's construction floor",
        /"id":\s*1\d{6}/.test(text),
      ],
    ],
    'formatHash would go on moving for other reasons while saying nothing about the encoding '
    + 'that fell out -- and two revisions that disagree about it would then be declared the same '
    + "format, which is a licence to swap the engine under a live world's bytes.",
  );
}

export async function computeFormatHash(): Promise<string> {
  const golden = FORMAT_FIXTURE_GOLDEN;
  assertCoversFormat('the committed corpus', golden);

  const fresh = await buildFormatFixture();
  assertCoversFormat('what the engine writes today', fresh);
  // Not in the committed corpus, which predates it: an older reader drops it, so it must move this hash (#715).
  assertCovers(
    "what the engine writes today of a world's stored bytes",
    [['a placeholder token (placeholderToken)', JSON.stringify(fresh).includes('"placeholderToken"')]],
    'formatHash would not tell a runner that drops placeholder tokens from one that keeps them.',
  );

  const read = async (names: readonly string[]): Promise<unknown> => {
    try {
      return await reserializeFormatFixture(golden, names);
    } catch (error) {
      throw new Error(
        'THIS ENGINE CAN NO LONGER READ THE COMMITTED WORLD FORMAT FIXTURE '
        + `(${names.join(', ')}): ${error instanceof Error ? error.message : String(error)}\n\n`
        + 'src/contract/format-fixture.json holds partition bytes this engine once wrote, and a '
        + 'reader that refuses them refuses every live world written under them. On '
        + 'ShufflewickPub that means those worlds end -- they cannot be migrated, because nothing '
        + 'can read them.\n\n'
        + 'If the break is deliberate and that cost is accepted:\n'
        + '  boardsmith contract --regenerate-format\n'
        + '  boardsmith contract --update --summary "<what stored bytes now look like>"\n\n'
        + 'If it is not, the reader change is a bug: fix it rather than the corpus.',
      );
    }
  };

  // The ledger alone leaves its vault reference unresolved, then both resolve it; a reader that changed its mind about either moves this hash.
  const alone = await read([FORMAT_FIXTURE_LEDGER]);
  const both = await read(FORMAT_FIXTURE_ORDER);

  return sha256(canonicalize({ golden, fresh, alone, both }));
}

interface ComputedFingerprints {
  surfaceHash: string;
  payloadHash: string;
  formatHash: string;
}

export async function computeFingerprints(): Promise<ComputedFingerprints> {
  return {
    surfaceHash: await computeSurfaceHash(),
    payloadHash: await computePayloadHash(),
    formatHash: await computeFormatHash(),
  };
}
