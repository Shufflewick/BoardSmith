/**
 * Engine-contract fingerprinting.
 *
 * The platform (ShufflewickPub) does not bundle BoardSmith with each game.
 * A published `rules.js` externalizes `boardsmith`, and the executor supplies
 * the engine at runtime from its own vendored copy. So a game's behaviour is
 * decided by the ENGINE THE PLATFORM VENDORED, not the one the game was built
 * against. That makes "has the engine changed in a way the platform must care
 * about?" a question someone has to answer on every BoardSmith change — and
 * answering it from memory is exactly how the `Deck` visibility default
 * silently stopped reporting draw-pile counts for months.
 *
 * This module answers it mechanically instead, with two fingerprints:
 *
 * - `surfaceHash` — the runtime export names of every entrypoint the platform
 *   can reach and, with their kinds, the members of each exported class or
 *   function (prototype members, statics, instance fields) and the own keys of
 *   each exported plain object or enum (#575). Catches added, removed, or
 *   renamed API.
 * - `payloadHash` — a canonical per-player view rendered from a fixed fixture
 *   game. Catches SEMANTIC changes that leave the API identical but alter what
 *   the platform ships to clients (the `Deck` case: same exports, different
 *   payload).
 * - `formatHash` — a round trip over a COMMITTED CORPUS of world partition
 *   bytes. Catches changes to the stored form of a world, in either direction:
 *   what this engine writes, and what it can still read. It is the one
 *   fingerprint a LIVE WORLD's durability turns on, and the reason
 *   ShufflewickPub can move a world onto a newer runner at all
 *   (ShufflewickPub #390).
 *
 * Neither is a guess about intent, and neither can be forgotten:
 * `engine-contract.test.ts` recomputes both on every test run and fails when
 * they drift from the committed contract.
 *
 * KNOWN LIMITS, stated so nobody over-trusts this:
 *
 * - `surfaceHash` sees member NAMES and KINDS only. Exported types, member
 *   types and signatures are deliberately left out: they are erased from
 *   `rules.js`, so a change to one (a new optional field on `PlayerStateView`,
 *   a parameter added to a method) moves neither hash unless it also changes a
 *   real payload. INPUT shapes carried only by types are the sharp end of
 *   this: a renamed option key in `actionStep({ actions })` or in
 *   `eachPlayer({ filter })` changes what a game must pass and moves neither hash.
 *   Such a change is a judgement call. See `describeExport` for why. A key a
 *   builder now REFUSES is not: it goes in `RETIRED_OPTIONS`, which the surface
 *   names (#1843).
 * - `surfaceHash` opens classes, functions, plain objects and enums one level
 *   deep. Any other exported value (an array, a class instance, a `Map`) is
 *   its name only, a plain object's nested keys are not described, and
 *   `#private` members, unreachable from outside the class, are left out.
 * - The package `exports` map is not covered. Remapping `./session` in
 *   package.json is platform-visible and moves neither hash, because this
 *   module imports the entrypoint files directly.
 * - `payloadHash` covers what the fixture exercises. It is broad but it is not
 *   the whole engine, and the boundary is worth knowing precisely:
 *
 *   COVERED, TABLE SIDE: board serialization, every visibility mode the
 *   platform depends on, flow state, available actions, both sequential and
 *   simultaneous turns, the serialized flow POSITION with its element
 *   bindings, the NAMES of the fields a seat's broadcast state carries
 *   (#356), and the whole view the executor publishes to each seat and the
 *   spectator, flow-state cut and state alike, at both turns (#968, #1296),
 *   all but the random game instance id.
 *
 *   COVERED, WORLD SIDE -- BOTH HALVES OF WHAT A SEAT RECEIVES, and no more.
 *
 *   THE VIEW (#181): one seat's PROJECTED WORLD VIEW, from a multi-seat world
 *   with a declaration that names a subset of its partitions and one resident
 *   partition it does not name. So the view's two prunes are both
 *   fingerprinted -- unnamed resident partitions (#183) and the game root's
 *   roster (#181) -- along with the shape a player reference takes on the wire
 *   and the world envelope's own `{ state, phase }` -- including that it
 *   carries no viewer, which is what lets one body answer a whole audience.
 *
 *   THE OFFER (#187): the same seat's ENUMERATED VERBS, driven the way a host
 *   drives one -- `offerPartitions`, supply, ask again, `offersFor` -- so the
 *   declaration walk an offer performs is fingerprinted along with its answer.
 *   The fixture's four verbs are chosen to reach every decision `offerOf`
 *   makes: an action with no selection, one whose selection is a number (which
 *   can never be candidateless), one DISABLED whose every element candidate is
 *   greyed, and one ENABLED whose every element candidate is greyed. The last
 *   two are #187's two halves -- the first is offered with its reason and its
 *   greyed candidates, the second is still dropped -- and the hash therefore
 *   carries which verbs a seat is offered, each verb's prompt and disabled
 *   reason, and each candidate's id, display, refs and own greying.
 *
 *   Before #181 the fixture projected no world view, and before #187 no world
 *   offer. Each absence is how a change to what every seat in every world
 *   receives minted no revision.
 *
 *   NOT COVERED, WORLD SIDE: everything a world DOES rather than shows.
 *   Nothing here dispatches, so `applyCommand` and `onEvent` and everything
 *   downstream of them -- the dirty set, rollback, event routing by scope,
 *   scheduling and recurrence, keyed cancellation and refusals -- move neither
 *   hash. The BYTES `serializePartitions` writes are the exception, and they
 *   are not this fixture's to cover: `formatHash` is the third fingerprint and
 *   its only subject. Nor does eviction, nor a
 *   seat taken or left. Those are not a guess: `WORLD_FIXTURE_COVERAGE` below
 *   states one of exactly two things about every verb of `WorldEngine`, and
 *   `engine-contract.test.ts` instruments the engine and proves both directions
 *   on every run. `WORLD_WIRE_FIXTURE` covers the world WIRE's shape, including
 *   an event's narration `text`/`type`, but it is a hand-written literal rather
 *   than something the engine produced.
 *
 * - The world fixture and its verbs are defined HERE rather than imported from
 *   `src/world/village.test-helper.ts` or from an example game, for the reason
 *   the table fixture is: a shared test helper is reshaped by whoever is
 *   writing tests and an example game by its designer, and this hash must move
 *   for engine reasons alone.
 *
 * WHAT REMAINS PROSE, AND CANNOT BE MADE TO FAIL. `WORLD_FIXTURE_COVERAGE`
 * decides "is this verb driven at all", which is the shape of all three misses
 * so far. It cannot decide "does the fixture's own world stand in the state
 * that reaches the branch you just changed" -- #187 needed a disabled action
 * whose every candidate was greyed before any hash could see it. That is what
 * the `assertCovers*` guards pin, one state at a time, and adding a state to
 * one of them is still a judgement nobody can automate.
 *
 * So: when you make a platform-visible change none of the fingerprints can see,
 * extend the fixture so it can, then record the revision.
 */

import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

import formatFixtureGolden from './format-fixture.json' with { type: 'json' };
import type { WorldHostMessage, WorldUiMessage } from '../ui/world/worldProtocol.js';
import { WORLD_ENGINE_METHODS } from '../world/contract.js';
import { WORLD_REFUSALS } from '../world/refusals.js';
import { RETIRED_OPTIONS } from '../engine/flow/retired-options.js';
import type { WorldEngine } from '../world/contract.js';
import type {
  WorldCreatedPartition,
  WorldGenesis,
  WorldMigrated,
  WorldMigrateContext,
  WorldSerialized,
} from '../world/runner.js';
import type { WorldRunnerOptions } from '../world/definition.js';

/**
 * The committed corpus of world partition bytes. See `computeFormatHash`.
 */
const FORMAT_FIXTURE_GOLDEN = formatFixtureGolden as unknown as FormatFixture;

/**
 * WHICH OF THE WORLD ENGINE'S PLATFORM-FACING VERBS THE PAYLOAD FIXTURE
 * ACTUALLY DRIVES — the KNOWN LIMITS above, made mechanical.
 *
 * The limits were true, complete and well written on all three occasions a
 * platform-visible world change shipped with no revision. Prose does not fail,
 * so this does instead: `true` is a CLAIM that the fixture calls the verb, and
 * `engine-contract.test.ts` proves every claim by instrumenting the engine's
 * prototype and re-running the fixture. A string is the reason it is out of
 * scope, and the test proves THAT too, by failing if the fixture calls it
 * anyway — a limit that quietly became untrue is as misleading as a claim that
 * quietly became false.
 *
 * The set of keys is not this file's to choose: `WORLD_ENGINE_METHODS` is
 * `keyof WorldEngine` as values, so a verb added to the platform's engine
 * interface arrives here as a missing key and stops the suite until somebody
 * decides which of the two things it is.
 *
 * WHAT THIS CANNOT CATCH: a change inside a verb the fixture DOES call, on a
 * path the fixture's own world never walks. #187 is that shape once `offersFor`
 * is covered — the fixture had to stand in the exact state (an action disabled
 * for the looker whose every candidate is greyed) before the hash could see it,
 * which is what `assertCoversWorldOffer` pins and what no table can decide for
 * you.
 */
