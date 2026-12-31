# Persistent worlds

A persistent world is a game that keeps running instead of being played as a match. It has many
seats, players come and go, and it runs until its rules end it, if they ever do. A world is written with the same schema, moves and
views as any game ([Rules](./rules.md)); what changes is how the platform stores and runs it.

This page assumes you have built a game from [Getting started](./getting-started.md).

## What a world is

- **Many seats, fixed in number.** A world declares how many seats it holds. Every seat exists from
  the start. On the platform, a player is given the lowest free seat on their first visit and keeps
  it.
- **Partitions.** The platform does not store a world as one state. It stores each top-level field
  of the schema as one or more partitions: one per piece of a zone, one per seat of a per-seat
  field, or one for anything else. Each partition records who sees it.
- **Residency.** A move runs on only the partitions it reaches, and the platform stores only the
  partitions it changed. A move costs what it touches, not what the world holds, so a world can grow
  without each move getting slower.
- **Seats see partitions.** A seat is sent only the partitions it sees, and is offered moves worked
  out from those alone.

<!-- motion: a-world-that-never-stops -->
> **A world that never stops.** A world of many rooms, each stored on its own. Seat 1 walks from the Square to the Well, and only those two rooms are loaded. The world grows by twelve rooms, seat 1 walks back, and still only two are loaded. In the Square, seat 1 feeds the fire a log, which burns for 30 seconds. Both players leave and the clock runs on. When the time is up the Square is loaded, the fire goes out on its own, and the room is stored again. Seat 1 comes back and finds the fire out.

## Start a world project

```bash
npx --@boardsmith:registry=https://boardsmith.dev -p @boardsmith/engine boardsmith init lanterns --world
cd lanterns
npm install
```

