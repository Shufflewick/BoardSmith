# The engine contract

**Who this is for:** anyone changing BoardSmith, and anyone maintaining
ShufflewickPub. It replaces the ad-hoc "tell the platform team when something
big changes" convention with a mechanism that runs on every test.

---

## The problem it solves

A published game carries its own engine. `boardsmith build` bundles the
game's rules, the engine and the platform's entry points into one CommonJS
file, `dist/rules/rules.js`, that requires nothing (see
[The server bundle](#the-server-bundle)). Until the platform runs each bundle
on the engine inside it (ShufflewickPub#945), it still supplies an engine of
its own, as follows.

The platform keeps an archive of the engines it has vendored, one per
revision, and runs each table game on the revision stamped into its manifest as
`engineRevision`. It refuses a game below its minimum revision, and one whose
revision it has no engine for. A persistent world is routed by what it needs
instead: the newest archived engine that reads its stored partitions
(`formatHash`), has the API its rules were built against (`surfaceHash`), and
is no older than the engine they were built on.

So "we changed BoardSmith" does not mean "the platform changed". A new engine
reaches the platform only when the platform **re-vendors**, and it reaches a
table game only when that game is rebuilt and republished. Two things follow:

1. **The platform lags.** An engine fix never reaches production because
   nobody re-vendored. This is how the `Deck` default stopped reporting
   draw-pile counts for months without anyone noticing.
2. **A game moves ahead of the platform.** A game built against a revision
   the platform has not vendored has no engine to run on. The revision is
   what lets the platform refuse it at upload instead of breaking at play
   time, usually as something baffling like a blank action bar.

---

## The one number, and what it means

| Number | Lives in | Bumped when | Who reads it |
|---|---|---|---|
| `revision` | `src/contract/engine-contract.json` | the platform-reachable API surface, the player-view payload, or the world serialization format changes | the platform's `vendor:check`; stamped into every manifest as `engineRevision` |
| package `version` | `package.json` | never, in practice | nobody; it is not a release channel |

`revision` is the only compatibility number. The platform routes each table
game to a runner built from the exact engine revision it was published on,
and refuses any build below its minimum revision. The JSON file is its single
source of truth; `ENGINE_REVISION` reads it rather than declaring a literal.

### A true ABI break

A change that stops an already-built `rules.js` from running is recorded like
any other revision. Its summary says so plainly: every published game must be
rebuilt. The platform answers it by raising its minimum revision to the new
one, which refuses every older build. There is no second number for this:
every revision would map to exactly one value of it, so it could say nothing
the revision does not.

---

## How a change gets noticed

Three fingerprints, all recomputed by `src/contract/engine-contract.test.ts` on
every test run:

- **`surfaceHash`** — the runtime API of the entrypoints a table or world
  runs on: `boardsmith` and `boardsmith/session`
  (supplied to game rules by the executor's `sandboxedRequire`, and imported
  by the games worker to host a session), and `boardsmith/persistence` and
  `boardsmith/world` (imported directly by the games worker). These, with
  `boardsmith/realtime/protocol` (see `payloadHash`), are
  `PLATFORM_ENTRYPOINTS`, every entrypoint the platform imports. For each export
  it records the name and, each with its kind: for a class or function, its prototype methods and
  accessors, statics, instance fields and symbol-keyed members such as
  `[Symbol.iterator]`, inherited ones included; for a plain object or an enum,
  its own keys (`ErrorCode.NOT_YOUR_TURN`) (#575).
  Instance fields exist only once a class is constructed, so they are read
  from the entrypoint's TypeScript source. Catches added, removed and renamed
  API, and a member that changed kind (a method turned into a getter, a field
  moved onto the class). What it does not see is listed under "The known
  limit" below.

  ShufflewickPub routes a persistent world only to a runner declaring the same
  `surfaceHash` as the revision its bundle was built on (ShufflewickPub #599),
  so anything this hash cannot see can put a world on a runner without a
  member its rules call.
- **`payloadHash`** — what a fixed fixture in `src/contract/fingerprint.ts`
  ships to clients, on **both backends**. Catches semantic changes that leave
  the API identical but alter what a player receives.

  On the TABLE side it is a canonical per-player view: a default `Deck`, an
  owner-visible hand, an explicitly count-only pile and an explicitly hidden
  pile, because those are the shapes whose defaults have actually bitten us —
  plus the serialized flow position the platform stores and restores, the cut
  of the flow state the spectator and each seat are sent (#968), and the
  seeded generator's stored `randomState` and the next draws it gives (#483).
  The platform keeps that state with every game, so a generator that wrote it
  differently, or drew differently from it, changes what a stored game deals.

  On the WORLD side it is **one seat's projected view** of a five-seat village
  whose declaration names a subset of its partitions, with one resident
  partition it does not name and a holding that references its owner. A world
  view is pruned twice — to the partitions the seat declared, and to the seat's
  own player — and those prunes decide what every watcher of every world
  receives. Before BoardSmith #181 no fixture projected a world view at all, so
  a change to that minted no revision.

  What the world side does NOT cover is everything a world *does* rather than
  shows: the fixture registers no actions, so dispatch, event routing, the
  dirty set, scheduling and refusals move neither hash. The world *wire*'s
  shape — including an event's narration `text`/`type` — is covered by
  `WORLD_WIRE_FIXTURE`, but as a hand-written literal rather than something the
  engine produced.

  On the REAL-TIME side it is the message format a platform relay shares with
  the client runtime (`boardsmith/realtime/protocol`, see
  [realtime-games.md](./realtime-games.md)): its exports, described as
  `surfaceHash` describes an entrypoint, plus `REALTIME_PROTOCOL_VERSION`, its
  speed and delay limits, and one message of each kind read back through the
  parser that receives it. It lives here rather than in `surfaceHash` because
  the platform routes a world to a runner by `surfaceHash`, and a world runner
  never loads the relay's protocol (#1865, #1914). A change to the message
  fields also needs a new `REALTIME_PROTOCOL_VERSION`, which is what a
  published bundle and a running relay compare; the fingerprint only tells the
  platform to re-vendor.
- **`formatHash`** — the stored form of a **world's durable partitions**: a
  round trip over `src/contract/format-fixture.json`, a committed corpus of
  partition bytes this engine once wrote. The hash covers the corpus, what the
  engine writes today, and what it writes after *reading the corpus back* —
  once with a single partition resident and once with both, so a reference into
  a partition that is not resident is exercised.

  It is deliberately a round trip and not a hash of an output. The one format
  break already in ShufflewickPub's world archive was **reader-only**: the
  `WORLD_PARTITION_ID_FLOOR` check entered `adoptSubtree` in r46, no byte
  changed, and every world written before it stopped being adoptable. A
  writer-side hash calls r44 and r46 the same format and licenses exactly the
  swap that corrupts the world.

  This is the fingerprint a **live world's durability** turns on. Two revisions
  declaring the same `formatHash` can be swapped under a running world;
  ShufflewickPub reads it to decide which archived runner a world gets, instead
  of pinning the world to its launch engine for life (ShufflewickPub #390).

  What it does NOT cover: the parent-to-child checkpoint answer *shape*, views,
  offers, flow position, refusals, `applyCommand`, `onEvent`, scheduling and
  the game root's own `toJSON` fields. None of those is a byte a partition
  holds, and a format hash that moved for them would refuse runner swaps that
  are safe.

  An engine that can no longer read the corpus **cannot produce this hash at
  all**, and says so by name. That is a deliberate format break: it ends every
  live world holding the old bytes, there is no migration because nothing can
  read them, and `boardsmith contract --regenerate-format` is how someone
  accepts that cost rather than a way around it.

If any of the three moves and the contract was not updated, the test fails with
the command to run. **That is the whole enforcement story** — you cannot land a
platform-visible engine change without either recording it or deleting a test.

### The known limit

`surfaceHash` sees member **names and kinds** only, never types, values or
signatures. That is a choice, not an oversight: types are erased from
`rules.js`, so no compiled bundle can depend on one at runtime. Hashing types
would mint a new surface for every type refinement, and on the platform each new
surface keeps an older world runner alive for every world built before it.

The cost is that a type change a running game can feel is caught only when it
also changes a payload. Some do, and `payloadHash` sees them. **Input shapes
carried only by types do not:** renaming an option key in
`actionStep({ actions })` or in `eachPlayer({ filter })`, or adding a parameter to a
method, changes what a game must pass and moves neither hash. Changing an
exported **type** (adding an optional field to `PlayerStateView`, say) is the
same. Those changes are a judgement call. If you make one, extend the fixture
so the change becomes visible and update the contract; if no fixture can show
it, record it with `--adopt`.

One such change is not a judgement call: making the engine **refuse** an option
key an earlier revision accepted (r554's `timeLimitMs`, #1843). Rules built on
that earlier revision break on the new one, so the platform must not route them
there. Retire the key in `RETIRED_OPTIONS`
(`src/engine/flow/retired-options.ts`) and have the builder refuse it with
`refuseRetiredOptions`; the surface names every retired key, so it moves.

The surface also opens values only one level deep: a class's or function's
members and a plain object's or enum's own keys. Any other exported value (an
array, a class instance, a `Map`) is its name only, a plain object's nested keys
are not described, and ECMAScript `#private` members are left out because
nothing outside the class can reach them.

This limit is stated rather than hidden because a fingerprint people
over-trust is worse than one they understand.

---

## Protocol: changing BoardSmith

1. Make your change.
2. Run `boardsmith test` (or `boardsmith contract` on its own for just this check).
3. If `engine contract` fails, that is the system working. Record the change:

   ```
   boardsmith contract --update --summary "Deck defaults to count-only; draw piles report size again"
   ```

   `--summary` is required. It is the text the platform maintainer reads when
   deciding whether to re-vendor, so write it for them, not for yourself.
   For a true ABI break, say in the summary that every published game must be
   rebuilt (see "A true ABI break" above).
4. Commit `src/contract/engine-contract.json` with your change.

The command refuses to bump when nothing actually moved, so revisions stay
meaningful.

### When nothing moved and the platform still has to run it

A performance fix alters no surface, no payload and no stored byte, so no
fingerprint can see it — and the platform archives each engine BUILD under its
revision number and refuses to overwrite one, because a revision must identify
exactly one engine. A build with no number of its own therefore cannot reach a
live world at all.

`--adopt` records a revision for exactly that: a change the platform must
archive and run, that nothing here can detect.

```
boardsmith contract --update --adopt --summary "<why the platform must run this build>"
```

It is refused when the contract DID move, so "the platform must adopt this"
cannot become the sentence every revision carries.

### Every change to a packed file mints a revision

The platform refuses to vendor a BoardSmith `main` that packs different files
under the revision it already holds (ShufflewickPub #532), so a merge that
changes any file `npm pack` ships (a UI component, the CLI, a shipped doc) and
mints no revision blocks the platform until a later merge mints one (#1534).
`agent-policy verify` and every merge run
`boardsmith contract --minted-since <where the branch left main>`, which fails
naming each such file. Record the change with `--update`, or with
`--update --adopt` when no fingerprint moved.

## The server bundle

`dist/rules/rules.js` is minified CommonJS with `keepNames` on, because a
snapshot names each element by its class's `name`. It always runs in
production mode. A host evaluates it with `module`, `exports` and a `require`
that refuses every module, and calls what it exports:

| Backend | Exports |
|---|---|
| table | `gameDefinition`; `execute(request)`, which runs one op and answers every failure as a result (a game's refusal keeps the engine's category and code, a throw is an `executor` failure, and source paths are scrubbed from messages); `executeOp`, `parseExecutorOp` and `searchBotPosition` |
| world | `gameDefinition`; `worldChild({ budgets })`, which returns the child a host calls once per op. It holds the live world between calls, answers a refusal with its code rather than throwing, and reports what the world declares (presence, referral, vacate, ordering, and each action as data) for the host to check |

The request and answer shapes are `TableRequest`, `TableResult`,
`WorldChildRequest` and `WorldChildAnswer` in `src/server/`, and they are part
of the platform protocol below. `boardsmith validate` builds this same bundle,
loads it the way the platform does, and checks a table bundle against the
executor's 2 MiB limit on its JSON-encoded size.

## The platform protocol version

`PLATFORM_PROTOCOL_VERSION` moves only when what crosses the wire between a
game's bundle and the platform changes, unlike `revision`, which moves on
every packed change (Shufflewick/ShufflewickPub#945). `boardsmith build`
stamps it into a table or world manifest as `platformProtocol`; a real-time
manifest carries none, since a real-time page speaks
`REALTIME_PROTOCOL_VERSION`.

The shapes it covers are the fields of `PlatformProtocol` in
`src/contract/protocol-fingerprint.ts`: the executor ops and their parser, op
results and the state envelope, the top level of a player or spectator view,
the view patch, the persistence commit, the world engine surface, commands,
results and refusal codes, the table and world pages' postMessage wire to
the host, and the server bundle's entry points. The
fingerprint reads their types, so a CLI, UI or engine-behaviour change leaves
it alone. A snapshot and a bot's search position stay opaque: the platform
carries them without reading inside.

`src/contract/platform-protocol.json` records each version and its
fingerprint, and a recorded version never changes. `boardsmith contract
--minted-since`, a step of verify, fails when the fingerprint moved without a
new version, or when a change rewrites one. Record a new version with:

```bash
boardsmith contract --bump-protocol --summary "<what changed on the wire>"
```

The record is a packed file, so a bump also mints an engine revision
(`--update`). A new shape that crosses the wire goes into `PlatformProtocol`
as a field, which moves the fingerprint and so needs a version of its own.
The table page's messages are in `src/ui/tableProtocol.ts`; the `dev-*`
messages only `boardsmith dev` sends are left out.

## Protocol: updating the platform

On ShufflewickPub:

```
npm run vendor:check       # is our vendored engine behind? what changed?
npm run vendor:boardsmith  # re-pack, install, verify, archive
```

`vendor:boardsmith` refuses a BoardSmith checkout that is dirty or whose
contract is out of date, installs one tarball into both workspaces, checks the
installed contract is the checkout's, and snapshots the engine into the
platform's archive under its revision.

`vendor:check` compares the installed engine's contract against BoardSmith's
current one and prints every intervening revision summary, so the decision is
made from a changelog rather than a hash. Its main answers:

- **in sync**: nothing to do.
- **behind**: re-vendor when convenient; new uploads stay capped at the older
  engine until you do.
- **same revision, different engine**: BoardSmith changed without minting a
  revision, or its contract history was rewritten. Fix BoardSmith first.

No script can tell from a summary that games must be rebuilt. The person
reading the summaries does. When one says every published game must be
rebuilt, re-vendor, raise the platform's minimum revision to that revision, and
rebuild and republish every game; older published bundles are refused.

See `docs/BOARDSMITH-VENDORING.md` in the ShufflewickPub repo for the full
platform-side runbook.

## Protocol: publishing a game

`boardsmith build` stamps `engineRevision` into the manifest automatically —
game authors never set it, and a hand-edited value in `boardsmith.json` is
overwritten rather than merged.

A world manifest also carries `world.formatHash`: the `formatHash` of the
engine that built it, which is the engine inside its `rules.js`. A world's
stored partitions are in that format, so the platform records it when a world
launches and refuses to load or upgrade the world on a bundle that declares a
different one. It lives in the manifest, not on the wire, so the platform can
check it without loading the bundle, and it does not move
`PLATFORM_PROTOCOL_VERSION`. It is a declaration from a conforming build, not
a guarantee: a publisher who hand-edits it endangers only their own world's
data. A table manifest has none. A world manifest without it was built before
the field existed; the platform refuses it and asks for a rebuild, since it
cannot tell what format that bundle reads.

The games worker rejects an upload whose `engineRevision` is below the
platform's minimum revision, **exceeds** the revision it vendored, or names a
revision the executor has no archived engine for. Being older is not a reason
to refuse: an older game keeps running on its own archived engine until the
platform raises its minimum above it. A game built on a *newer* engine has no
engine to run on; that rejection names both revisions and says to re-vendor.

So the ordering rule is simply: **re-vendor the platform before publishing
games built against a newer BoardSmith.**
