# The engine contract

**Who this is for:** anyone changing BoardSmith, and anyone maintaining
ShufflewickPub. It says what a game's bundle and the platform must agree on,
and how BoardSmith keeps a record of it.

---

## A game carries its own engine

`boardsmith build` bundles a table game's or world's rules and the engine
into one CommonJS file, `dist/rules/rules.js`, that requires nothing (see
[The rules bundle](#the-rules-bundle)). A real-time game has no rules bundle:
its page runs the game. The platform runs each
bundle on the engine inside it and keeps no engine of its own for a game to
run on (ShufflewickPub#945). So a BoardSmith change reaches a published game
only when its publisher rebuilds and republishes it, and a change to the
engine alone needs nothing from the platform.

What the two sides must still agree on is recorded in `src/contract/`:

| Record | Lives in | Moves when | Who reads it |
|---|---|---|---|
| rules wire version | `src/contract/rules-wire.json` | a member is added to `RulesWire` (`src/stepped/wire.ts`), what a rules bundle built from `boardsmith/stepped` exports; a recorded member never changes or goes | stamped into that bundle's manifest as `rulesWire`; a host built for a version runs every bundle of that version or later |
| real-time protocol fingerprint | `src/contract/realtime-protocol.json` | a message, parser or shared constant of `boardsmith/realtime/protocol` changes, which needs a new `REALTIME_PROTOCOL_VERSION` | stamped into a real-time manifest as `realtimeProtocol`; a real-time page and its relay each refuse a message for another version |
| `revision` | `src/contract/engine-contract.json` | someone records one with `--update` | information only (see [The engine revision](#the-engine-revision)) |

`boardsmith contract` checks the first two against the engine, and
`agent-policy verify` and every merge run it as
`boardsmith contract --since <where the branch left main>`. A change to the
CLI, the docs or the UI moves none of them, so it needs no contract step.

---

## The rules wire version

A game written with `boardsmith/stepped` builds to a `rules.js` that exports
`RulesWire` (`src/stepped/wire.ts`): the schema with who sees each part, and pure
functions over JSON state (set up, the legal moves, the next pick, play, undo,
derived values, and from version 2 the time limit and work the game waits on,
one unit of that work, its result and a timed-out seat's idle move, from
version 3 a bot's move, from version 4 a persistent world's moves, next
pick and play over only the partitions the host loaded, from version 5
who won a game that has ended (read from the state's `ending`, which the
rules' `end` sets and which also holds any scores; the host stores it with the
engine's other fields and hands it back), from version 6 a world move stamped with
the time the host gives it and a wake the host stored, each returning the
wakes it set and took back, from version 7 a world's handler for a seat
that arrives, departs or leaves, returning the same, from version 8 a
campaign's setup from what the last sitting carried and what an ended game
carries to the next, and from version 9 world moves, wakes and presence
handlers whose wakes may repeat: each set wake carries its `every`, and a
wake runs from its stored row and the time the host runs the clock to, so a
repeating wake woken late runs once, and from version 10 world moves, wakes
and presence handlers that may end the world: the state they return then has
`ended` and the run sets no wake. The host stores `ended` with the engine's
other fields and hands it back, so the rules refuse every later move, wake
and presence change and offer no move, and it drops every wake it holds.
From version 11 a world takes referrals: `founding` names the move a
referred seat founds with, `worldJoin` runs the world's handler for a seat
the host gives a referred player, and `worldGrant` its handler for each
referral grant. From version 12 `optional` names the moves no seat is
waited on for: a host asks a bot to move only for a seat with an open move
not named there. From version 13 `setupSeated` starts a table with the seat
options each seat picked, beside the table's options and what a campaign
carried; `setup` and `setupCarried` deal every seat its defaults, and
`parseSteppedManifest` refuses `seatOptions` or a `seat` option on a manifest
below version 13. From version 14 `nextPickInitial` and
`worldNextPickInitial` give a number pick's `initial`, the value its field
opens on; `nextPick` and `worldNextPick` leave it out. From version 15
`nextPickReasons` and `worldNextPickReasons` also list a choose pick's
`unavailable` options, each with its reason and its place (`at`) among the
options; the members before leave them out, and `options` never holds them. Versions 6 to 8's members refuse a
repeating wake, which their hosts would run only once, and versions 4 to 9's
refuse a run that ends the world, which their hosts would never learn). The host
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

## The engine revision

`ENGINE_REVISION` is information only: nothing on the platform runs a game on
a particular revision. It is read in three places:

- `boardsmith build` stamps it into every manifest as `engineRevision`. It
  moves on releases that leave every wire alone, so a host gates a bundle on
  `rulesWire` or `realtimeProtocol`, never on this.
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

`dist/rules/rules.js` is CommonJS and always runs in production mode. A host
evaluates it with `module`, `exports` and a `require` that refuses every
module, and calls the `RulesWire` members it exports (see
[The rules wire version](#the-rules-wire-version)). It may keep no state at
module level, since a host loads it once and plays every table of the game
with it. `boardsmith validate` builds this same bundle and checks it against
the executor's limit on its JSON-encoded size.

---

## Publishing a game

`boardsmith build` stamps `engineRevision`, and `rulesWire` for a table or
world or `realtimeProtocol` for a real-time game, into the manifest. Game
authors never set them, and `boardsmith.json` refuses an `engineRevision` or a
`realtimeProtocol` of its own. Each is a declaration from a conforming build,
not a guarantee: a publisher who hand-edits one endangers only their own game.

The platform refuses an upload built for a rules wire or real-time protocol
version it does not speak.

The platform installs BoardSmith once, as a host library, to host tables and
read the wire. ShufflewickPub's `docs/BOARDSMITH-HOST-LIBRARY.md` says how and
when it moves.
