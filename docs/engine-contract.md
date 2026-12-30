# The engine contract

**Who this is for:** anyone changing BoardSmith, and anyone maintaining
ShufflewickPub. It says what a game's bundle and the platform must agree on,
and how BoardSmith keeps a record of it.

---

## A game carries its own engine

`boardsmith build` bundles a table game's or world's rules and the engine
into one CommonJS file, `dist/rules.js`, that requires nothing (see
[The rules bundle](#the-rules-bundle)). A real-time game has no rules bundle:
its page runs the game. The platform runs each
bundle on the engine inside it and keeps no engine of its own for a game to
run on (ShufflewickPub#945). So a BoardSmith change reaches a published game
only when its publisher rebuilds and republishes it, and a change to the
engine alone needs nothing from the platform.

What the two sides must still agree on is recorded in `src/contract/`:

| Record | Lives in | Moves when | Who reads it |
|---|---|---|---|
| rules wire version | `src/contract/rules-wire.json` | a member is added to `RulesWire` (`src/stepped/wire.ts`), what a rules bundle built from `@boardsmith/engine/stepped` exports; a member recorded at version 16 or later never changes or goes | stamped into that bundle's manifest as `rulesWire`; a host built for a version runs every bundle of that version or later |
| real-time protocol fingerprint | `src/contract/realtime-protocol.json` | a message, parser or shared constant of `@boardsmith/engine/realtime/protocol` changes, which needs a new `REALTIME_PROTOCOL_VERSION` | stamped into a real-time manifest as `realtimeProtocol`; a real-time page and its relay each refuse a message for another version |
| page format fingerprint | `src/contract/page-format.json` | a message, reader or constant of `src/ui/host/format.ts` changes, which needs a new `PAGE_FORMAT_VERSION` | stamped into every manifest as `pageFormat`, with the oldest version the page reads; a host runs a page when each reads what the other sends |
| `revision` | `src/contract/engine-contract.json` | someone records one with `--update` | information only (see [The engine revision](#the-engine-revision)) |

`boardsmith contract` checks the first three against the engine, and
every change to BoardSmith runs it before and at its merge as
`boardsmith contract --since <where the branch left main>`. A change to the
CLI, the docs or the rest of the UI moves none of them, so it needs no contract
step.

---

## The rules wire version

A game written with `@boardsmith/engine/stepped` builds to a `rules.js` that exports
`RulesWire` (`src/stepped/wire.ts`): one member for each operation, each a pure
function over JSON state but `about`, which never changes while a game runs. The
host owns sessions, storage, views, the log, the clock and running the work, and
each call crosses into the sandbox that holds the rules, so the wire answers
with everything the host needs next in as few calls as it can.

| Member | What it does |
|---|---|
| `about` | the schema, with who sees each part, and the move a referred seat founds a world with |
| `setup` | starts a table, from its options, each seat's options and what the last sitting carried |
| `play`, `undo`, `expire`, `finish` | make one change to a table: a move, a move taken back, the idle move of every seat a time limit ran out on, or the result of the work it waits on |
| `derived` | the derived values of every audience, from the views the host built |
| `nextPick` | the next pick of a move being made |
| `advance` | one unit of the work a table waits on |
| `bot` | a bot's move, from its seat's view alone, so a browser can run it |
| `worldSetup` | starts a world |
| `worldMove`, `worldWake`, `worldPresence`, `worldJoin`, `worldGrant` | make one change to a world, from the partitions the host loaded, or name the ones to load first |
| `worldSeat` | one seat's moves and derived values, from the partitions it sees and the views the host built |
| `worldNextPick` | the next pick of a move being made in a world, or the partitions to load first |

**A table move costs two calls.** The change answers with its `changes`, for the
host to apply to the state it keeps, the undo `rows` to keep in place of the ones
it sent, what it told the seats, and the whole position: each seat's `offers`, the
`timer` it is under, the `work` it waits on, the seats that may take a move back
(`undoable`), and once it ends its `ending` and what a campaign `carried`. The
host then builds each audience's view and calls `derived` once for all of them.

**A world move costs one call for each player it touches**, beside the change
itself: `worldSeat`, for each seat being watched that sees a partition the change
wrote.

**First picks come with the moves.** A seat's `offers` hold its `step`, its
`moves`, and by move the `first` pick of each it may make: `null` for a move that
takes none, ready to play. A move left out of `first` is asked for with `nextPick`
when the player starts it: in a world, one whose first pick reads a partition the
seat does not see, and anywhere, one whose first pick fails, so a mistake in one
move never stops another. Whose turn it is comes from `moves` alone, where a move
no seat is waited on for is `optional`: a seat's `step` goes up when its `moves`
change, never when only `first` does, so a turn's time runs on.

A run that ends a world sets `ended` in its state and leaves no wakes. The host
stores `ended` with the engine's other fields and hands it back, so the rules
refuse every later run and offer no move.

Version 16 is the first: it replaced fifteen versions that each added members
beside the ones they superseded, and `parseSteppedManifest` refuses a bundle built
for one of those. From 16 the wire only grows. `src/contract/rules-wire.json`
records, for each version, a fingerprint of every member. It also holds
`carryMaxPartBytes`, the most bytes each part of a campaign's carried value may
hold, so host and engine read one number. `boardsmith contract` fails when a
recorded member changed or is gone, since a host built for that version calls it,
and when a member was added without recording a version. To change a member, add
one with a new name; then record the next version with:

```bash
boardsmith contract --record-rules-wire
```

---

## The real-time protocol version

`REALTIME_PROTOCOL_VERSION` in `src/realtime/protocol.ts` names the format of
the messages a real-time page and its relay exchange (see
[realtime-games.md](./realtime-games.md)). The platform's relay imports
`@boardsmith/engine/realtime/protocol` from its host library, so a page and a relay
built with different BoardSmith copies can both claim one version. They must
then read every message alike. `boardsmith build` stamps it into a real-time
manifest as `realtimeProtocol`, so a host can refuse at upload a bundle whose
page its relay does not speak, rather than when play starts.

It is a number of its own, so a real-time wire change never moves the rules
wire version, nor the other way round. A table or world manifest carries no
`realtimeProtocol`, and a real-time bundle built before BoardSmith stamped it
carries none either.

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

## The page format version

`PAGE_FORMAT_VERSION` in `src/ui/host/format.ts` names the format of the messages
a game's page and the page that frames it exchange, whatever kind of game it is
(see [The host frame](./ui.md#the-host-frame)). Both sides import the types and
the readers from `@boardsmith/engine/host`. `boardsmith build` stamps the version
its page sends and the oldest it reads into every manifest as `pageFormat`, and
`pageFormatProblem` tells a host whether each side reads the other.

The format grows by adding: a new message or a new optional field raises
`PAGE_FORMAT_VERSION`, and an older reader passes over both. Any other change also
raises `FIRST_PAGE_FORMAT` to the new version, so a host refuses at upload a page
that would misread it, or that it would misread.

`src/contract/page-format.json` records a fingerprint for each version. It covers
the fields of every message type, the module's constants, and whether each reader
takes, refuses or passes over each example in `src/contract/page-examples.ts`
with one value at a time changed; the wording of a refusal is left out. The check
works as the real-time protocol's does. After a change, raise the version, add an
example of what is new, and record it with:

```bash
boardsmith contract --record-page-format
```

---

## The engine revision

`ENGINE_REVISION` is information only: nothing on the platform runs a game on
a particular revision. It is read in three places:

- `boardsmith build` stamps it into every manifest as `engineRevision`. It
  moves on releases that leave every wire alone, so a host gates a bundle on
  `rulesWire`, `realtimeProtocol` or `pageFormat`, never on this.
- A chunk's `Verified Against` block records it (`npx --no-install boardsmith-pipeline chunk-check`).
- `boardsmith validate`, when a game's code stops compiling after a BoardSmith
  change, shows the summaries of the revisions recorded since the game was last
  built that name what the failing code uses.

A merge does not have to mint one. Record a revision when a change is worth
telling game authors about, such as an API they call that changed, so
`boardsmith validate` can point them at it:

```bash
boardsmith contract --update --summary "wake takes every, so a world can repeat a wake"
```

`--summary` is required, and a summary that names the changed API is the one
`boardsmith validate` can match. Commit `src/contract/engine-contract.json`
with your change.

---

## The rules bundle

`dist/rules.js` is CommonJS and always runs in production mode. A host
evaluates it with `module`, `exports` and a `require` that refuses every
module, and calls the `RulesWire` members it exports (see
[The rules wire version](#the-rules-wire-version)). It may keep no state at
module level, since a host loads it once and plays every table of the game
with it. `boardsmith validate` builds this same bundle and checks it against
the executor's limit on its JSON-encoded size.

---

## Publishing a game

`boardsmith build` stamps `engineRevision` and `pageFormat`, and `rulesWire` for a
table or world or `realtimeProtocol` for a real-time game, into the manifest. Game
authors never set them, and `boardsmith.json` refuses them. Each is a declaration from a conforming build,
not a guarantee: a publisher who hand-edits one endangers only their own game.

The platform refuses an upload built for a rules wire, real-time protocol or page
format version it does not speak.

The platform installs BoardSmith once, as a host library, to host tables and
read the wire. ShufflewickPub's `docs/BOARDSMITH-HOST-LIBRARY.md` says how and
when it moves.