That makes a small world you can play: a dark village where each seat walks between places and lights
lamps that burn out a minute later. Its rules are `src/rules/index.ts` and its tests are
`tests/game.test.ts`. To follow this page, replace the rules with the world below, and the tests with
the ones under [Testing](#testing).

`boardsmith.json` says `"backend": "world"`, and the build checks that the rules agree: `"world"` needs
`rules.world`, and `"table"` needs `rules.game`.

## A world

A village of rooms. Each seat stands in one room and sees only that room. Seats walk between rooms,
pick up lanterns, light them, and call out to the rooms next door.

<!-- typecheck: game src/rules/index.ts -->
```ts
import { defineSchema, perSeat, piece, worldRulesFor, value, zone } from '@boardsmith/engine/stepped';

const SEATS = 20;
const everyone = Array.from({ length: SEATS }, (_, i) => i + 1);

const room = piece({
  name: value<string>(),
  exits: value<string[]>(),
  // The seats standing here. Only they see the room.
  seenBy: value<number[]>(),
  lanterns: value<number>(),
  // How many calls have been heard here.
  calls: value<number>(),
});

const schema = defineSchema({
  rooms: zone(room, { see: 'each' }),
  at: perSeat(value<string>()),
  carrying: perSeat(value<number>(), { see: 'owner' }),
  lit: value<number>(),
});

const rules = worldRulesFor(schema);

const walk = rules
  .move({ label: 'Walk', who: () => everyone })
  .choose('to', ({ state, seat }) => state.rooms[state.at[seat]!]!.exits, 'Where to')
  .apply(({ draft, seat, picks, log }) => {
    const from = draft.rooms[draft.at[seat]!]!;
    const to = draft.rooms[picks.to]!;
    from.seenBy = from.seenBy.filter((other) => other !== seat);
    to.seenBy = [...to.seenBy, seat];
    draft.at[seat] = picks.to;
    log(`Seat ${seat} leaves for the ${picks.to}.`, { to: from.seenBy });
    log(`Seat ${seat} arrives.`, { to: to.seenBy });
  });

const take = rules
  .move({ label: 'Take a lantern', who: () => everyone, when: ({ state, seat }) => (state.rooms[state.at[seat]!]!.lanterns > 0 ? true : 'There is no lantern here.') })
  .apply(({ draft, seat }) => {
    draft.rooms[draft.at[seat]!]!.lanterns -= 1;
    draft.carrying[seat]! += 1;
  });

const light = rules
  .move({ label: 'Light a lantern', who: () => everyone, when: ({ state, seat }) => (state.carrying[seat]! > 0 ? true : 'You carry no lantern.') })
  .apply(({ draft, seat, log }) => {
    draft.carrying[seat]! -= 1;
    draft.lit += 1;
    log(`Seat ${seat} lit a lantern. ${draft.lit} are lit.`);
  });

// Calls into every room next door. The hint loads them together, rather than one run of the move each.
const call = rules
  .move({ label: 'Call out', who: () => everyone })
  .hint(({ state, seat }) => ({ rooms: state.rooms[state.at[seat]!]!.exits }))
  .apply(({ draft, seat, log }) => {
    for (const exit of draft.rooms[draft.at[seat]!]!.exits) {
      const next = draft.rooms[exit]!;
      next.calls += 1;
      log('Someone calls from next door.', { to: next.seenBy });
    }
  });

export const game = rules.world({
  name: 'Lanterns',
  seats: SEATS,
  setup: ({ perSeat }) => ({
    rooms: {
      square: { name: 'The Square', exits: ['well', 'mill'], seenBy: everyone, lanterns: 2, calls: 0 },
      well: { name: 'The Well', exits: ['square'], seenBy: [], lanterns: 3, calls: 0 },
      mill: { name: 'The Mill', exits: ['square'], seenBy: [], lanterns: 1, calls: 0 },
    },
    at: perSeat(() => 'square'),
    carrying: perSeat(() => 0),
    lit: 0,
  }),
  moves: { walk, take, light, call },
});
```

`rules.world` takes `name`, `seats`, `setup`, `moves`, and optionally `after` and `derived`, which
work as they do in a game. `setup` runs once, when the world first starts, and must place every
seat.

## Partitions

Each top-level field becomes partitions by its kind. The partition's name is the field, or the field
and a key, such as `rooms/well` or `at/3`.

| Field | Partitions | Who sees each |
|---|---|---|
| `zone(piece, { see: 'each' })` | one per piece (`rooms/well`) | the seats in that piece's `seenBy` |
| `zone(piece, { see: 'secret' })` | one per piece | nobody |
| `perSeat(field)` | one per seat (`at/3`) | everyone |
| `perSeat(field, { see: 'owner' })` | one per seat (`carrying/3`) | that seat |
| `value<T>()` or a `piece` | one (`lit`) | everyone |
| `value<T>({ see: 'nobody' })` | one | nobody |

A zone seen by everyone, or by nobody, is refused when the rules load: the first would put every
piece in every seat's view, and the second needs every piece loaded to count them. A field name may
not contain `/`.

Choose fields by what moves touch together. A room is a good partition: one move reads and writes a
few rooms. A field seen by everyone is sent to every seat, so keep such fields small; `at` here is
one short string per seat.

## Moves in a world

Moves are written exactly as in a game. You never name a partition in a move: read and write the
state as usual, and the platform loads what the move reaches.

- **A move can run more than once.** The platform starts a move with the partitions the seat sees.
  When the move reads one that is not loaded, nothing changes: the platform loads it and runs the
  move again from the start. Seat 1 walking from the square into the well runs twice, because seat 1
  did not see the well. Rules have no side effects, so running again is safe.
- **Hints.** When a move will reach several partitions the seat does not see, `.hint(...)` names
  them so they load together. `call` above reaches both rooms next door; with its hint it runs twice,
  without it three times. A hint returns `{ field: true }` for a field kept as one partition, or
  `{ field: [keys] }` for a zone or per-seat field. On a table a hint does nothing.
- **A move may run 50 times at most.** A move, a pick, a wake or a handler that still reaches for
  more partitions after its 50th run fails: "The game's rules failed, so nothing changed: the move
  reached for more partitions 50 times. For the game's developer: give it a hint naming what it
  loads." A short walk works without a hint, and a long one needs it. Only a move takes a hint. A wake
  calls [`load`](#the-clock) instead. A handler has neither: have one that would reach that far set a
  wake for the work. In dev and in tests, the error says which to do.
- **`who` and `when` read only what the seat sees.** Whether a move is available is worked out from
  the seat's own partitions and never loads one. In a hosted world (`boardsmith dev`, `world()` in
  your tests, and `boardsmith test`), a `who` or `when` that reads a partition the seat does not see throws: "A
  move's who or when read rooms/well, which seat 1 does not see." Read it in a pick or in `apply`
  instead, or keep what the check needs where the seat sees it.
- **No listing.** In a hosted world, `Object.keys(state.rooms)` or `Object.values(...)` on a field
  kept as partitions throws, because it would load all of them. Keep the keys you need somewhere you can read them,
  such as a room's `exits` or an index field of its own.
- **Write one partition at a time.** Add, change or delete pieces one by one
  (`draft.rooms.attic = {...}`, `delete draft.rooms.attic`). In a hosted world, replacing a whole
  field (`draft.rooms = {}`) throws.
- Reading a piece that does not exist gives `undefined`, as on a table.

## The clock

A world keeps running when nobody is moving. To have something happen later, a move asks the
platform to wake the world: it sets a **wake**, and when the wake falls due the platform runs a
**wake move**, which no seat makes. A fire fed with logs burns down 30 seconds a log later:

<!-- typecheck: game src/rules/campfire.ts -->
```ts
import { defineSchema, perSeat, worldRulesFor, value, wakes, type Json } from '@boardsmith/engine/stepped';

const SETTLERS = 4;
const schema = defineSchema({
  holdings: perSeat(value<{ woodpile: number; banked: number }>()),
  hearth: value<number>(),
});

type Burn = { readonly seat: number };

// Wake args come back from the platform's store, which outlives the code that wrote them.
function burnArgs(stored: Json): Burn {
  const seat = typeof stored === 'object' && stored !== null && !Array.isArray(stored) ? (stored as { readonly [key: string]: Json })['seat'] : undefined;
  if (typeof seat === 'number' && Number.isInteger(seat) && seat >= 1 && seat <= SETTLERS) return { seat };
  throw new Error(`A burn names a seat from 1 to ${SETTLERS}; this one gives ${JSON.stringify(stored)}.`);
}

const rules = worldRulesFor(schema, { wakes: wakes<{ settleBurn: Burn }>() });
const settlers = () => Array.from({ length: SETTLERS }, (_, i) => i + 1);

const kindle = rules
  .move({ label: 'Kindle', who: settlers, when: ({ state, seat }) => (state.holdings[seat]!.banked > 0 ? 'Your logs are already burning.' : state.holdings[seat]!.woodpile > 0 ? true : 'Your woodpile is empty.') })
  .number('logs', ({ state, seat }) => ({ min: 1, max: state.holdings[seat]!.woodpile }))
  .apply(({ draft, seat, picks, now, wake }) => {
    draft.holdings[seat]!.woodpile -= picks.logs;
    draft.holdings[seat]!.banked = picks.logs;
    wake(`burn:${seat}`, { at: now + 30_000 * picks.logs, move: 'settleBurn', args: { seat } });
  });

const douse = rules
  .move({ label: 'Douse', who: settlers, when: ({ state, seat }) => (state.holdings[seat]!.banked > 0 ? true : 'Nothing of yours is burning.') })
  .apply(({ draft, seat, unwake }) => {
    draft.holdings[seat]!.woodpile += draft.holdings[seat]!.banked;
    draft.holdings[seat]!.banked = 0;
    unwake(`burn:${seat}`);
  });

const settleBurn = rules.wake({
  args: burnArgs,
  apply: ({ draft, args, log }) => {
    const holding = draft.holdings[args.seat]!;
    draft.hearth += holding.banked * 3;
    log(`Seat ${args.seat}'s logs reach the fire.`);
    holding.banked = 0;
  },
});