export const WORLD_FIXTURE_COVERAGE: Record<(typeof WORLD_ENGINE_METHODS)[number], true | string> = {
  hydrate: true,
  // ShufflewickPub #399, #813. Driven by `computeWorldDeclaration`, which
  // dispatches the world's `vacate` verb for one of two seats and hashes the
  // `vacated` answer and what the engine then says about each -- so a departure
  // that stopped freeing or reporting its chair moves the payload. The dirty
  // set, rollback and the checkpoint bytes of a write stay unfingerprinted.
  applyCommand: true,
  offerPartitions: true,
  offersFor: true,
  residency: true,
  // ShufflewickPub #408. The verb a FAN-OUT travels: every notice a world sends
  // is answered through this, and the platform never asks for one view where it
  // can ask for the audience. It is driven with two lookers whose declarations
  // differ, and the hash carries both answers -- so an engine that started
  // sharing something a seat decides moves the payload rather than passing a
  // claim nobody checked.
  //
  // AND IT IS DRIVEN OVER A WORLD THAT DECLARES WHO MAY SEE WHAT (#414): the
  // commons holds a room granted to one looker and not the other, and a room
  // denied to one of them, so all three branches of the per-seat redaction are
  // in the payload. Before that the fixture's world declared no visibility
  // anywhere, and a change to how a grant is spelled on the wire moved neither
  // hash -- #411 rewrote the redaction and payloadHash did not notice.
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

/** The verbs above that the fixture claims to drive, in a fixed order. */
export const WORLD_VERBS_THE_FIXTURE_DRIVES: readonly (keyof WorldEngine)[] = WORLD_ENGINE_METHODS
  .filter((name) => WORLD_FIXTURE_COVERAGE[name] === true)
  .sort();

/**
 * The entrypoints the platform can reach, and why each one counts.
 *
 * Anything NOT in this list is invisible to the contract by design — the UI
 * package, the CLI, and the trainer ship inside a game's own bundle or run on
 * a developer's machine, so they cannot cause platform/game engine skew.
 *
 * ONE EXCEPTION, covered by `payloadHash` rather than here: the world wire
 * (`src/ui/world/worldProtocol.ts`). Its bundle half compiles into every
 * `world.html`, but its HOST half is hand-written in ShufflewickPub
 * (`app/components/WorldFrame.vue`) — so a wire change out of step with the
 * platform is exactly the skew this contract exists to catch, and it is all
 * types, which `surfaceHash` cannot see. `WORLD_WIRE_FIXTURE` below makes it
 * visible.
 *
 * DELIBERATELY ABSENT: `boardsmith/view-patch`, though the platform's table
 * page imports it (#1865). No `rules.js` can reach it, and worlds are routed
 * by `surfaceHash`, so listing it would strand live worlds on an older runner
 * whenever it changed. A change to it still mints a revision: it is a packed
 * file, which `boardsmith contract --minted-since` refuses unminted.
 */
const SRC = dirname(dirname(fileURLToPath(import.meta.url)));

export const PLATFORM_ENTRYPOINTS = [
  // Supplied to game rules at runtime by the executor's `sandboxedRequire`.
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
  // Imported directly by the games worker as its persistence validation core:
  // `games/src/persistence.ts` re-exports this entrypoint rather than restating
  // it, so a rename here silently removes the platform's commit validator.
  {
    specifier: 'boardsmith/persistence',
    source: join(SRC, 'persistence/index.ts'),
    module: () => import('../persistence/index.js'),
  },
  // Imported directly by the games worker as its world runner core (#165):
  // `games/src/world-*.ts` runs this entrypoint rather than its own copy, and a
  // launched world pins the revision that carries it. Absent from this list, a
  // build that adds or changes the world core mints no new revision, and the
  // platform vendors a world-carrying engine under the label of a world-less
  // archived one -- two different engines with one identity, which is the skew
  // the archive exists to prevent.
  {
    specifier: 'boardsmith/world',
    source: join(SRC, 'world/index.ts'),
    module: () => import('../world/index.js'),
  },
] as const satisfies readonly SurfaceEntrypoint[];

/**
 * The world wire, one canonical message per shape, both directions.
 *
 * `satisfies` is the mechanism: each literal is checked against the protocol
 * type, so ADDING a required field to any message refuses to compile until the
 * fixture carries it — and the moment it does, `payloadHash` moves and
 * `boardsmith contract --update` is demanded. An optional field is the known
 * limit stated at the top of this file: extend this fixture by hand when you
 * add one.
 *
 * The values are arbitrary but fixed; only their shape and their canonical
 * serialization matter.
 */
const WORLD_WIRE_FIXTURE = {
  world_state: {
    source: 'shufflewick-world',
    type: 'world_state',
    phase: 'watching',
    view: { player: 2, state: { id: 0, className: 'Game', children: [{ className: 'Card', placeholder: 0 }] }, phase: 'started' },
    // THIS SEAT'S OWN IDS FOR THE PLACEHOLDERS IN `view` (#1326). The view is
    // the body every seat shown the same thing shares, so it carries none.
    placeholders: [-7],
    seat: 2,
    // WHICH COMMITTED STATE THIS PROJECTION IS OF (#244). In the fixture
    // because the whole safety of publishing the view before the offers rests
    // on the two frames naming the same number: a host that sent a state frame
    // without one would be sending an offer set nothing could be matched
    // against.
    revision: 41,
    notice: 'The fire is low.',
    worldName: 'Contract Fixture World',
    presence: [2, 5],
    // WHO THE SEATS ARE (#170). Host-composed and platform-only: BoardSmith
    // never derives a name, so this field exists precisely so ShufflewickPub can
    // fill it. In the fixture because the shared shell renders seat NUMBERS
    // without it, and a platform that does not know it may send names would
    // ship a world whose player list is a column of integers.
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
      // WITH a sentence and WITHOUT, because the difference is the contract
      // (#170): `text` is the line the shared shell puts in its log, and an
      // event that carries none puts no line there rather than an invented one.
      // The platform relays both untouched and composes neither.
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
    // A PAID ORDER'S IDENTITY (#195). Required on the wire since the order
    // receipt landed, and missing here until #312: this file was type-checked
    // by nothing, so the `satisfies` below never refused it and the field
    // moved no hash.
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

/**
 * WHAT A HOST MUST PERSIST, one canonical literal per shape (#224).
 *
 * The same known limit `WORLD_WIRE_FIXTURE` exists for, on the other side of
 * the world: these are the answers `runner.genesis`, `runner.serialize`,
 * `runner.createPartition` and `runner.migrateAll` hand a host, and they are
 * ALL TYPES, which `surfaceHash` cannot see. A field added to or removed from
 * any of them changes what ShufflewickPub and `boardsmith dev` must write in a
 * transaction, and before this fixture existed it moved neither hash.
 *
 * That is not hypothetical. #377 made the allocation stamp durable and named
 * three of the four roads that move it; #224 was the fourth -- an ordinary
 * command that creates an element -- and the shape change that closed it, a
 * checkpoint answering `{ partitions, nextElementId }` instead of bare bytes,
 * minted no revision here until this literal did it.
 *
 * `satisfies` is the mechanism, exactly as it is for the wire: adding a
 * required field refuses to compile until the fixture carries it, and the
 * moment it does, `payloadHash` moves and `boardsmith contract --update` is
 * demanded. The values are arbitrary but fixed; only their shape and their
 * canonical serialization matter.
 */
/** The world element id key the world fixtures are built with (#482). Fixed,
 *  so the ids they mint -- and so the hashes -- are the same on every run. */
const WORLD_FIXTURE_ELEMENT_ID_KEY = '00112233445566778899aabb';

const WORLD_DURABILITY_FIXTURE = {
  // WHAT A HOST HANDS BACK ON EVERY WAKE (#482): the key it minted when the
  // world was created, beside the stamp. Both are durable inputs a host must
  // persist with the world, and both are fields of a type surfaceHash cannot see.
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
  // ONE MIGRATION CALL'S CONTEXT (ShufflewickPub #402). A page is a real
  // difference in what the platform sends and what comes back, and it is all
  // types -- `surfaceHash` cannot see one, exactly as it could not see #224's
  // checkpoint shape.
  migrateWhole: { from: 1, to: 2 },
  migratePage: { from: 1, to: 2, allNames: ["room:a", "room:b"], runCreate: true },
  // THE TWO PASSES OF A BOUNDED CROSS-ROOT MIGRATION (ShufflewickPub #449),
  // here for the reason the page context is: a host persists the digest between
  // wakes and hands it back, so both the call and the answer are shapes a
  // platform must write against -- and both are types, which `surfaceHash`
  // cannot see.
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
  // A TRANSFORM PAGE THAT JOINS AGAINST ORIGINAL ROOTS (#275), here for the
  // reason both contexts above are: a host reads `migrationSources()`, loads
  // those rows AS THEY WERE WHEN THE MIGRATION BEGAN and sends them back on the
  // call -- so this is a shape a platform must write against, and it is a type,
  // which `surfaceHash` cannot see.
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

/**
 * Deterministically serialize a value with object keys sorted.
 *
 * Key ORDER is not part of the contract — a payload that gained no keys and
 * lost none has not changed for any consumer. Sorting keeps innocuous
 * reordering from raising a false alarm, which matters because a fingerprint
 * that cries wolf gets bumped without being read.
 */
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

/**
 * One platform-reachable entrypoint: the module the platform loads, and the
 * TypeScript source it is compiled from.
 */
export interface SurfaceEntrypoint {
  readonly specifier: string;
  /**
   * The entrypoint's source file. It is read for INSTANCE FIELDS, which no
   * runtime value carries until a class is constructed.
   */
  readonly source: string;
  readonly module: () => Promise<unknown>;
}

/**
 * The prototypes of async, generator and async generator functions, and of
 * the objects a generator returns. Their constructors are not globals, so the
 * global check in `isBuiltin` cannot see them.
 */
const HIDDEN_BUILTINS: ReadonlySet<unknown> = new Set(
  [async function () {}, function* () {}, async function* () {}].flatMap((fn) => {
    const fnPrototype = Object.getPrototypeOf(fn) as { prototype?: unknown };
    return [fnPrototype, fnPrototype.prototype];
  }),
);

/** A link whose members are the language's, not the engine's. */
function isBuiltin(link: object, owner: unknown): boolean {
  if (link === Object.prototype || link === Function.prototype || HIDDEN_BUILTINS.has(link)) return true;
  return typeof owner === 'function' && (globalThis as Record<string, unknown>)[owner.name] === owner;
}

const WELL_KNOWN_SYMBOLS = new Map<symbol, string>(
  Object.getOwnPropertyNames(Symbol)
    .filter((name) => typeof (Symbol as unknown as Record<string, unknown>)[name] === 'symbol')
    .map((name) => [(Symbol as unknown as Record<string, symbol>)[name]!, `[Symbol.${name}]`]),
);

/**
 * How a property key is written in the surface: a string as itself, a
 * well-known symbol as `[Symbol.iterator]` (the form the TypeScript source
 * spells it in, so both sides name it alike), any other symbol by its
 * registry key or description.
 */
function keyName(key: string | symbol): string {
  if (typeof key === 'string') return key;
  const wellKnown = WELL_KNOWN_SYMBOLS.get(key);
  if (wellKnown !== undefined) return wellKnown;
  const registered = Symbol.keyFor(key);
  return registered !== undefined ? `[Symbol.for(${registered})]` : `[symbol ${key.description ?? ''}]`;
}

/** The kind of one runtime member, from its property descriptor. */
function memberKind(descriptor: PropertyDescriptor): string {
  if (descriptor.get && descriptor.set) return 'accessor';
  if (descriptor.get) return 'get';
  if (descriptor.set) return 'set';
  // Class methods are defined non-enumerable; fields are plain assignments.
  return typeof descriptor.value === 'function' && !descriptor.enumerable ? 'method' : 'field';
}

/**
 * The members found walking `start` and its prototype chain, nearest first, so
 * an override is described by the class a game actually reaches. The walk
 * stops at a built-in (`Object`, `Array`, `Error`, `Function`): their members
 * belong to the language and cannot move with the engine.
 */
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

/** The own members of `target`, string and symbol keys alike, each with its kind. */
function ownMembers(target: object, skip: ReadonlySet<string>, into: Map<string, string>): void {
  for (const key of Reflect.ownKeys(target)) {
    const name = keyName(key);
    if (skip.has(name) || into.has(name)) continue;
    into.set(name, memberKind(Object.getOwnPropertyDescriptor(target, key)!));
  }
}

const NOTHING_SKIPPED: ReadonlySet<string> = new Set();

/** An object literal or a compiled enum: one whose prototype is `Object.prototype` or nothing. */
function isPlainObject(value: unknown): value is object {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

const FUNCTION_OWN = new Set(['length', 'name', 'prototype', 'arguments', 'caller']);

/**
 * Describe one export for the surface hash: its name and, for a class or
 * function, its members, and for a plain object or a compiled enum, its own
 * keys, each with its kind (#575).
 *
 * Top-level names alone are not the API games call. Rules call METHODS
 * (`deck.shuffle()`), STATICS (`Action.create()`, `Game.PlayerClass`), and
 * read and assign INSTANCE FIELDS (`player.seat`, `game.settings`), and a game
 * subclasses engine classes, so a field it declares can collide with one the
 * engine adds. Removing or renaming any of them while the class stays exported
 * would leave a name-only hash still, and ShufflewickPub would route a world
 * whose rules call the member onto a runner that no longer has it (#599). So:
 *
 * - prototype members, own and inherited, each with its kind (`method`, `get`,
 *   `set`, `accessor`): a method turned into a getter breaks `x.m()`;
 * - statics, own and inherited, the same way (`static method`, `static field`);
 * - instance fields, own and inherited, from the TypeScript source
 *   (`fieldsOf`), since none exists until the class is constructed;
 * - symbol-keyed members by name (`[Symbol.iterator]`): `for (const x of map)`
 *   calls one;
 * - the own keys of a plain object or a compiled enum (`ErrorCode.NOT_YOUR_TURN`),
 *   the same way. Their values are not covered.
 *
 * Built-in ancestors (`Object`, `Array`, `Error`, and the async and generator
 * function prototypes) are the language's, so their members are left out.
 *
 * Members are flattened through the class's ancestors rather than described
 * once on the class that declares them. A base the entrypoint does not export
 * would otherwise be invisible, and moving a member between a class and its
 * base changes nothing a game can call.
 *
 * NAMES AND KINDS ONLY, never values, signatures or types. Types are erased
 * from `rules.js`, so no compiled bundle can depend on one at runtime. A type
 * change a game can feel either arrives as a changed payload, which is
 * `payloadHash`'s job, or is an input shape (an option key), which no hash
 * sees and is a judgement call. Hashing types would make every refinement mint a
 * surface, and on the platform each new surface keeps an older world runner
 * alive for every world built before it.
 *
 * This is deliberately conservative: it includes members that are private by
 * convention or by TypeScript's `private`, since both exist at runtime and a
 * game subclass can collide with either. ECMAScript `#private` members are
 * left out: nothing outside the class can reach one. False positives cost one
 * `contract --update`; false negatives cost a production bug nobody can trace.
 */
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

/**
 * How the surface names one property of an instance type, or `undefined` when
 * it is not an engine field: a method or accessor (the runtime prototype
 * describes those), a field the standard library declares, or a `#private`
 * one. A computed key (`[Symbol.iterator]`) is written as the source spells
 * it, because the compiler's own name for it carries a per-program id.
 */
function fieldName(program: ts.Program, property: ts.Symbol): string | undefined {
  if (!(property.flags & ts.SymbolFlags.Property)) return undefined;
  const declaration = property.valueDeclaration ?? property.declarations?.[0];
  if (declaration === undefined || program.isSourceFileDefaultLibrary(declaration.getSourceFile())) return undefined;
  const declared = ts.getNameOfDeclaration(declaration);
  if (declared === undefined) return property.name;
  if (ts.isPrivateIdentifier(declared)) return undefined;
  return ts.isComputedPropertyName(declared) ? `[${declared.expression.getText()}]` : property.name;
}

/**
 * The instance fields of every class `entrypoints` export, by entrypoint and
 * export name, read from the TypeScript source.
 *
 * A field (`owner = null`, a `declare`d one, a constructor parameter property)
 * is assigned by the constructor, so no runtime value shows it without
 * building an instance, and most engine classes cannot be built without a
 * game. The compiler's view of the declared instance type is the complete
 * list, inherited ones included. Fields declared by the standard library
 * (an `Error`'s `message`) are the language's and are left out, as are
 * `#private` ones.
 */
function fieldsOf(entrypoints: readonly SurfaceEntrypoint[]): Map<string, Map<string, string[]>> {
  const config = ts.readConfigFile(join(dirname(SRC), 'tsconfig.json'), ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(SRC));
  // Ambient types (node, vite) name no class member; leaving them out keeps
  // this independent of what else is installed.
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
      // A construct signature's return type is the instance type, whether the
      // export is a class declaration, a class expression or a mixin.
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

/**
 * One line per entrypoint: its runtime export names, each described by
 * `describeExport`.
 *
 * The runtime module decides WHICH exports exist (type-only exports are erased
 * and are not part of it); the source is read only for their instance fields.
 * A runtime export the source does not declare means the two disagree about
 * what the entrypoint is, and the hash would silently describe less than the
 * platform loads, so it is refused by name.
 */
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

/**
 * Hash the runtime export surface of every platform-reachable entrypoint:
 * export names plus their members and keys (`describeExport`), the world
 * refusal registry, and the option keys builders refuse (`RETIRED_OPTIONS`).
 *
 * Shapes only, never implementations — a changed function body is a semantic
 * change, which is `payloadHash`'s job. Conflating the two would make this hash
 * move on every internal edit and stop meaning "the API changed".
 */
export async function computeSurfaceHash(): Promise<string> {
  const lines: string[] = [];

  // THE REFUSAL REGISTRY IS PART OF THE SURFACE (ShufflewickPub #382).
  //
  // `describeExport` opens classes and functions and stops at plain objects, so
  // `WORLD_REFUSALS` contributed its NAME and nothing else -- and a refusal code
  // is not an implementation detail. The platform's park ladder branches on the
  // code and on its owner: `platform` parks a world after two, `game`
  // dead-letters, `caller` does neither. So adding a code, removing one, or
  // moving one between owners changes what the platform DOES to a live world,
  // and until now it moved neither hash.
  //
  // Codes and owners only, never the `why` prose, which is written for people
  // and would make this hash move on every clarification.
  const refusals = Object.entries(WORLD_REFUSALS)
    .map(([code, entry]) => `${code}:${entry.owner}`)
    .sort();
  lines.push(`world-refusals: ${refusals.join(',')}`);

  // Types carry option keys, so the surface cannot see one, but a key a builder
  // now refuses breaks rules built when it was accepted (#1843). Keys only, as above.
  const retired = Object.entries(RETIRED_OPTIONS)
    .flatMap(([builder, options]) => Object.keys(options).map((key) => `${builder}.${key}`))
    .sort();
  lines.push(`retired-options: ${retired.join(',')}`);

  lines.push(...(await describeSurface(PLATFORM_ENTRYPOINTS)));

  return sha256(lines.join('\n'));
}

/**
 * Fail loudly if the fixture stopped exercising the flow layer.
 *
 * This exists because the first version of this fixture silently did not. It
 * built a board, never started a flow, and produced views whose `flowState` was
 * `undefined` — so `payloadHash` covered visibility serialization only, while
 * claiming to cover the engine. Worse, the hash still MOVED whenever the board
 * changed, so it looked alive. An adversarial review caught it; a green test
 * suite did not.
 *
 * A fingerprint that silently narrows is more dangerous than no fingerprint,
 * because it converts "unverified" into "verified". So the fixture asserts what
 * it is supposed to be covering rather than trusting that it still does.
 */
function assertCoversFlowLayer(views: unknown[]): void {
  const missing: string[] = [];

  if (views.length === 0) missing.push('no player views at all');

  const states = views.map(
    (view) => (view as Record<string, unknown>).flowState as Record<string, unknown> | undefined,
  );

  if (states.some((state) => state === undefined)) missing.push('flowState');

  // The fixture opens on a SIMULTANEOUS step, where every seat is on the clock
  // at once. `createPlayerView` has to resolve that from the engine's
  // `awaitingPlayers` rather than `currentPlayer`, and when it failed to, this
  // platform shipped a game whose action bar was blank. So the fixture is only
  // doing its job if BOTH seats come back active with real actions offered.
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

/**
 * Fail loudly if the fingerprinted flow position stopped carrying element
 * bindings.
 *
 * `payloadHash` covers what the fixture exercises, and a per-player view does
 * NOT include `position` at all (`createPlayerView` publishes only
 * `awaitingInput`/`isMyTurn`/`availableActions`), so before this the whole
 * serialize/relink layer BSMITH-04 is about was invisible to the contract: a
 * re-vendor that reverted `frameData` to a raw spread would move neither hash.
 *
 * Hashing the position closes that only while the position actually HOLDS a
 * live element on both sides. If a future flow edit stops producing one, the
 * hash keeps changing for other reasons and keeps looking healthy while
 * covering nothing — the same silent narrowing `assertCoversFlowLayer` exists
 * to prevent. So the fixture asserts what it claims to cover.
 *
 * Two failure shapes, both reported as themselves rather than as a hash move:
 * a position that no longer CLONES (a live element leaked through), and a
 * position that no longer CARRIES a marker (the fixture stopped covering the
 * path). Note that neither is fixable with `boardsmith contract --update` —
 * `--update` recomputes through this same function, so a regression cannot be
 * blessed away by recording it.
 *
 * What this catches: `getPosition` dropping the general serializer for
 * `variables` or for `frameData`. What it does NOT catch: a change confined to
 * a frame-data field this fixture never writes, or to `relinkFlowValue`'s
 * resolution rules — both hashes see the SERIALIZED form only, because nothing
 * here restores. The restore half is covered by
 * `src/engine/flow/flow-state-clone.test.ts`, and 68-10 adds a
 * platform-side check against the VENDORED engine.
 */
function assertCoversElementBindings(position: unknown): void {
  assertPositionIsCloneable(position);
  assertPositionCarriesMarkers(position);
}

/**
 * The property itself: a serialized flow position crosses postMessage and the
 * executor RPC, so a live element left in one throws `DataCloneError` and kills
 * the broadcast for every seat.
 *
 * Checked here, and not left to the hash, because `canonicalize` walks the
 * value: a live element's parent back-references send `sortDeep` into infinite
 * recursion, and "RangeError: Maximum call stack size exceeded" names nothing a
 * reader could act on. This is the same regression, reported as itself.
 */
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

/** True when `value` contains a serialized element marker anywhere inside. */
function hasElementMarker(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (typeof record.__flowElementId === 'number') return true;
  return Object.values(record).some(hasElementMarker);
}

/**
 * The shape both world guards share: a TABLE of what must still be true, read
 * whole rather than reconstructed from a chain of ifs, and one error naming
 * every row that no longer holds.
 *
 * The message says what stopped being covered and what that costs, because a
 * guard whose failure reads as a hash mismatch is a guard somebody blesses with
 * `contract --update` -- which cannot work here anyway, since `--update`
 * recomputes through this same function.
 */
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

/**
 * Fail loudly if the world fixture stopped exercising a world PROJECTION.
 *
 * The third instance of the same guard, and for the same reason as the first
 * two: a fixture that quietly narrows converts "unverified" into "verified",
 * and the hash goes on moving for other reasons while covering nothing. What
 * a world view costs is the whole argument for the partitioned model, so the
 * three things that make this projection a real one are asserted rather than
 * assumed.
 *
 * These are COVERAGE assertions and not correctness ones. Whether the prunes
 * are RIGHT is what `payloadHash` records; this only pins that they were asked.
 */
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
  // A resident partition this seat's declaration does not name is the
  // busy-world state the #183 prune exists for; without one the fixture cannot
  // tell a pruned view from an unpruned one.
  const unnamedResident = facts.residentNames.filter(
    (name) => !facts.declaredNames.includes(name),
  );

  // A TABLE OF WHAT MUST STILL BE TRUE, rather than a chain of ifs: each row is
  // one thing this projection covers, and the reader sees the whole list at
  // once instead of reconstructing it from control flow.
  const covers: readonly (readonly [string, boolean])[] = [
    // THE ENVELOPE, AND WHAT IS NOT IN IT (ShufflewickPub #408). A view is what
    // the world looks like through one declaration; who is looking is a fact
    // about the attachment, which the platform answers on the frame that seats
    // you. The absence is asserted rather than assumed, because a `player` back
    // in here would silently make every body in a fan-out distinct again and
    // the hash would move without anybody reading why.
    ['a world envelope carrying `phase`', 'phase' in projected],
    ['a world envelope carrying NO viewer (`player` is back)', projected.player === undefined],
    ['a projected tree (the view has no children)', (projected.state?.children ?? []).length > 0],
    // A one-seat world cannot show whether the roster is projected or shipped
    // whole, which is the #181 regression this exists to catch.
    [`a multi-seat world (it has ${facts.seats})`, facts.seats >= 2],
    ['a resident partition the declaration does NOT name', unnamedResident.length > 0],
    // The roster question is only live while something in the view points at a
    // player: that reference is what makes dropping the others safe, and a
    // fixture that stopped holding one would fingerprint the prune without
    // fingerprinting the thing it must not break.
    ['a player reference inside a named partition', hasPlayerReference(facts.state)],
  ];

  assertCovers(
    'a world projection',
    covers,
    'payloadHash would still change and still look healthy while covering what every seat '
    + 'in every world receives not at all.',
  );
}

/** True when `value` contains a serialized player reference anywhere inside.
 *  A player-valued attribute serializes as `{ __playerRef, seat, color, name }`
 *  -- resolved by SEAT, which is why a pruned roster leaves nothing dangling. */
function hasPlayerReference(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (typeof record.__playerRef === 'number') return true;
  return Object.values(record).some(hasPlayerReference);
}

/**
 * Fail loudly if the fixture's FAN-OUT stopped covering the per-seat redaction
 * (ShufflewickPub #414).
 *
 * The same guard as the two beside it, closing the same class of gap and for
 * the third time in this file's history. Until #414 the fixture's world
 * declared no element or zone visibility anywhere, so `redactVisibilityForSeat`
 * never ran over it and the redaction was a road nobody drove: #411 rewrote how
 * a grant is spelled on the wire and `payloadHash` did not move, and the
 * platform heard about the revision only because an unrelated rename moved the
 * SURFACE.
 *
 * WHAT CAN BE ASSERTED, AND WHAT CANNOT. A grant is deliberately spelled so
 * that a granted reader cannot tell a room it was let into from a room that was
 * public all along, so no guard can read "this reader was granted" back out of
 * the bytes. What it CAN read is that the redaction is load-bearing -- one
 * looker holds a room's contents and another does not -- and that no body names
 * a seat. Those two together fail the moment the fixture's world goes back to
 * declaring nothing.
 *
 * COVERAGE, NOT CORRECTNESS, like its neighbours: WHICH bytes each reader gets
 * is what `payloadHash` records.
 */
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

/**
 * Fail loudly if the world fixture stopped exercising a seat's OFFER.
 *
 * The fourth instance of the same guard, and the third time the gap it closes
 * shipped unrecorded: `offersFor` has been a world's whole action surface since
 * #169 and no fingerprint reached it until #187, so an engine change that
 * decided which verbs every seat is offered moved neither hash.
 *
 * COVERAGE, NOT CORRECTNESS -- the same distinction `assertCoversWorldView`
 * draws. What is asserted is that the fixture's WORLD is still standing in the
 * four states that make an offer's decisions visible; WHICH verbs the engine
 * then offers is what `payloadHash` records. That split is deliberate: a
 * regression in the engine must move the hash and be minted, not trip a guard
 * that tells the reader to go fix the fixture.
 *
 * The states, and why each is here. The first four are about what a pick
 * looks like; the last three are about where the panel puts the verb's button.
 *
 *  - NO SELECTION AT ALL. The offer's floor. An action with nothing to ask can
 *    never be candidateless, so it is the control against which the other three
 *    are read.
 *  - A MULTILINE TEXT FIELD (#229). The pick a host draws a box for rather than
 *    a line, and the flag that says so is an OPTIONAL FIELD on a text pick --
 *    which `verbatimModuleSyntax` erases along with the type declaring it. Only
 *    a fixture that produces one puts it in front of a hash.
 *  - A NUMBER THAT OPENS ON A VALUE AND SAYS WHAT THE VALUE MEANS (#258).
 *    `initial` and `valueLabels` are the same class of thing as `multiline`:
 *    optional fields on a pick, invisible to both hashes unless the fixture
 *    actually produces them, and decisive for the control a host draws.
 *  - A NUMBER. `candidateless` is defined over `validElements ?? choices`, so a
 *    number selection can never be one -- which is exactly why `kindle` sat
 *    correctly greyed in the field while `tend` vanished. Without a number in
 *    the fixture the two roads through `offerOf` are one road.
 *  - EVERY ELEMENT CANDIDATE GREYED, ON A DISABLED ACTION. BoardSmith #187: the
 *    verb is offered WITH its reason and its greyed candidates. This is the
 *    shape that shipped to `example-rts` unrecorded.
 *  - EVERY ELEMENT CANDIDATE GREYED, ON AN ENABLED ACTION. #187's other half,
 *    which the fix must not undo: a pick that opens on nothing is still
 *    dropped. Fingerprinted by its ABSENCE from the offer, which is a payload
 *    difference like any other.
 *  - A NESTED MENU GROUP, AN ORDER STANDING ALONE, AND NEITHER (#228). The
 *    action panel's hierarchy is metadata on the offer, and the fixture has to
 *    STAND IN each of its three states before the hash can see any of them: a
 *    two-level path, an order with no group, and the absence a game that
 *    declares no hierarchy sends. Absence counts because the wire distinguishes
 *    "no placement" from "a placement of nothing", and an engine that began
 *    emitting `group: []` would be flattening every world's panel.
 */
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
    // #229. `multiline` is an optional field on a text pick, so nothing but a
    // text pick that sets it can put it in front of a fingerprint.
    ['an action whose selection is multiline text', facts.multilineTextIsOffered],
    // #258, for #229's reason on the pick beside it: a number pick that names
    // neither a starting value nor labels puts neither field on the wire.
    [
      'an action whose number selection opens pre-filled and labelled',
      facts.prefilledLabelledNumberIsOffered,
    ],
    // ShufflewickPub #383. A stamp field is a TYPE, so only a prompt that
    // renders it puts it on the wire; a prompt that never ran puts nothing there.
    ["a prompt that renders the watching seat's activity watermark", facts.activityWatermarkIsRendered],
    // The action panel's hierarchy (#228). All three states, because all three
    // are bytes on the offer: a nested path, an order standing alone, and the
    // absence that a game declaring no hierarchy sends.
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
    // The two element verbs share one predicate with the actions themselves, so
    // this asks the world the same question `tend`'s and `raze`'s own
    // `disabled` callbacks ask it rather than restating their rule.
    ["the looker's own land bare, so the disabled reason is live", facts.ownLandIsBare],
    ['every neighbour at full growth, so every candidate is greyed', facts.everyNeighbourIsGreyed],
    // #1293: a candidate the seat cannot see goes out with the engine's label and reason, never the game's.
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

/**
 * ONE SEAT'S VIEW OF A WORLD, AND ONE SEAT'S OFFER, which together are the
 * other backend's whole read path.
 *
 * A world is not a table with different storage: a table holds its tree
 * resident and ships a `PlayerGameState.view`, while a world keeps only named
 * partitions resident and answers `{ state, phase }` per seat, pruned
 * to what that seat's declaration named. `games/src/world-session.ts` calls
 * this path for every watcher of every world, so a change to what it produces
 * reaches every seat in production -- and until #181 no fingerprint could see
 * it.
 *
 * A VILLAGE, because the smallest world that makes the read cost measurable is
 * one where seats own land: five holdings, a shared commons, and each holding
 * naming its owner. Five seats rather than five hundred -- the fixture is a
 * fingerprint and not a benchmark, and the roster prune is as visible at five
 * as at five hundred.
 *
 * COLD, like the table fixture is booted through `GameRunner`: genesis runs on
 * one game and only its BYTES survive, and the engine under fingerprint adopts
 * them. A fixture that handed the engine live objects would fingerprint a path
 * no world takes after its first hour.
 *
 * THE VERBS ARE THIS FILE'S OWN, and small on purpose. They are here rather
 * than imported from `src/world/village.test-helper.ts` or from an example game
 * for the reason the table fixture gives: a shared helper is reshaped by
 * whoever is writing tests and an example game is reshaped by its designer,
 * either of which would move this hash for a reason that is not an engine
 * change. What they must be is exhaustive over the DECISIONS `offerOf` makes,
 * which `assertCoversWorldOffer` is what pins.
 */
/**
 * WHAT A HOST LEARNS FROM A BUNDLE BEFORE IT RUNS ANYTHING (ShufflewickPub #399).
 *
 * `createWorld`'s answer beside the runner: how many chairs this world has, and
 * which of its verbs gives a departed seat's ground back. Both are facts a host
 * must have BEFORE it can decide anything -- the first to refuse a seating
 * before it writes one, the second to know what to run when one is leaving.
 *
 * And the `referral` block `readWorldDefinition` hands back (ShufflewickPub
 * #473), which is the third such fact and the one the engine deliberately does
 * not check. What a host reads off a bundle is what it can act on, so the
 * CARRYING is the contract even where the checking is somebody else's.
 *
 * IT IS HERE FOR THE REASON `WORLD_DURABILITY_FIXTURE` IS. `world.vacate` is a
 * declaration: adding it changed what a host may read off a bundle and what it
 * may then do with a seat, and `verbatimModuleSyntax` erases a type, so it
 * moved neither hash on its own. That is the KNOWN LIMIT at the top of this
 * file, and the limit's own prescribed answer is to extend the fixture until
 * the change is visible rather than to accept an unrecorded one.
 *
 * The stakes moved with ShufflewickPub #390: a live world now derives its
 * runner as the newest archived revision declaring its serialization format,
 * with no per-world gate, so a platform-reachable surface that records no
 * revision is something a running world can be moved onto silently.
 *
 * ENGINE-PRODUCED rather than a literal, unlike the durability fixture: this
 * one CAN be produced, because `createWorld` is the call a host makes and its
 * answer canonicalizes. So the hash covers the validation too -- a rule dropped
 * from `assertWorldVacate` lets a declaration through that this fixture would
 * then report differently.
 */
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

  // THE VERB A REFERRAL REWARD IS DELIVERED AS (ShufflewickPub #473), which is
  // seatless because a grant is the clock acting on the host's say-so.
  const settle = worldClockAction<any>('settle')
    .needs(() => [])
    .execute(() => {});

  const world = {
    maxPlayers: 3,
    actions: [abandon, settle],
    view: (seat: number) => [`holding:${seat}`],
    // DECLARED, so the field is exercised rather than merely typed. A world
    // that named nothing would hash the same as one built by an engine that
    // had never heard of the field.
    vacate: 'abandon',
    // AND THE VERBS AN INVITATION IS ATTRIBUTED THROUGH (ShufflewickPub #473,
    // with the join-time verb of #1583), declared here for the same reason. The engine checks neither name
    // -- that is the host's policy, as it is for `presence` -- so the fact this
    // fixture pins is the one a platform depends on: the block a bundle wrote
    // is the block `readWorldDefinition` hands back.
    referral: { founding: 'abandon', onGrant: 'settle', onJoin: 'settle' },
  };

  const built = createWorld({
    definition: {
      // `as any` for the reason every other class in this file carries one: the
      // fixture's game is declared with `any` generics so it needs none of the
      // engine's own type plumbing, and its construct signature is then not the
      // nominal one `createWorld` names.
      gameClass: DeclarationWorld as any,
      world,
    },
    seed: 'engine-contract-declaration',
    elementIdKey: WORLD_FIXTURE_ELEMENT_ID_KEY,
    // HANDED TO THE CONSTRUCTOR, as every other seat in this file is, so the
    // `seat` verb's stated limit stays true and only the retirement is driven.
    seats: new Map([['stays', 1], ['leaves', 2]]),
  });

  // AND THE OTHER HALF OF A WORLD'S ROSTER (#399, #813): the chair a
  // departure gives back. Two seats, one departed through the world's own
  // `vacate` verb, and what the engine answers about each afterwards.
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

/**
 * What this world says when asked what one player's command would need.
 *
 * The narrowest road that resolves a seat, so a retired holder answers
 * `unknown-player` and a seated one answers its declaration. The CODE is
 * hashed rather than the message: a sentence is prose and would move this hash
 * for a wording change, where the code is what a host branches on.
 */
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

  // THE RING, so "a neighbouring holding" is two candidates and not the whole
  // village -- the distinction #169 exists for.
  const neighboursOf = (seat: number): number[] => [
    seat === 1 ? SEATS : seat - 1,
    seat === SEATS ? 1 : seat + 1,
  ];

  // GENESIS STANDS HOLDING N AT N, so seat one's own land is the only bare one
  // and both of its neighbours are at or above the cap. That single fact is
  // what puts the fixture in #187's exact field state: an action disabled for
  // the looker whose every candidate is also greyed. The two predicates below
  // are shared with `assertCoversWorldOffer`, so the guard asks the world the
  // same question the verbs do rather than restating their rule.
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
      // Registered in the CLASS constructor: world mode has no handler re-bind
      // pass on adoption, so anything a grafted element needs must come from
      // its own class.
      this.registerElements([WorldFixtureHolding, WorldFixtureCommons]);
    }
  }

  const holdingOf = (game: any, seat: number): any => {
    const found = game.first(WorldFixtureHolding, `holding-${seat}`);
    if (!found) throw new Error(`the world fixture has no holding for seat ${seat}`);
    return found;
  };

  // FOUR VERBS, ONE FOR EACH DECISION `offerOf` MAKES. See
  // `assertCoversWorldOffer` for what each is standing in for.
  const look = worldAction<any>('look')
    .prompt('Look about you')
    .needs(({ player }: any) => [holdingPartition(player.seat)])
    // ROUND TWO READS WHAT ROUND ONE LOADED, THROUGH THE INDEXED ACCESSOR
    // (ShufflewickPub#374). Before this the fixture's two-round shape was two
    // rounds of ARITHMETIC -- `neighboursOf(player.seat)` needs nothing
    // resident -- so a declaration that reads state had no coverage here at
    // all, and `world` could be added to or removed from a needs context
    // without moving either hash. Now the second round's ANSWER depends on the
    // first round's partition, so the offer this fixture hashes does too.
    .needs(({ world, player }: any) =>
      isBare(world.partition(holdingPartition(player.seat))) ? [COMMONS] : [],
    )
    .execute((_args: unknown, ctx: any) => {
      ctx.world.emit(holdingPartition(ctx.player.seat), { looked: true });
    });

  const kindle = worldAction<any>('kindle')
    .prompt('Put logs on the common fire')
    // AN ORDER WITHOUT A GROUP (#228), which is the placement a game declares
    // to promote a common verb without nesting anything.
    .order(10)
    .needs(() => [COMMONS])
    // A PRE-FILLED, LABELLED NUMBER, WHICH IS ONLY VISIBLE HERE (#258).
    // `initial` and `valueLabels` are optional fields on a `number` pick's
    // metadata, exactly as `multiline` is on a text pick's -- so on their own
    // they move neither hash while changing what every host draws for a number
    // selection. `integer: true` is not decoration: a labelled range must be
    // enumerable, and one log is not a number of logs a fire can take.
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

  // A MULTILINE TEXT PICK, WHICH IS ONLY VISIBLE HERE (#229). `multiline` is an
  // optional field on a `text` pick's metadata, and `verbatimModuleSyntax`
  // erases the type that declares it -- so on its own it moved neither hash
  // while changing the control every host draws for a text selection. That is
  // the exact shape ShufflewickPub #414 recorded, and the answer is the same
  // one: put a field the platform can see into something the fixture actually
  // produces. A world is also where the long fields live, since an empire's
  // description outlives any one session.
  const post = worldAction<any>('post')
    .prompt('Leave word on the common notice board')
    .needs(() => [COMMONS])
    .enterText('notice', {
      prompt: 'What to post',
      minLength: 2,
      maxLength: 240,
      // #394: the byte bound and the pattern's sentence travel on the pick, and
      // both are optional fields a type change alone would not show.
      maxBytes: 480,
      pattern: { regex: /\S/, message: 'Write something to post.' },
      multiline: true,
    })
    .execute((args: any, ctx: any) => {
      (ctx.world.partition(COMMONS) as any).notice = args.notice;
    });

  const neighbourPick = {
    // THE PROMPT READS THE ACTIVITY WATERMARK (ShufflewickPub #383), which is
    // what puts the field inside the payload hash. A stamp field is a TYPE, and
    // a type moves neither fingerprint on its own -- see the KNOWN LIMIT above
    // -- so a host that stopped sending `activity`, or an engine that stopped
    // deriving `inactiveSince` from it, would change what every world prompt
    // says with nothing to record it. Rendering it here is also the real use:
    // "you have been away N days" is a sentence an OFFER has to be able to make.
    //
    // ON A PICK, because a pick's prompt may be a function and an ACTION's may
    // not: until #312 this sat on `look`'s action prompt, which takes a string,
    // so the offer carried the function itself, JSON dropped it, and the
    // watermark moved no hash. `activityWatermarkIsRendered` now holds it.
    prompt: ({ world }: any) =>
      world.activity === null
        ? "Whose land?"
        : `Whose land? (away ${world.now - world.activity.inactiveSince}ms)`,
    needs: ({ player }: any) => neighboursOf(player.seat).map(holdingPartition),
    elements: ({ game, player }: any) =>
      neighboursOf(player.seat).map((seat: number) => holdingOf(game, seat)),
    // THE SHARED WORK OF ONE EVALUATION (#334). `prepare` runs once per
    // evaluation and its result is `disabled`'s third argument, which is only
    // visible on the wire if the reason says it: an engine that dropped
    // `prepare` would hand `disabled` nothing, and without this the offer would
    // not change and no hash would move.
    prepare: ({ game, player }: any) => holdingOf(game, player.seat).standing,
    disabled: (holding: any, _ctx: any, ownStanding: number) =>
      isAtFullGrowth(holding) ? `Already at full growth, and yours stands at ${ownStanding}` : false,
  };

  const tend = worldAction<any>('tend')
    .prompt("Put timber back on a neighbour's land")
    // A NESTED MENU PATH (#228). The action panel's hierarchy is metadata on
    // the offer, and a TYPE moves neither fingerprint on its own -- the KNOWN
    // LIMIT at the top of this file, and the lesson ShufflewickPub #414
    // recorded. So the fixture DECLARES a placement, two levels deep, and the
    // bytes a host relays carry it. An engine that stopped emitting `group`
    // would give every world a flat panel again, and this is what makes that
    // move the payload rather than pass unrecorded.
    //
    // ON `tend` RATHER THAN `raze`, because `raze` is deliberately absent from
    // this fixture's offer and a placement there would reach no wire.
    // `tend` is offered WITH its disabled reason, so the payload also carries
    // the combination a player actually meets: a greyed verb inside a group.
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

  // Genesis, kept as bytes only.
  const born = newWorld();
  const stored = new Map<string, { parentId: number; json: unknown }>();
  const commons = born.create(WorldFixtureCommons, 'commons', { embers: 3 });

  // WHAT A SEAT MAY SEE, PUT WHERE THE FAN-OUT WILL HASH IT (ShufflewickPub
  // #414). Until this, the fixture's world declared no element or zone
  // visibility ANYWHERE, so `redactVisibilityForSeat` never ran over anything
  // in it and no `visibility`/`zoneVisibility` field reached a fingerprinted
  // view. #411 rewrote exactly those bytes -- what a scoped room says to a
  // granted seat and to a denied one -- and payloadHash did not move; the
  // platform was told only because an unrelated rename moved the SURFACE. A
  // redaction change on its own would have shipped silently to the vendored
  // clone, which is the one thing this file exists to prevent.
  //
  // TWO ROOMS ON THE COMMONS, because the redaction has three branches and the
  // commons is the partition BOTH lookers declare. The wellhouse is granted to
  // seat one and not to seat two; the noticeboard is denied to seat two and
  // left to its base mode for seat one. So one fan-out carries a granted
  // reader, an ungranted one and a denied one, and each is hashed as the bytes
  // that reader actually receives.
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
    // THE REFERENCE THAT MAKES THE ROSTER PRUNE A REAL QUESTION (#181), and the
    // one example-rts writes: a holding names its owner.
    holding.player = born.players[seat - 1];
    // A NEIGHBOUR THE LOOKER CANNOT SEE (#1293), so its greying reason on the offer is the engine's.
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
    // A SUBSET, which is the point: the commons and the looker's own land, and
    // never anybody else's.
    view: (seat: number) => [COMMONS, holdingPartition(seat)],
  });

  // THE BUSY-WORLD STATE. Another seat looked at their own land a moment ago,
  // so it is resident and seat one's declaration still does not name it. Before
  // #183 it rode along in seat one's view; the fixture is what keeps that from
  // coming back unrecorded.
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

  // THE FAN-OUT, DRIVEN THE WAY A NOTICE DRIVES IT (ShufflewickPub #408). Every
  // watcher a world-scoped change is addressed to is described in ONE call, so
  // this is the road a world actually spends its time on and the one whose
  // answer a platform reads. Two lookers whose declarations differ -- each
  // names the commons and their OWN land -- plus a stranger the world does not
  // seat, so the hash carries what a batch answers AND what it refuses. An
  // engine that started sharing something a seat decides moves this.
  //
  // A REFUSAL IS HASHED AS ITS SENTENCE, because the raw throw is what the
  // engine hands over -- the runner is what turns one into a platform refusal
  // -- and an Error object does not canonicalize.
  const told = await world.viewsFor([LOOKER, 'p2', 'nobody']);
  assertCoversWorldRedaction(told.bodies);
  const audience = {
    // EACH DISTINCT ANSWER ONCE, which is the thing a host reads as permission
    // to encode a fan-out once. The two lookers name different land, so this
    // fixture's audience is two bodies rather than one -- an engine that
    // collapsed them would be sharing across declarations and moves this.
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

  // THE OFFER, DRIVEN THE WAY A HOST DRIVES IT: ask what the offer still needs,
  // supply it, ask again. The engine names and the host reads, because a child
  // isolate has no storage binding -- so a fixture that called `offersFor`
  // against whatever happened to be resident would fingerprint a road no
  // platform travels, and would silently stop covering the neighbours' greying
  // the moment their partitions fell out of residency.
  // THE WALK ITSELF IS HASHED, not only its answer (ShufflewickPub#374). The
  // limits above have claimed since #187 that "the declaration walk an offer
  // performs is fingerprinted along with its answer", and only the answer was:
  // the rounds were asked, hydrated and thrown away. So a change to what a
  // declaration can READ moved neither hash as long as the verbs on offer came
  // out the same -- which is exactly how the needs context gained `world`
  // without the contract noticing. Recording each round makes the claim true.
  const rounds: (readonly string[])[] = [];
  for (;;) {
    // STAMPED WITH THE OFFER'S OWN INSTANT (#375), which is what `offersFor`
    // below is given: the walk and the answer must agree about what time it is.
    const needs = world.offerPartitions(LOOKER, OFFER_STAMP.now);
    rounds.push(needs);
    if (needs.length === 0) break;
    await world.hydrate(needs);
  }
  const offer = await world.offersFor(LOOKER, OFFER_STAMP);

  // The guard below reads the neighbouring holdings directly, so it must not
  // depend on the offer having loaded them. An offer that stopped asking for
  // them is precisely the narrowing it is there to report, and it should say so
  // rather than die looking for an element that is no longer resident.
  await world.hydrate(neighboursOf(LOOKER_SEAT).map(holdingPartition));

  assertCoversWorldOffer({
    selectionShapes: [look, kindle, tend, raze, post].map((definition) =>
      definition.selections.map((selection) => selection.type),
    ),
    // READ OFF THE OFFER RATHER THAN THE DECLARATION, because the declaration
    // is not what a host receives. A `multiline` that survived the builder and
    // was dropped by `buildPickMetadata` would leave this false while the
    // fixture looked complete.
    multilineTextIsOffered: offer.some((verb: { selections?: readonly unknown[] }) =>
      (verb.selections ?? []).some(
        (pick) => (pick as { type?: string; multiline?: boolean }).multiline === true,
      ),
    ),
    // OFF THE OFFER FOR #229's REASON, ON THE PICK BESIDE IT (#258): a builder
    // that kept `initial` and a metadata builder that dropped it would leave
    // this false with the declaration still reading correctly, which is the
    // exact half-journey the ticket reported.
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
    // OFF THE OFFER, because a prompt the offer never evaluated is not on the
    // wire at all: JSON drops a function, so the watermark would move no hash.
    activityWatermarkIsRendered: offer.some(
      (verb: { prompt?: unknown; selections?: readonly { prompt?: unknown }[] }) =>
        [verb.prompt, ...(verb.selections ?? []).map((pick) => pick.prompt)].some(
          (text) =>
            typeof text === 'string' &&
            text.includes(`away ${OFFER_STAMP.now - OFFER_STAMP.activity.at}ms`),
        ),
    ),
    // OFF THE OFFER FOR #229's REASON, AND FOR A SHARPER ONE (#228). A
    // placement dropped by `offerOf` would leave the panel flat with the
    // declaration still reading correctly -- and reading the DECLARATIONS here
    // was worse than merely weaker: it counted `raze`, which this fixture
    // deliberately keeps OUT of the offer (its every candidate is greyed), so
    // a nested path declared there would have satisfied the guard while
    // reaching no wire at all.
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

/**
 * WHAT THE HOST KNOWS WHEN IT ASKS FOR AN OFFER, fixed.
 *
 * Time and presence live outside a world and arrive as arguments, precisely so
 * that a world computes the same offer however busy its host is. Fixed here for
 * the same reason the seed is: a fingerprint that read a clock would drift on
 * its own, and a fingerprint that drifts trains everyone to re-record it.
 */
const OFFER_STAMP = {
  now: 1_700_000_000_000,
  presence: [1] as readonly number[],
  // The watching seat's durable idleness (ShufflewickPub #383). Fixed here so
  // the fingerprint covers the field: a world's offer may render "you expire
  // in N days", and a host that stopped sending this would change what every
  // prompt says without changing any hash.
  activity: { seat: 1, at: 1_699_000_000_000, since: 1_600_000_000_000 },
};

/** A cold-storage round trip, which is what a world's engine is really fed. */
function throughStorage(json: unknown): unknown {
  return JSON.parse(JSON.stringify(json));
}

/**
 * Render the fixture game's per-player views and hash them.
 *
 * The fixture is defined here rather than borrowed from an example game on
 * purpose: an example game changes when its designer changes it, which would
 * move this hash for reasons that have nothing to do with the engine.
 *
 * It deliberately covers the visibility modes the platform actually depends on
 * — a default `Deck` (the §3b regression's exact shape), an owner-visible
 * hand, an explicitly count-only pile, and a fully hidden pile — so a change to
 * any default lands in the hash instead of in a bug report.
 */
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

  // A player that keeps one game field to itself (#448). The other seat's view
  // of it must still carry every engine field (name, seat, colour, status), so
  // a change to which fields a whitelist may withhold moves this hash.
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
      // A pick of the seat's own cards (#1789): the answer a seat is sent
      // offers each card as `{ id, className }`, never its contents, and carries
      // the multiSelect bounds with `confirm`.
      this.registerAction(
        Action.create('discard')
          .chooseFrom('cards', {
            choices: (ctx: any) => ctx.game.first(Hand, `hand-${ctx.player.seat}`).all(FixtureCard),
            multiSelect: { min: 2, max: 2, confirm: true },
          })
          .execute(() => ({ success: true })),
      );
      // A pick whose choices hold a card inside an object (#1793): each card
      // goes as `{ id, className }` there too, a hidden one by its placeholder.
      this.registerAction(
        Action.create('pass')
          .chooseFrom('gift', { choices: (ctx: any) => ctx.game.all(FixtureCard).map((card: any) => ({ card })) })
          .execute(() => ({ success: true })),
      );

      // BOTH turn shapes, because they serialize differently and the platform
      // reads both. A simultaneous step populates `flowState.awaitingPlayers`
      // and leaves `currentPlayer` undefined; a sequential step does the
      // reverse. The awaitingPlayers path is the one that produced the
      // blank-action-bar bug on this platform — a game's opening simultaneous
      // step reported zero available actions — so leaving it out of the
      // fingerprint would omit the single most expensive skew we have had.
      // Then a live `GameElement` goes into BOTH halves of a serialized flow
      // position:
      //   - `setVar` binds a Player into `position.variables`;
      //   - an `eachPlayer` whose body carries a `player:` override makes the
      //     engine save the PREVIOUS current player into that action step's
      //     `frame.data`, which lands in `position.frameData`.
      // Both are serialized by `encodeFlowValue` (BSMITH-04). If either
      // side regresses to a raw spread, the marker disappears from the
      // fingerprinted position and `payloadHash` moves — which is the whole
      // point of fingerprinting the position at all. The override deliberately
      // names a seat OTHER than eachPlayer's first, so the saved previous
      // player is a genuinely different element from the acting one.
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
              // A timed step (#300) is marked on the step's frame at entry,
              // with its watch time (#1831), so both land in the fingerprinted
              // `position.frameData` the platform stores and restores. A change
              // to how they are carried there moves `payloadHash`.
              timed: { watchSeconds: () => 123 },
            }),
          }),
        ),
      });
    }
  }

  // Booted through GameRunner rather than by constructing the Game directly,
  // because GameRunner.start() is what actually initialises the flow. What a
  // seat is sent is read below from `buildViews`/`buildSpectatorView`, the
  // views the executor publishes; `runner.getAllPlayerViews()` (whose flow
  // state is a seat's `{ awaitingInput, isMyTurn, availableActions }`) is
  // fingerprinted too. A view shape only this fixture produced would prove nothing.
  const runner = new GameRunner({
    GameClass: FixtureGame,
    gameType: 'engine-contract-fixture',
    gameOptions: {
      playerCount: 2,
      playerNames: ['Alice', 'Bob'],
      seed: 'engine-contract-fixture',
      // Element ids are keyed by a secret minted per game (#447); a fixed key
      // keeps the hashed views identical from run to run.
      elementIdKey: '0123456789abcdef',
    },
  }) as any;

  const game = runner.game as any;

  // A default Deck — no visibility call at all. This is the fixture's most
  // important element: it is the one whose payload changed when the `Deck`
  // default moved from `hidden` to `count-only`, and the reason a payload hash
  // exists at all.
  const drawPile = game.create(Deck, 'draw-pile');
  for (let i = 0; i < 8; i += 1) {
    drawPile.create(FixtureCard, `draw-${i}`, { suit: 'H', rank: String(i + 1) });
  }

  // An explicitly count-only pile and an explicitly hidden pile, so a change to
  // either visibility mode's serialization is caught even if the Deck default
  // is left alone.
  const discard = game.create(Space, 'discard');
  discard.contentsCountOnly();
  discard.create(FixtureCard, 'discard-0', { suit: 'S', rank: 'K' });

  const secretPile = game.create(Space, 'secret-pile');
  secretPile.contentsHidden();
  secretPile.create(FixtureCard, 'secret-0', { suit: 'D', rank: 'A' });
  // A card's own grant gets through its hidden zone to that seat alone (#758).
  secretPile.create(FixtureCard, 'secret-1', { suit: 'D', rank: '2' }).addVisibleTo(1);
  // A grant one level below a hidden child reaches that seat inside the pile, the child left out (#961).
  const secretBox = secretPile.create(Space, 'secret-box');
  secretBox.create(FixtureCard, 'secret-2', { suit: 'D', rank: '3' }).addVisibleTo(1);

  // Owner-visible hands: the asymmetry between "my hand" and "their hand" is
  // the hidden-information guarantee the platform relies on most.
  for (const player of game.all(Player)) {
    const hand = game.create(Hand, `hand-${player.seat}`);
    hand.player = player;
    hand.contentsVisibleToOwner();
    for (let i = 0; i < 3; i += 1) {
      hand.create(FixtureCard, `hand-${player.seat}-${i}`, { suit: 'C', rank: String(i + 1) });
    }
  }

  // The two reserved commit attributes (#527). No view carries either: the
  // executor hands them to the host as `persistCommit` instead. Set here so a
  // change to that (a view that carries one again) moves `payloadHash`.
  game.persist = { entries: [{ key: 'hall-of-fame', value: 'Alice' }] };
  game.persistPrivate = { entries: [{ key: 'player:alice/sheet', value: { hp: 3 } }] };

  // One seat's actionTempState value (#716). Only that seat's view carries it,
  // nested under the seat, so a change to either moves `payloadHash`.
  engine.actionTempState(game, game.getPlayer(1), 'peek').set('cardId', 'hand-2-0');

  // A removed card a public attribute still refers to (#655). Every view
  // carries the reference without its position in the pile, and none carries
  // the pile.
  const cut = game.create(FixtureCard, 'cut-0', { suit: 'S', rank: 'Q' });
  cut.remove();
  game.lastCut = cut;

  // A card in an animation event's data (#752). Each view refers to it by a
  // branch, never the card itself: seat 1's names the card, seat 2's the hand.
  game.animate('drew', { card: game.first(FixtureCard, 'hand-1-0') });

  // Start the flow so the views carry real flow state. Without this every view
  // reports `flowState: undefined` and the hash covers only board
  // serialization — which is exactly how the flow layer stayed invisible in the
  // first version of this fixture. `assertCoversFlowLayer` below makes that
  // mistake impossible to repeat silently.
  runner.start();

  const views = runner.getAllPlayerViews();
  assertCoversFlowLayer(views);

  // The whole-game flow state at the same point. The executor hands it to the
  // platform beside the views and the platform stores it; each seat is sent
  // only its own cut of it (#778), which `seatViews` records (#968).
  // The per-seat views above resolve turns through `awaitingPlayers` and so
  // could not see #321: a simultaneous step also published a single-seat
  // `currentPlayer` / `availableActions` left over from before it.
  const openingFlowState = runner.getFlowState();

  // WHAT THE SPECTATOR AND EACH SEAT ARE SENT (#968): the whole of each view
  // the executor publishes, its state as well as its flow state (#1296), for
  // every seat the fixture has. The game instance id is random by design, so
  // it is left out; its NAME is hashed with the other field names below.
  const seatCount = game.players.length;
  const published = (): { flowState: unknown; state: Record<string, unknown> }[] =>
    [buildSpectatorView(runner), ...buildViews(runner, seatCount)] as { flowState: unknown; state: Record<string, unknown> }[];
  const seatViews = (): unknown[] =>
    published().map(({ flowState, state }) => {
      const { gameInstanceId, ...rest } = state;
      // Anywhere else it would make the hash differ from run to run while each run agrees with itself.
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

  // WHICH FIELDS A SEAT'S BROADCAST STATE CARRIES (#356). The session layer
  // wraps each view in a `PlayerGameState`, and GameShell reads fields of it
  // the views do not have: `restoreEpoch` and `gameInstanceId` together are
  // how it knows the element ids behind an open pick went stale. A field there
  // is a TYPE, so on its own it moved neither hash -- the KNOWN LIMIT above --
  // and an engine that stopped sending one would silently leave every open pick
  // standing across an undo or a new game. The views above hash every value
  // but the game instance id, which is random by design; its NAME is hashed
  // here, with every field a seat's published state carries (#1296).
  const publishedStateFields = Object.keys(published()[1]!.state).sort();

  // Views are captured at the SIMULTANEOUS step, where both seats are on the
  // clock — that is the coverage assertCoversFlowLayer pins, and advancing
  // first would quietly drop it. The flow POSITION is captured one step later,
  // because that is where the element bindings exist.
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

  // A SEAT THAT CANNOT ACT (#498). At the sequential step only seat 2 is up,
  // so seat 1's view reports `availableActions: []`; GameShell reads that list,
  // and an engine that went back to omitting it would move this hash.
  const sequentialViews = runner.getAllPlayerViews();
  assertSeatThatCannotAct(sequentialViews);
  const sequentialSeatViews = seatViews();

  // WHAT A SEAT IS SENT FOR A PICK (#1789), at the step where seat 2 is up.
  const pickChoices = new PickHandler(runner).getPickChoices('discard', 'cards', 2);
  const heldPickChoices = new PickHandler(runner).getPickChoices('pass', 'gift', 2);

  // THE OUTCOME THE SNAPSHOT RECORDS (#536). A host that cannot run the game
  // reads the winners from the stored snapshot, so the field is part of what
  // the platform stores, even while it is empty mid-game.
  const storedWinners = runner.getSnapshot().winners;
  if (!Array.isArray(storedWinners)) {
    throw new Error(
      'The engine-contract fixture\'s snapshot carries no winners array. A host reads the outcome '
      + 'from it (#536); fix createSnapshot before recording the contract.',
    );
  }

  // THE SEEDED GENERATOR (#483). The platform stores `snapshot.randomState`
  // with every game and restores it on every load, so the state's written form
  // and the sequence the generator draws decide what a stored game means: an
  // engine that drew differently from the same state would deal a restored
  // game cards it was never going to deal. Neither is a runtime export or part
  // of a view, so both are read here: the stored state at this point, then the
  // next few draws from it.
  const storedRandomState = runner.getSnapshot().randomState;
  const nextDraws = [game.random(), game.random(), game.random(), game.random()];

  // The parts hashed together: the per-player payload the platform ships, the
  // whole view each seat and the spectator is published at both turns (#968,
  // #1296, above), the names of the fields the session layer wraps it in (#356), the
  // serialized flow position the platform STORES and restores (not reachable
  // from the views — createPlayerView omits `position` — so a
  // flow-serialization regression was previously invisible here), the world
  // wire the platform's host page speaks to a bundle's world UI, ONE SEAT'S
  // PROJECTED WORLD VIEW (#181), which is what every watcher of every world
  // receives, ONE SEAT'S OFFER (#187), which is which verbs that watcher is
  // given, and THE DECLARATION WALK THAT PRODUCED IT (ShufflewickPub#374) —
  // the rounds the host was asked for, in order. The walk was claimed as
  // covered from #187 onward and was not: only its answer was hashed, so a
  // change to what a declaration may READ was invisible here as long as the
  // verbs came out the same. That is how the needs context gained an accessor
  // without moving this hash. The seventh is WHAT A HOST LEARNS FROM THE
  // BUNDLE BEFORE IT RUNS ANYTHING (ShufflewickPub #399) — the chair count and
  // the vacate verb `createWorld` answers with — which is a declaration and so
  // was invisible here for the KNOWN LIMIT's reason until it was produced.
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
      storedRandomState,
      nextDraws,
      worldWire: WORLD_WIRE_FIXTURE,
      // What a host must land in one transaction (#224). Types only, so
      // `surfaceHash` is blind to it and `payloadHash` is where it belongs.
      worldDurability: WORLD_DURABILITY_FIXTURE,
      worldView,
      // The FAN-OUT's answer (ShufflewickPub #408): what a whole audience is
      // told in one call, and which of them is refused.
      worldAudience,
      worldRounds,
      worldOffer,
      worldDeclaration,
    }),
  );
}

