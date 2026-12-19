# Persistent worlds

A persistent world is a game that keeps running instead of being played as a match. It has many
seats, players come and go, and it never ends. A world is written with the same schema, moves and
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

## Start a world project

There is no scaffold for a world. Start from a game project and change three files:

```bash
boardsmith init lanterns --next --without-rulebook
cd lanterns
npm install
```

1. In `boardsmith.json`, set `"backend"` to `"world"`:

   ```json
   {
     "name": "lanterns",
     "backend": "world",
     "description": "Wander a village with others and light its lanterns.",
     "audience": "casual",
     "tags": ["exploration"],
     "playtime": { "min": 5, "max": 60 },
     "cooperative": true
   }
   ```

   Do not add `gameOptions`: a world has none, and the build refuses it.
2. Replace `src/rules/index.ts` with a world: `rules.world(...)` exported as `game` (below).
3. Replace `tests/game.test.ts`, which tests the scaffold's take-away game, with tests of the world
   (see [Testing](#testing)).

The build checks that the two agree: `"backend": "world"` needs `rules.world`, and `"table"` needs
`rules.game`.

## A world

A village of rooms. Each seat stands in one room and sees only that room. Seats walk between rooms,
pick up lanterns, light them, and call out to the rooms next door.

<!-- typecheck: game src/rules/index.ts -->
```ts
import { defineSchema, perSeat, piece, rulesFor, value, zone } from 'boardsmith/next';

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

const rules = rulesFor(schema);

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
  `{ field: [keys] }` for a zone or per-seat field. On a table a hint does nothing. A hint is only
  about speed: a move without one still works.
- **`who` and `when` read only what the seat sees.** Whether a move is available is worked out from
  the seat's own partitions and never loads one. In a hosted world (`world()` in your tests, and
  `boardsmith test`), a `who` or `when` that reads a partition the seat does not see throws: "A
  move's who or when read rooms/well, which seat 1 does not see." Read it in a pick or in `apply`
  instead, or keep what the check needs where the seat sees it.
- **No listing.** In a hosted world, `Object.keys(state.rooms)` or `Object.values(...)` on a field
  kept as partitions throws, because it would load all of them. Keep the keys you need somewhere you can read them,
  such as a room's `exits` or an index field of its own.
- **Write one partition at a time.** Add, change or delete pieces one by one
  (`draft.rooms.attic = {...}`, `delete draft.rooms.attic`). In a hosted world, replacing a whole
  field (`draft.rooms = {}`) throws.
- Reading a piece that does not exist gives `undefined`, as on a table.

## What each seat sees

A seat's view holds only the partitions it sees: the rooms whose `seenBy` lists it, every seat's
`at`, its own `carrying`, and `lit`. Rooms it does not see are not in its view at all, not even as
face-down entries. Moving a seat in or out of a room's `seenBy` is what shows or hides the room.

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
boardsmith dev
```

Dev opens one tab for a world, since it may have hundreds of seats; the bar switches between them.
It opens with every seat the world declares (`--players` must equal `seats` if given). Moves, the
move list, saving the rules to replay, and "Save as test" work as for a game ([Testing](./testing.md)).

Dev holds the whole world in memory as one state. It does not load partitions as the platform does,
so a move that reads too much still works there. `boardsmith test` and the tests below are what
check residency.

## Testing

`world(game)` from `boardsmith/next/testing` hosts a world as the platform does: partitions stored
apart, each seat started from what it sees, and each move run again until everything it reached is
loaded. `play` returns the move's log and how many runs it took; `partitions` holds every stored
partition by name.

<!-- typecheck: game tests/world.test.ts -->
```ts
import { describe, expect, it } from 'vitest';
import { addressedTo } from 'boardsmith/next';
import { world } from 'boardsmith/next/testing';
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
changed count.

`boardsmith test` then checks every world by itself: 200 random moves through a hosted world, which
fail where a `who` or `when` reads a partition the seat does not see or a move lists or replaces a
field, then the hidden-information check on four seats at each position. It also replays any
recordings in `tests/recordings/`.

## Publishing

A world is published like a game: `boardsmith verify`, then `boardsmith publish`
([Getting started](./getting-started.md)). `boardsmith build` writes the page as `dist/ui/world.html`
(the same page a game gets, with your `src/ui/Board.vue` if you have one, see [UI](./ui.md)) and
writes `"world": { "maxPlayers": <seats> }` into the manifest.

On the platform, the world's `setup` runs once on its first visit, and from then on it keeps
running. The platform keeps the latest 500 lines of a world's log.

## Limits

- There is no `boardsmith init` scaffold for a world; set one up by hand as above.
- A world has no options, timers, platform-run work, bot or tutorial. `rules.world` does not take
  them, and `boardsmith dev --tutorial` refuses a world.
- There is no undo in a world on the platform. Dev's Undo works on a world only because dev runs it
  as one state.
- The number of seats is fixed by `seats`. There is no move or hook for a player arriving or
  leaving.
- Nothing happens in a world unless a seat makes a move: there are no scheduled events.
- `rules.world` has no migration step: nothing converts partitions written by an older version of
  the rules.