export const campfire = rules.world({
  name: 'Campfire',
  seats: SETTLERS,
  setup: ({ perSeat: eachSeat }) => ({ holdings: eachSeat(() => ({ woodpile: 5, banked: 0 })), hearth: 0 }),
  moves: { kindle, douse },
  wakes: { settleBurn },
});
```

- **Declare the wake moves twice: their names and args in `worldRulesFor`, their moves in `rules.world`.**
  `wakes<{ settleBurn: Burn }>()` names each wake move and the args it takes, so a move's `wake`
  names only a declared wake move, with args of its type. `rules.world({ ..., wakes })` must give a
  `rules.wake` for each one.
- **`now` is the only time rules read.** A move's `apply`, a wake move and `after` get `now`: the
  time the platform stamped on the move when it arrived, or the time a wake was due when it runs.
  A world woken late works out the same result as one woken on time. `who`, `when` and picks do not
  get it, so what a seat is offered never depends on the clock. `Date.now()` still throws in rules.
- **`wake(key, { at, move, args })`** asks for `move` to run at `at`, which must be later than
  `now`: `now + 30_000` is 30 seconds from now. Setting a key that is pending replaces it.
  **`unwake(key)`** takes a pending wake back. A wake is used up when it runs. Wakes due at the
  same time run in the order they were set, except that a repeating wake woken late runs after
  the others due at that time.
- **Repeat a wake with `every`**: `wake('tick', { at: now + 60_000, every: 60_000, move, args })`
  runs `move` once a minute until something takes `tick` back (its own move included) or sets it
  again. When the platform wakes the world late, as it does after a world has gone quiet, a
  repeating wake runs once, at the last time it fell due, and its move's `missed` counts the runs
  it skipped (0 on time), so a fire that burns down a log a minute burns `1 + missed` logs. `every`
  is a whole number of ms, 1 or more.
- **Never repeat a wake by setting its own key again from its wake move.** Woken late, such a wake
  owes one run for every interval it missed, each one a stored step the platform must run before
  any seat may move: a once-a-minute tick owes 4,320 runs after three quiet days. Use `every`.
- **A wake move takes no seat and no picks**, only its args. Its `args` parser reads them back from
  the platform's store into their type and throws a readable error when they do not fit, because the
  stored row outlives the code that wrote it: a wake whose args no longer parse is refused with that
  error.
- **`load` names the partitions a wake will reach.** A wake move reaches partitions as any world move
  does: the platform loads what it reaches and runs it again, one run for each partition not loaded.
  `load` takes what a hint returns and loads them together: where every seat sees `keys`,
  `load({ towns: draft.keys })` before growing 60 towns takes 2 runs, and without it the wake fails
  at its 50th. Call it before reading what it names. Call it again when what the first load brought in
  names what to load next.
- **Limits**, checked on each move: a key of at most 512 bytes, args of at most 4096 bytes of JSON,
  at most 32 wakes set by one move, and `at` a finite time later than `now`. A move over a limit is
  refused, naming the limit. How many wakes a world may hold pending is the platform's limit.
- `setup`, and the `after` that follows it, run before the clock starts: there `after`'s `now` is
  `undefined` and it has no `wake`, so check `now !== undefined` before using either.

## Notes and presence

A note for one seat waits until that seat comes back. Keep it as plain state: a per-seat field only
its seat sees, which the game bounds itself. The platform runs a world's **presence handlers** for a
seat: `arrive` when its first page opens, `depart` once its last page has stayed closed for the
platform's grace, and `leave` when the seat is given up, before its chair goes to anyone else.

<!-- typecheck: game src/rules/notes.ts -->
```ts
import { defineSchema, perSeat, worldRulesFor, value, wakes, type Json } from '@boardsmith/engine/stepped';