/** Fail loud unless some seat in `views` is shown as unable to act, with an empty action list. */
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

/**
 * THE STORED FORM OF A WORLD'S PARTITIONS (ShufflewickPub #390).
 *
 * `surfaceHash` and `payloadHash` answer "what can the platform CALL" and
 * "what does a seat RECEIVE". Neither answers the question a live world's
 * durability actually turns on: CAN THIS ENGINE READ THE BYTES THAT ENGINE
 * WROTE. So ShufflewickPub pinned each world to the exact engine revision it
 * launched on, for life, because the one property it needed to compare was the
 * one property nothing here measured -- and a pin over everything means no
 * engine fix ever reaches a live world, and the runner archive grows one engine
 * per revision with nothing ever retirable.
 *
 * `formatHash` is that missing measurement. Two revisions declaring the same
 * `formatHash` can be swapped under a live world; two that differ cannot.
 *
 * ## It is a ROUND TRIP over COMMITTED GOLDEN BYTES, not a hash of an output
 *
 * The obvious design -- serialize a fixture and hash the bytes -- covers only
 * the WRITER, and the one format break already in ShufflewickPub's archive was
 * reader-only. `WORLD_PARTITION_ID_FLOOR` entered `adoptSubtree` in r46: the
 * bytes an r44 world wrote are byte-identical to what r46 writes, and r46
 * refuses to adopt them anyway ("element id 14 is already resident"). A
 * writer-side hash calls those two revisions one format and licenses exactly
 * the swap that corrupts the world.
 *
 * So `format-fixture.json` is a COMMITTED CORPUS -- real bytes this engine
 * once produced, kept forever -- and the hash covers three answers about it:
 *
 * - `golden`: the corpus itself, so the thing being compared is fixed.
 * - `fresh`: what the engine WRITES today, from the same fixture world, through
 *   `WorldEngine.createPartition`.
 * - `alone` / `both`: what the engine WRITES AFTER READING the corpus back,
 *   once with only the ledger resident and once with the vault too. A reader
 *   that drops a field, decodes a Map differently, or resolves a reference it
 *   used to leave alone moves these even though `fresh` never stirs.
 *
 * A reader that REFUSES the corpus cannot produce a hash at all, and that is
 * the correct answer rather than a missing one: it is a deliberate format
 * break, it is stated by name, and it ends every world holding those bytes.
 *
 * ## The two-partition shape is the point
 *
 * `alone` hydrates the ledger WITHOUT the vault, so the ledger's reference into
 * the vault is a reference into a partition that is not resident. That
 * survives adoption as a bare `{ __elementId }` and must survive
 * re-serialization unchanged (`Game#adoptSubtree`, `decodeValue`).
 * A reader that resolved it to `undefined` would silently delete a live world's
 * cross-room links, and no single-partition fixture can see that.
 *
 * ## What is deliberately NOT in here
 *
 * The parent-to-child CHECKPOINT ANSWER SHAPE. That is host protocol, not
 * stored bytes: the platform's parent speaks to many child revisions at once
 * and changing that shape strands nothing durable. Folding it in would make
 * two revisions different FORMATS over a change that touched no stored byte,
 * which licenses refusing a swap that is perfectly safe. It stays in
 * `payloadHash`, where `WORLD_DURABILITY_FIXTURE` already holds it.
 *
 * Views, offers, the declaration walk, flow position, refusals, `applyCommand`,
 * `onEvent`, scheduling, budgets and the game ROOT's own `toJSON` fields are
 * all out for the same reason: none of them is a byte a partition holds. The
 * root is rebuilt by the bundle on every wake and is never a partition.
 */

