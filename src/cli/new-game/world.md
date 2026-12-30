## The API

`src/rules/index.ts` exports `game`. It imports everything from `@boardsmith/engine/stepped`.

- **State** is plain data, declared once in `defineSchema({ ... })`. `value<T>()` holds any JSON value, `piece({ ... })` describes a kind of piece, `zone(piece, { see: 'each' })` holds pieces by id, and `perSeat(field)` holds one copy for each seat, numbered from 1. A field may be null, never optional.
- **The world is stored in parts**: one for each piece of a zone, one for each seat of a per-seat field, and one for any other field. A move loads only the parts it reaches, so never list a whole zone. Keep the ids a move needs where it can read them, as a place keeps its `exits`.
- **Who sees what**: a piece of a zone is seen by the seats in its `seenBy`, `perSeat(field, { see: 'owner' })` by its own seat, and any other field by everyone. `who` and `when` may read only what the seat sees.
- **A move** is `rules.move({ label, who, when })`. `who(state)` gives the seats that may make it, and `when({ state, seat })` gives `true` or the reason it cannot be made now.
- **Picks** follow it, each with a name: `.choose(name, options)`, `.chooseMany(name, () => ({ from, min, max }))`, `.number(name, () => ({ min, max }))` and `.text(name, () => ({ minLength, maxLength }))`. Each function is given `{ state, seat, picks }`. When the options are pieces, say where they are, `.choose(name, options, { prompt, zone: 'places' })`, and give the piece a name, `piece({ ... }, { name: (piece) => 'words' })`, so the page names and highlights them. `.check(...)` can refuse a set of picks with a reason.
- **`.apply(({ draft, seat, picks, random, now, wake, unwake, log, end }) => { ... })`** makes the move by changing `draft`. Objects change in place; arrays are replaced whole.
- **Later** is a wake: `wake(key, { at: now + 60_000, move, args })` runs a wake move at that time, whoever is there, and `unwake(key)` takes it back. Declare wake moves in `worldRulesFor(schema, { wakes })` and in `rules.world({ wakes })`.
- **Players come and go**: `presence: { arrive, depart, leave }` in `rules.world` runs as they do.
- **A log line** goes to everyone, or to the seats in `log(text, { to: seats })`. Send a line about a place to that place's `seenBy`.
- **Chance** comes from `random.shuffle`, `random.pick` and `random.nextInt(n)`. `Math.random`, `Date.now` and timers throw.
- **Tests** use `world(game)` from `@boardsmith/engine/stepped/testing`: `play(seat, move, picks)`, `refusal(seat, move, picks)`, `view(seat)`, `offers(seat)`, `partitions`, `advance(ms)` and `wakes`. Every move needs a test that plays it.
- **A board** is optional. `src/ui/Board.vue` reads the world with `useSeat<typeof game>()` from `@boardsmith/engine/stepped/ui`, and `src/ui/index.ts` gives it to `defineUi` from `@boardsmith/engine/ui`. Every move stays in the Action Panel, and the board makes moves through the same seat.

## A small example

A shared garden. Anyone may plant a seed they carry, and it flowers an hour later.

<!-- typecheck: game src/rules/index.ts -->
```ts
import { defineSchema, perSeat, value, wakes, worldRulesFor } from '@boardsmith/engine/stepped';

const SEATS = 12;
const HOUR = 3_600_000;
const everyone = () => Array.from({ length: SEATS }, (_, i) => i + 1);

const schema = defineSchema({
  flowers: value<number>(),
  seeds: perSeat(value<number>(), { see: 'owner' }),
});
const rules = worldRulesFor(schema, { wakes: wakes<{ flower: null }>() });

const plant = rules
  .move({ label: 'Plant a seed', who: everyone, when: ({ state, seat }) => (state.seeds[seat]! > 0 ? true : 'You carry no seeds') })
  .apply(({ draft, seat, now, wake, newId, log }) => {
    draft.seeds[seat]! -= 1;
    wake(`seed:${newId()}`, { at: now + HOUR, move: 'flower', args: null });
    log(`Seat ${seat} planted a seed.`);
  });

export const game = rules.world({
  name: 'Garden',
  seats: SEATS,
  setup: ({ perSeat }) => ({ flowers: 0, seeds: perSeat(() => 3) }),
  moves: { plant },
  wakes: {
    flower: rules.wake({
      args: () => null,
      apply: ({ draft, log }) => {
        draft.flowers += 1;
        log(`A seed flowers. The garden has ${draft.flowers}.`);
      },
    }),
  },
});
```