const WANDERERS = 3;
const schema = defineSchema({
  boxes: perSeat(value<{ from: number; text: string }[]>(), { see: 'owner' }),
});

const rules = worldRulesFor(schema, { wakes: wakes<{ remind: number }>() });
const wanderers = () => Array.from({ length: WANDERERS }, (_, i) => i + 1);

const note = rules
  .move({ label: 'Leave a note', who: wanderers })
  .number('to', () => ({ min: 1, max: WANDERERS }))
  .text('text', () => ({ minLength: 1, maxLength: 200 }))
  .check(({ seat, picks }) => (picks.to === seat ? 'A note is for somebody else.' : true))
  .apply(({ draft, seat, picks, log }) => {
    draft.boxes[picks.to] = [...(draft.boxes[picks.to] ?? []), { from: seat, text: picks.text }].slice(-5);
    log(`Seat ${seat} left you a note: ${picks.text}`, { to: [picks.to] });
  });

const remind = rules.move({ label: 'Remind me', who: wanderers }).apply(({ seat, now, wake }) => {
  wake(`remind:${seat}`, { at: now + 60_000, move: 'remind', args: seat });
});

export const notes = rules.world({
  name: 'Notes',
  seats: WANDERERS,
  setup: () => ({ boxes: {} }),
  moves: { note, remind },
  wakes: {
    remind: rules.wake({
      args: (stored: Json) => {
        if (typeof stored === 'number' && Number.isInteger(stored) && stored >= 1 && stored <= WANDERERS) return stored;
        throw new Error(`A reminder names a seat from 1 to ${WANDERERS}; this one gives ${JSON.stringify(stored)}.`);
      },
      apply: ({ args, log }) => log('Look at your notes.', { to: [args] }),
    }),
  },
  presence: {
    arrive: ({ draft, seat, log }) => {
      for (const { from, text } of draft.boxes[seat] ?? []) log(`A note from Seat ${from}: ${text}`, { to: [seat] });
      delete draft.boxes[seat];
    },
    depart: ({ seat, log }) => log(`Seat ${seat} dozes off.`, { to: wanderers().filter((other) => other !== seat) }),
    leave: ({ draft, seat, unwake }) => {
      delete draft.boxes[seat];
      unwake(`remind:${seat}`);
    },
  },
});
```

- **A seat's box does not exist until a move first writes to it.** `draft.boxes[2]` in seat 1's
  move reaches a partition seat 1 does not see; the platform loads it, or finds it does not exist,
  and runs the move again, where it reads `undefined` and the move creates it.
- **A seat with no copy of a per-seat field has no `mine` in its view**, and a world's view types say
  so: `view.boxes.mine` may be `undefined`.
- **Tell a seat with a page open at once with an addressed line**, as `note` does, and `emit` for
  anything its UI animates. The note stays in the box either way: only the game empties a box, here
  on `arrive`.
- **A presence handler is not a move.** It gets the draft, the seat it is about, the tools and,
  where the rules declared wake moves, the clock; it takes no picks, no seat is ever offered one,
  and none can be submitted. The platform runs `after` after each, and with no handler for a change
  only `after` runs. How long the platform waits before `depart` is the platform's, not the game's.

## Ending a world

A world runs until a move, a wake move or a presence handler calls **`end()`**, as a season does
once its days have passed. `season.ts` closes after thirty days, or when the steward calls it:

<!-- typecheck: game src/rules/season.ts -->
```ts
import { defineSchema, worldRulesFor, value, wakes, type Json } from '@boardsmith/engine/stepped';