/** The stored bytes of one partition, as `WorldPartitionStore` answers them. */
interface FormatFixturePartition {
  readonly parentId: number;
  readonly json: unknown;
}

/**
 * THE COMMITTED CORPUS: partitions this engine wrote once, kept forever.
 *
 * Regenerated only by `boardsmith contract --regenerate-format`, and only for
 * a deliberate format break -- regenerating it is what makes every world
 * holding the old bytes unreadable, so it is not a step in an ordinary
 * revision.
 */
interface FormatFixture {
  /**
   * The world element id key these bytes were minted under (#482). Recorded
   * WITH the corpus rather than beside it in code, because the bytes are only
   * readable with the key that wrote them -- exactly as a host stores a
   * world's key with its partitions.
   */
  readonly elementIdKey: string;
  readonly nextElementId: number;
  readonly partitions: Readonly<Record<string, FormatFixturePartition>>;
}

const FORMAT_FIXTURE_SEATS = 3;
/** The key a regenerated corpus is minted under. A fixed value, so a
 *  regeneration that changed nothing else writes the same bytes. */
const FORMAT_FIXTURE_ELEMENT_ID_KEY = '0f0e0d0c0b0a090807060504';
const FORMAT_FIXTURE_LEDGER = 'ledger';
const FORMAT_FIXTURE_VAULT = 'vault';

