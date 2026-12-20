# The engine contract

**Who this is for:** anyone changing BoardSmith, and anyone maintaining
ShufflewickPub. It says what a game's bundle and the platform must agree on,
and how BoardSmith keeps a record of it.

---

## A game carries its own engine

`boardsmith build` bundles the game's rules, the engine and the platform's
entry points into one CommonJS file, `dist/rules/rules.js`, that requires
nothing (see [The server bundle](#the-server-bundle)). The platform runs each
bundle on the engine inside it and keeps no engine of its own for a game to
run on (ShufflewickPub#945). So a BoardSmith change reaches a published game
only when its publisher rebuilds and republishes it, and a change to the
engine alone needs nothing from the platform.

What the two sides must still agree on is recorded in `src/contract/`:

| Record | Lives in | Moves when | Who reads it |
|---|---|---|---|
| platform protocol version | `src/contract/platform-protocol.json` | a shape that crosses the wire between a bundle and the platform changes | stamped into a table or world manifest as `platformProtocol`; the platform refuses a bundle built for another one |
| rules wire version | `src/contract/rules-wire.json` | a member is added to `RulesWire` (`src/next/wire.ts`), what a rules bundle built from `boardsmith/next` exports; a recorded member never changes or goes | stamped into that bundle's manifest as `rulesWire`; a host built for a version runs every bundle of that version or later |
| real-time protocol fingerprint | `src/contract/realtime-protocol.json` | a message, parser or shared constant of `boardsmith/realtime/protocol` changes, which needs a new `REALTIME_PROTOCOL_VERSION` | stamped into a real-time manifest as `realtimeProtocol`; a real-time page and its relay each refuse a message for another version |
| `formatHash` | `src/contract/engine-contract.json` | the engine reads or writes a world's stored partitions differently | stamped into a world manifest as `world.formatHash`; the platform moves a world only onto a bundle declaring its format |
| `revision` | `src/contract/engine-contract.json` | someone records one with `--update`, which a `formatHash` change requires | information only (see [The engine revision](#the-engine-revision)) |

`boardsmith contract` checks the first four against the engine, and
`agent-policy verify` and every merge run it as
`boardsmith contract --since <where the branch left main>`. A change to the
CLI, the docs or the UI moves none of them, so it needs no contract step.

---

## The platform protocol version

`PLATFORM_PROTOCOL_VERSION` moves only when what crosses the wire between a
game's bundle and the platform changes. `boardsmith build` stamps it into a
table or world manifest as `platformProtocol`; a real-time manifest carries
none, since a real-time page speaks `REALTIME_PROTOCOL_VERSION` and its
manifest says so in `realtimeProtocol` (see
[The real-time protocol version](#the-real-time-protocol-version)).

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
fingerprint, and a recorded version never changes. `boardsmith contract`
fails when the fingerprint moved without a new version, and with `--since`
also when a change rewrites or drops a recorded one. Record a new version with:

```bash
boardsmith contract --bump-protocol --summary "<what changed on the wire>"
```

The summary is for the platform team: it is what they read to decide what the
platform must change to speak the new version. A new shape that crosses the
wire goes into `PlatformProtocol` as a field, which moves the fingerprint and
so needs a version of its own. The table page's messages are in
`src/ui/tableProtocol.ts`; the `dev-*` messages only `boardsmith dev` sends
are left out.

---

## The rules wire version

A game written with `boardsmith/next` builds to a `rules.js` that exports
`RulesWire` (`src/next/wire.ts`): the schema with who sees each part, and pure
functions over JSON state (set up, the legal moves, the next pick, play, undo,
derived values, and from version 2 the time limit and work the game waits on,
one unit of that work, its result and a timed-out seat's idle move, from
version 3 a bot's move, from version 4 a persistent world's moves, next
pick and play over only the partitions the host loaded, from version 5
who won a game that has ended, from version 6 a world move stamped with
the time the host gives it and a wake the host stored, each returning the
wakes it set and took back, from version 7 a world's handler for a seat
that arrives, departs or leaves, returning the same, from version 8 a
campaign's setup from what the last sitting carried and what an ended game
carries to the next, and from version 9 world moves, wakes and presence
handlers whose wakes may repeat: each set wake carries its `every`, and a
wake runs from its stored row and the time the host runs the clock to, so a
repeating wake woken late runs once. Versions 6 to 8's members refuse a
repeating wake, which their hosts would run only once). The host
owns sessions, views, undo rows, the log, storage, the clock and running the
work, so the wire stays small.

It only grows. `src/contract/rules-wire.json` records, for each version, a
fingerprint of every member. It also holds `carryMaxPartBytes`, the most bytes each
part of a campaign's carried value may hold, so host and engine read one
number. `boardsmith contract` fails when a recorded member
changed or is gone, since a host built for that version calls it, and when a
member was added without recording a version. To change a member, add one
with a new name; then record the next version with:

```bash
boardsmith contract --record-rules-wire
```

---

## The real-time protocol version

`REALTIME_PROTOCOL_VERSION` in `src/realtime/protocol.ts` names the format of
the messages a real-time page, its relay and its host exchange (see
[realtime-games.md](./realtime-games.md)). The platform's relay imports
`boardsmith/realtime/protocol` from its host library, so a page and a relay
built with different BoardSmith copies can both claim one version. They must
then read every message alike. `boardsmith build` stamps it into a real-time
manifest as `realtimeProtocol`, so a host can refuse at upload a bundle whose
page its relay does not speak, rather than when play starts.

It is a number of its own, not part of the platform protocol, so a real-time
wire change never moves the table and world version, nor the other way round.
A table or world manifest carries no `realtimeProtocol`, and a real-time
bundle built before BoardSmith stamped it carries none either.

`src/contract/realtime-protocol.json` records a fingerprint for each version.
It covers the fields of `RealtimeProtocol` in
`src/contract/realtime-fingerprint.ts`, every constant the module exports,
the checksum of a few fixed states, and whether each parser takes, refuses or
passes over a list of messages at the edges of what it accepts. A type cannot
show what a parser accepts, so those cases pin it; the wording of a refusal is
left out. `boardsmith contract` fails when the fingerprint differs from the one
recorded for the current version, and with `--since` also when a change
rewrites or drops a recorded one. After a wire change, raise
`REALTIME_PROTOCOL_VERSION` and record the new version with:

```bash
boardsmith contract --record-realtime
```

Adding or editing a parser case changes the fingerprint too, so do it in the
change that raises the version.

---

## The world storage format

`formatHash` is the stored form of a **world's durable partitions**: a round
trip over `src/contract/format-fixture.json`, a committed corpus of partition
bytes this engine once wrote. The hash covers the corpus, what the engine
writes today, and what it writes after *reading the corpus back*, once with a
single partition resident and once with both, so a reference into a partition
that is not resident is exercised.

It is deliberately a round trip and not a hash of an output. One format break
in ShufflewickPub's history was **reader-only**: the
`WORLD_PARTITION_ID_FLOOR` check entered `adoptSubtree` in r46, no byte
changed, and every world written before it stopped being adoptable. A
writer-side hash calls r44 and r46 the same format and allows exactly the move
that corrupts the world.

A world manifest carries it as `world.formatHash`: the format of the engine
inside its `rules.js`. A world's stored partitions are in that format, so the
platform records it when a world launches and refuses to load or upgrade the
world on a bundle that declares a different one. It lives in the manifest, not
on the wire, so the platform can check it without loading the bundle, and it
does not move `PLATFORM_PROTOCOL_VERSION`. A table manifest has none.

What it does NOT cover: the parent-to-child checkpoint answer *shape*, views,
offers, flow position, refusals, `applyCommand`, `onEvent`, scheduling and
the game root's own `toJSON` fields. None of those is a byte a partition
holds, and a format hash that moved for them would refuse upgrades that are
safe.

An engine that can no longer read the corpus **cannot produce this hash at
all**, and says so by name. That is a deliberate format break: a world holding
the old bytes cannot move onto a bundle built with the new engine, because
nothing in it can read them. `boardsmith contract --regenerate-format` is how
someone accepts that cost rather than a way around it. Then record the new
format:

```bash
boardsmith contract --update --summary "<what stored bytes now look like>"
```

`src/contract/engine-contract.test.ts` checks the hash against the record on
every test run, and `boardsmith contract` checks it in verify.

---

## The engine revision

`ENGINE_REVISION` is information only: nothing on the platform runs a game on
a particular revision. It is read in three places:

- `boardsmith build` stamps it into every manifest as `engineRevision`. It
  moves on releases that leave every wire alone, so a host gates a bundle on
  `platformProtocol` or `realtimeProtocol`, never on this.
- A chunk's `Verified Against` block records it (`npx --no-install boardsmith-pipeline chunk-check`).
- `boardsmith validate`, when a game's code stops compiling after a BoardSmith
  change, shows the summaries of the revisions recorded since the game was last
  built that name what the failing code uses.

A merge does not have to mint one. Record a revision when a change is worth
telling game authors about, such as an API they call that changed, so
`boardsmith validate` can point them at it:

```bash
boardsmith contract --update --summary "walkDeclaration takes a fourth reader and returns WorldWalkAnswers"
```

`--summary` is required, and a summary that names the changed API is the one
`boardsmith validate` can match. `--update` records the current `formatHash`
with the revision, so it is also how a format change is recorded. Commit
`src/contract/engine-contract.json` with your change.

---

## The server bundle

`dist/rules/rules.js` is minified CommonJS. Every named class keeps the name
its source gives it, because a snapshot names each element by its class's
`name`; functions do not keep theirs (#2018). It always runs in
production mode. A host evaluates it with `module`, `exports` and a `require`
that refuses every module, and calls what it exports:

| Backend | Exports |
|---|---|
| table | `gameDefinition`; `execute(request)`, which runs one op and answers every failure as a result (a game's refusal keeps the engine's category and code, a throw is an `executor` failure, and source paths are scrubbed from messages); `executeOp`, `parseExecutorOp`, `searchBotPosition`, and `buildExternalReport(gameDefinition, work)`, which builds a seat's report for pending external work in a browser Worker |
| world | `gameDefinition`; `worldChild({ budgets })`, which returns the child a host calls once per op. It holds the live world between calls, answers a refusal with its code rather than throwing, and reports what the world declares (presence, referral, vacate, ordering, and each action as data) for the host to check |

The request and answer shapes are `TableRequest`, `TableResult`,
`WorldChildRequest` and `WorldChildAnswer` in `src/server/`, and they are part
of the platform protocol above. `boardsmith validate` builds this same bundle,
loads it the way the platform does, and checks a table bundle against the
executor's 2 MiB limit on its JSON-encoded size.

---

## Publishing a game

`boardsmith build` stamps `engineRevision`, `platformProtocol` for a table
or world or `realtimeProtocol` for a real-time game, and, for a world,
`world.formatHash` into the manifest. Game authors never set them, and
`boardsmith.json` refuses an `engineRevision`, a `platformProtocol` or a
`realtimeProtocol` of its own. Each is a declaration
from a conforming build, not a guarantee: a publisher who hand-edits one
endangers only their own game.

The platform refuses an upload built for a platform protocol it does not
speak, and a world bundle with no `world.formatHash`,
since it cannot tell what format that bundle reads. A game built with a
BoardSmith whose protocol the platform has not adopted yet is refused until it
does.

The platform installs BoardSmith once, as a host library pinned to a protocol
version, to host tables and read the wire. ShufflewickPub's
`docs/BOARDSMITH-HOST-LIBRARY.md` says how and when it moves.