const SEASON_MS = 30 * 86_400_000;
const schema = defineSchema({ open: value<boolean>(), points: value<Record<number, number>>() });

function noArgs(stored: Json): null {
  if (stored === null) return null;
  throw new Error(`Closing the season takes no args; this one gives ${JSON.stringify(stored)}.`);
}

const rules = worldRulesFor(schema, { wakes: wakes<{ close: null }>() });
const everyone = () => [1, 2, 3];

export const season = rules.world({
  name: 'Season',
  seats: 3,
  setup: () => ({ open: false, points: { 1: 0, 2: 0, 3: 0 } }),
  moves: {
    open: rules
      .move({ label: 'Open the season', who: () => [1], when: ({ state }) => (state.open ? 'The season is already open.' : true) })
      .apply(({ draft, now, wake }) => {
        draft.open = true;
        wake('close', { at: now + SEASON_MS, move: 'close', args: null });
      }),
    score: rules
      .move({ label: 'Score', who: everyone, when: ({ state }) => (state.open ? true : 'The season has not opened yet.') })
      .apply(({ draft, seat }) => {
        draft.points[seat]! += 1;
      }),
    call: rules.move({ label: 'Call the season', who: () => [1] }).apply(({ end }) => end()),
  },
  wakes: {
    close: rules.wake({
      args: noArgs,
      apply: ({ draft, log, end }) => {
        const best = Math.max(...Object.values(draft.points));
        log(`The season is over. The best score is ${best}.`);
        end();
      },
    }),
  },
});
```

- **The world ends once the run that called `end()` is done**: the rest of the run and `after`
  still happen, and their changes are kept.
- **After it, nothing more happens.** No seat is offered a move, and a move, a wake or a presence
  change is refused with "This world has ended, so nothing more can happen in it." The wakes
  pending never run. Seats can still look at the world as it was left.
- **A repeating wake woken late past the end never runs**, as it runs once at the last time it
  fell due, after the end. A world woken a day late with a daily tick and a season that closes
  in between loses that tick's catch-up run, so a wake that ends the world settles from `now`
  whatever the repeats still owed.
- **Keep the final standings in your own state** and show them on the board or in the log, as
  `close` does. The platform records that the world ended, not who led it.
- **A world's `end()` takes nothing**, as a world has no winners: giving it any is a type error, and
  throws. A table game's `end` says who won (see [How a game ends](./rules.md#how-a-game-ends)).

## Referrals

Only the platform knows who invited whom. A world that rewards invitations declares a
**`referral`**: the move a referred player **founds** with, an optional `onJoin` that places a
referred player when it is first given a seat, and `onGrant`, which the platform runs for the
inviter's seat with each reward it grants. `frontier.ts` settles a referred player beside its
inviter and gives the inviter stars for each referral:

<!-- typecheck: game src/rules/frontier.ts -->
```ts
import { defineSchema, perSeat, worldRulesFor, value } from '@boardsmith/engine/stepped';