/** Vault first: the ledger holds a reference INTO it, so it has to exist. */
const FORMAT_FIXTURE_ORDER: readonly string[] = [FORMAT_FIXTURE_VAULT, FORMAT_FIXTURE_LEDGER];

/**
 * The fixture world, its classes, and the hook that builds its partitions.
 *
 * Defined here rather than borrowed from `src/world/village.test-helper.ts` or
 * from an example game, for the reason the other two fixtures give: a shared
 * helper is reshaped by whoever is writing tests and an example game by its
 * designer, and this hash must move for engine reasons alone.
 *
 * Every encoding `encodeValue` has a branch for is present, and
 * `assertCoversFormat` proves it rather than trusting this comment.
 */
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
    /** A player, which serializes as `__playerRef` rather than as an element. */
    owner: any = undefined;
    /** An element in ANOTHER partition, which is `__elementId` and stays one. */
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
      // Registered in the CLASS constructor: world mode has no handler re-bind
      // pass on adoption, so anything a grafted element needs must come from
      // its own class.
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
      // Zone visibility, which only `Space#toJSON` emits and only when explicit.
      strongbox.contentsHidden();
      const ingot = strongbox.create(FormatFixtureCoin, 'ingot', { denomination: 50 });
      // Explicit element visibility, which is a COPY in the bytes.
      ingot.showOnlyTo(1);
      // A shuffle reissues placeholder tokens, which only a full serialization carries (#715).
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
      // Nesting, so a subtree is more than one level.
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