const SEATS = 4;
const schema = defineSchema({
  plots: value<Record<number, number>>(),
  settled: value<number[]>(),
  rewards: perSeat(value<{ grants: string[]; stars: number }>(), { see: 'owner' }),
});

const rules = worldRulesFor(schema);
const everyone = () => Array.from({ length: SEATS }, (_, i) => i + 1);

const settle = rules
  .move({ label: 'Settle', who: everyone, when: ({ state, seat }) => (state.settled.includes(seat) ? 'You have settled already.' : true) })
  .apply(({ draft, seat, log }) => {
    draft.plots[seat] ??= seat * 10;
    draft.settled = [...draft.settled, seat];
    log(`Seat ${seat} settles plot ${draft.plots[seat]}.`);
  });

export const frontier = rules.world({
  name: 'Frontier',
  seats: SEATS,
  setup: () => ({ plots: {}, settled: [], rewards: {} }),
  moves: { settle },
  referral: {
    founding: 'settle',
    onJoin: ({ draft, seat, inviterSeat }) => {
      draft.plots[seat] = (draft.plots[inviterSeat] ?? inviterSeat * 10) + 1;
    },
    onGrant: ({ draft, seat, grant, log }) => {
      const box = draft.rewards[seat] ?? { grants: [], stars: 0 };
      if (box.grants.includes(grant.id)) return;
      draft.rewards[seat] = { grants: [...box.grants, grant.id], stars: box.stars + 1 };
      log(`Your referral number ${grant.ordinal} earned you a star.`, { to: [seat] });
    },
  },
});
```

- **`founding` names one of the world's moves.** The first time a referred seat makes it, the
  platform claims the referral for the inviter. Until then the inviter is granted nothing.
- **`onJoin` runs once, when the platform gives a referred player a seat**, before that seat's
  first view and before `arrive`. It is handed `seat` and `inviterSeat`, the inviter's seat from
  the platform's own record, never from a browser. A player nobody referred gets no `onJoin`.
- **`onGrant` runs for the inviter's seat** with `grant`: its `id`, its `ordinal` (which of the
  inviter's referrals it is, counted from 1) and `claimedAt`, when the referral was claimed. The
  platform delivers a grant until the world has taken it, so the same grant can arrive twice:
  keep the ids taken, as `onGrant` does, and do nothing for one seen before. How much a referral
  is worth is the world's to decide.
- **Neither handler is a move.** Like a presence handler, each gets the draft, the tools and,
  where the rules declared wake moves, the clock; no seat is offered one, and `after` runs after
  each. A world that declares no `referral` refuses both.

## What each seat sees

A seat's view holds only the partitions it sees: the rooms whose `seenBy` lists it, every seat's
`at`, its own `carrying`, and `lit`. Rooms it does not see are not in its view at all, not even as
face-down entries. Moving a seat in or out of a room's `seenBy` is what shows or hides the room.
A watcher, and `derived.shared`, get only what is declared for everyone, here `at` and `lit`: no
room, even one every seat stands in. Work out what depends on a room in `derived.mine`.

Log lines follow the same rule. Address a line about a room to that room's `seenBy`, as `walk` does.
A line with no `to` goes to every seat.

The hidden-information check in `boardsmith test` holds you to this: it changes what a seat cannot
see and fails if the seat is offered or told anything different. In this world, `at` is seen by
everyone for that reason. If `at` were per-seat `owner`, a seat in the square would see seat 10 in
the square's `seenBy` but not seat 10's `at`, and a line saying where seat 10 went would depend on
something hidden from it. The check fails with the move, the seat and the line. Keep what a line
says derivable from what its audience sees.

## Dev

```bash
npx boardsmith dev
```

Dev opens one tab for a world, on seat 1; the bar's seat menu switches between the seats. A world awaits no seat in turn, so the tab does not follow whose turn it is.
It opens with every seat the world declares (`--players` must equal `seats` if given). Moves, the
move list, saving the rules to replay, and "Save as test" work as for a game ([Testing](./testing.md)).

Dev runs a world's wakes on real time: each runs when it falls due, as a step in the move list
("The clock: settleBurn {...}"), and saving the rules replays them at the times they ran. While the
table stands back at an earlier move, no wake runs.
To see a wake an hour or a day out run without waiting, press **Run next wake** in the bar, shown
while a wake is pending: dev moves its world clock forward to when that wake is due and runs it,
and moves made after it are stamped from then on. Going back in the move list, saving the rules
or a new game sets the clock back to the last time the moves the table stands after were stamped
with, or to real time once that has passed.

Dev runs a world's presence changes as steps in the move list: `arrive` when the first tab on a
seat opens, `depart` two seconds after the last tab on it closes or switches seat, and `leave` from
"Leave seat" in the bar's seat menu. A tab still on a seat that was left arrives again, as the next person
in the chair. While the table stands back at an earlier move, none runs. Dev has no referrals, so
it runs no `onJoin` or `onGrant`: test them with `join` and `grant` ([Testing](#testing)).

Dev loads partitions as the platform does, with the same limit of 50 runs: a move, a pick, a wake
and a presence handler start from what their seat sees (a wake, from what every seat sees), and
each view and list of moves is worked out from that seat's partitions alone. So a world of hundreds of
seats stays quick, dev works out only the seats that have arrived and those ticked in the Debug panel: an
error in another seat's view shows once you open that seat. Rules that list a
field or reach for too much fail there with the platform's error. The one part of a seat's life dev
does not run is a referral.

The platform also refuses a change that leaves any one seat seeing more of the world than it carries.
Dev plays on, and warns under the bar and in the terminal: which seat, or every seat when what
everyone sees is already too much, how much it may take and the limit. The bar's warning lasts
until no seat sees too much, whether by a later move, changed rules or going back in the move list.
To fix it, show each seat fewer or smaller partitions.

## Testing

`world(game)` from `@boardsmith/engine/stepped/testing` hosts a world as the platform does: partitions stored
apart, each seat started from what it sees, and each move run again until everything it reached is
loaded, or the 50th run fails it. `play` returns the move's log and how many runs it took; `partitions` holds every stored
partition by name.

<!-- typecheck: game tests/world.test.ts -->
```ts
import { describe, expect, it } from 'vitest';
import { addressedTo } from '@boardsmith/engine/stepped';
import { world } from '@boardsmith/engine/stepped/testing';
import { game } from '../src/rules/index.js';

describe('the lanterns world', () => {
  it('loads the room a seat walks into, and tells each room what it saw', () => {
    const lanterns = world(game);
    const walked = lanterns.play(1, 'walk', { to: 'well' });
    expect(walked.runs).toBe(2);
    expect(addressedTo(walked.log, 2)).toEqual(['Seat 1 leaves for the well.']);
    expect(addressedTo(walked.log, 1)).toEqual(['Seat 1 arrives.']);
    expect(lanterns.partitions['at/1']).toBe('well');
  });

  it('shows a seat only the room it stands in', () => {
    const lanterns = world(game);
    lanterns.play(1, 'walk', { to: 'well' });
    expect(lanterns.view(1).data.rooms.flatMap((room) => (room.faceDown ? [] : [room.piece.name]))).toEqual(['The Well']);
    expect(lanterns.view(2).data.rooms.flatMap((room) => (room.faceDown ? [] : [room.piece.name]))).toEqual(['The Square']);
  });

  it('loads both rooms next door in one go when calling out', () => {
    expect(world(game).play(1, 'call').runs).toBe(2);
  });

  it('says why a seat cannot take a lantern from an empty room', () => {
    const lanterns = world(game);
    lanterns.play(1, 'walk', { to: 'mill' });
    lanterns.play(1, 'take');
    expect(lanterns.refusal(1, 'take')).toBe('There is no lantern here.');
  });

  it('lights a lantern the seat carries, for every seat to see', () => {
    const lanterns = world(game);
    lanterns.play(1, 'take');
    lanterns.play(1, 'light');
    expect(lanterns.view(2).data.lit).toBe(1);
  });
});
```

`world()` also has `offers(seat)` and `view(seat)`, built from that seat's partitions alone. A
`runs` count is a good thing to pin: a move that starts reaching more than it should shows up as a
changed count. `arrive(seat)`, `depart(seat)` and `leave(seat)` run the world's presence handlers
as the platform does, at the test clock's `now`, and return what `play` returns. `ended` says
whether the world's rules have ended it; after that `play`, `arrive`, `depart` and `leave` throw
the refusal, `offers` lists nothing, and `advance` runs no wake. `join(seat, inviterSeat)` and
`grant(seat, { id, ordinal, claimedAt })` run a world's referral handlers as the platform does, and
throw the world's reason when it refuses one.

A test world has a clock that stands still until the test moves it. It starts at 0 (or
`world(game, { now })`), and each move is stamped with `now`. `advance(ms)` moves it forward as
the platform does when it wakes the world `ms` later: it runs every wake that falls due on the way,
in time order, each at its own due time, except that a repeating wake late by more than one
interval runs once, at the last time it fell due. It returns what each one did: its `key`, `move`,
`args`, `now`, `log`, `events` and `runs`. `wakes` lists the wakes pending. To test a repeating
wake on time, advance one interval at a time. No real time passes:

<!-- typecheck: game tests/campfire.test.ts -->
```ts
import { expect, it } from 'vitest';
import { world } from '@boardsmith/engine/stepped/testing';
import { campfire } from '../src/rules/campfire.js';