/** A store that holds nothing, for the WRITE side, which reads no bytes. */
const EMPTY_FORMAT_STORE = {
  async read(): Promise<FormatFixturePartition | undefined> {
    return undefined;
  },
  forget(): void {},
};

/**
 * WRITE the fixture's partitions with today's engine, through the engine's own
 * creation path rather than by calling `toJSON` behind its back.
 *
 * The ids start at `WORLD_PARTITION_ID_FLOOR` because that is where a real
 * world's own elements start, and starting there makes the corpus independent
 * of how many seats the fixture's construction happened to spend.
 */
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

/**
 * READ the committed corpus back and write it out again.
 *
 * `names` is which partitions are made resident, and that choice is the whole
 * reason this takes an argument: hydrating the ledger alone leaves its
 * reference into the vault pointing at an element no tree holds, which is the
 * state a real world spends most of its life in.
 */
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

/**
 * Fail loudly if the fixture stopped exercising an encoding a world's bytes use.
 *
 * The same guard the view and offer fixtures carry, for the same reason: a
 * fixture that quietly narrows turns "unverified" into "verified", and the hash
 * goes on moving for other reasons while covering the dropped encoding not at
 * all. Here that would license swapping the runner under a live world across a
 * change to whatever fell out.
 */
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

/**
 * The serialization format of a world's durable partitions, as one hash.
 *
 * See the block comment above `FormatFixturePartition` for what is in it and
 * what is deliberately not.
 */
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
      // A DELIBERATE FORMAT BREAK, SAID BY NAME. There is no hash to answer
      // here: the engine cannot read bytes of its own lineage, so every world
      // holding them is unreadable and no swap can be licensed. Regenerating
      // the corpus is the acknowledgement of that, not a way around it.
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

  // The ledger alone, so its reference into the vault points at an element no
  // tree holds; then both, so the same reference resolves to a live element.
  // A reader that changed its mind about either moves this hash.
  const alone = await read([FORMAT_FIXTURE_LEDGER]);
  const both = await read(FORMAT_FIXTURE_ORDER);

  return sha256(canonicalize({ golden, fresh, alone, both }));
}

export interface ComputedFingerprints {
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