it('settles a burn once the clock reaches it, and never runs one that was doused', () => {
  const camp = world(campfire);
  camp.play(1, 'kindle', { logs: 2 });
  expect(camp.advance(59_999)).toEqual([]);
  expect(camp.advance(1).map(({ key, now }) => [key, now])).toEqual([['burn:1', 60_000]]);
  expect(camp.partitions['hearth']).toBe(6);
  camp.play(2, 'kindle', { logs: 1 });
  camp.play(2, 'douse');
  expect(camp.wakes).toEqual([]);
});
```

`boardsmith test` then checks every world by itself: 200 random moves through a hosted world, with its
clock moved up to a minute before each so wakes fall due, which fail where a `who` or `when` reads a partition the seat does not see or a move lists or replaces a
field. Every seat's moves are listed at the first position and after the last move; before each move in between, seats are asked in
random order until one has a move to make, so a check that reads what one seat cannot see only now and then may be missed. Then the hidden-information check on four seats at each position, which runs the wakes that fall due
between its moves too. It also replays any
recordings in `tests/recordings/`.

## Publishing

A world is published like a game: `boardsmith verify`, then `boardsmith publish`, or
`boardsmith publish --prod --preview` to share it with friends first
([Publishing a game](./publishing.md#share-work-in-progress)). `boardsmith build` writes the page as `dist/world.html`
(the same page a game gets, with your board if you have one, see [UI](./ui.md)) and
writes `"world": { "maxPlayers": <seats> }` into the manifest.

On the platform, the world's `setup` runs once on its first visit, and from then on it keeps
running. The platform keeps the latest 500 lines of a world's log.

## Limits

- A world has no options, seat options, scenarios, carry, timers, platform-run work, bot, tutorial
  or result. `rules.world` refuses them when the rules load, and `boardsmith dev --tutorial` refuses
  a world.
- There is no undo in a world, in dev or on the platform.
- The number of seats is fixed by `seats`.
- `rules.world` has no migration step: nothing converts partitions written by an older version of
  the rules.
