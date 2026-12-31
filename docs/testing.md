# Testing a game

A game is tested in three layers:

1. **Your tests**: Vitest files under `tests/` that play moves through the test kit, `@boardsmith/engine/stepped/testing`, and check what the rules did.
2. **The engine's checks**: `boardsmith test` also plays random games looking for hidden-information leaks and oversized state, replays the games you saved from `boardsmith dev`, and plays the tutorial through. You write none of these.
3. **`boardsmith verify`**: tests, type check, build and validate together on a committed tree. `boardsmith publish` refuses a commit that has not passed it.

This page walks through each with one small game. Rules are in [Writing rules](./rules.md), the board in [The game page](./ui.md).

## The example game

Showdown: each seat holds three cards. Both seats commit one card face down at the same time; once both have, the cards are shown and the higher one scores. A game option sets how many rounds are played, and the seat that won most of them wins.

<!-- typecheck: game src/rules/index.ts -->
```ts
import { defineSchema, handOf, movePiece, perSeat, piece, rulesFor, value, zone, type StateOf } from '@boardsmith/engine/stepped';

const card = piece({ rank: value<number>() });
type Card = StateOf<typeof card>;

export const schema = defineSchema({
  deck: zone(card, { see: 'nobody' }),
  hands: perSeat(zone(card), { see: 'owner' }),
  // The card each seat has committed this round, face down until both have.
  committed: perSeat(zone(card), { see: 'owner' }),
  // The two cards of the last round, face up.
  shown: zone(piece({ rank: value<number>(), by: value<number>() })),
  scores: perSeat(value<number>()),
  roundsLeft: value<number>(),
});
export type Showdown = StateOf<typeof schema>;

const SEATS = [1, 2];
const rules = rulesFor(schema);

const commit = rules
  .move({
    label: 'Commit a card',
    who: (state) => SEATS.filter((seat) => Object.keys(handOf(state.committed, seat)).length === 0),
  })
  .choose('card', ({ state, seat }) => Object.keys(handOf(state.hands, seat)), 'Choose a card to commit')
  .apply(({ draft, seat, picks, log }) => {
    movePiece(handOf(draft.hands, seat), handOf(draft.committed, seat), picks.card);
    log(`Seat ${seat} committed a card.`);
  });

export const game = rules.game({
  name: 'Showdown',
  players: { min: 2, max: 2 },
  options: { rounds: { type: 'number', label: 'Rounds', default: 3, min: 1, max: 3 } },
  setup: ({ newId, random, perSeat: eachSeat, options }) => {
    const deck: Record<string, Card> = {};
    for (let rank = 1; rank <= 10; rank += 1) deck[newId()] = { rank };
    const order = random.shuffle(Object.keys(deck));
    const hands = eachSeat((seat) => Object.fromEntries(order.slice((seat - 1) * 3, seat * 3).map((id) => [id, deck[id]!])));
    for (const id of order.slice(0, 6)) delete deck[id];
    return { deck, hands, committed: eachSeat(() => ({})), shown: {}, scores: eachSeat(() => 0), roundsLeft: options.rounds };
  },
  // Once both seats have committed, both cards are shown and the higher one scores. The last round ends the game.
  after: (draft, { log, end }) => {
    if (!SEATS.every((seat) => Object.keys(handOf(draft.committed, seat)).length === 1)) return;
    for (const id of Object.keys(draft.shown)) delete draft.shown[id];
    for (const seat of SEATS) {
      const [id, { rank }] = Object.entries(handOf(draft.committed, seat))[0]!;
      delete handOf(draft.committed, seat)[id];
      draft.shown[id] = { rank, by: seat };
    }
    const [high, low] = Object.values(draft.shown).sort((a, b) => b.rank - a.rank);
    draft.scores[high!.by]! += 1;
    log(`Seat ${high!.by} wins the round, ${high!.rank} to ${low!.rank}.`);
    draft.roundsLeft -= 1;
    if (draft.roundsLeft > 0) return;
    const [lead, trail] = [...SEATS].sort((a, b) => draft.scores[b]! - draft.scores[a]!);
    end(draft.scores[lead!] === draft.scores[trail!] ? { draw: true, scores: draft.scores } : { winners: [lead!], scores: draft.scores });
  },
  moves: { commit },
  tutorial: {
    learner: 1,
    lessons: [
      {
        id: 'rounds',
        title: 'Winning a round',
        setup: () => ({
          deck: {},
          hands: { 1: { a: { rank: 5 }, b: { rank: 9 }, c: { rank: 2 } }, 2: { d: { rank: 7 }, e: { rank: 3 }, f: { rank: 8 } } },
          committed: { 1: {}, 2: {} },
          shown: {},
          scores: { 1: 0, 2: 0 },
          roundsLeft: 1,
        }),
        steps: [
          { move: 'commit', picks: { card: 'b' }, text: 'Commit your 9: the higher card wins the round.' },
          { move: 'commit', seat: 2, picks: { card: 'd' }, text: 'Seat 2 commits a card, and both are shown.' },
        ],
      },
    ],
  },
});
```

## `table`: playing moves in a test

`table(game, start)` makes a table that holds the game's state and plays moves the way a host does. Its members:

| Member | What it does |
|---|---|
| `play(seat, move, picks)` | Makes the move. Throws `Seat N could not make "move": <reason>` when the rules refuse it. A move with no picks may leave `picks` out. |
| `refusal(seat, move, picks)` | Returns the reason the rules refuse the move. Throws when the move is accepted, so a test cannot pass by accident. |
| `data` | The game's data now, as the rules see it (every field, hidden or not). |
| `view(seat)` | What that seat is sent: `{ data, derived }`, typed from the schema. |
| `offers(seat)` | The seat's moves now: `{ step, moves }`, each move with `move`, `label` and `available`, and `reason` only when `available` is `false` (check `available` before reading `reason`, or the type will not let you). Throws for a seat not at the table. |
| `moves` | Every move played so far, in order: `{ seat, move, picks }`. |
| `state` | The whole engine state (`data` plus each seat's step, the random state and the next id), for the lower-level calls below. |
| `result()` | What the rules gave `end`: `{ winners: [seats] }` or `{ draw: true }`, with `scores` when they gave them (see [How a game ends](./rules.md#how-a-game-ends)). Throws while the game has not ended. |
| `carry()` | What the game leaves the next sitting of its campaign, as the host stores it: `{ shared, seats }` (see [Campaigns](./rules.md#campaigns-state-carried-between-sittings)). Throws while the game has not ended, or when a part does not fit. |
| `recording()` | What this table played, as a [recording](#recordings) to keep or replay. |

Move names and picks are typed from the rules: a misspelled move, a pick the move does not have, or a value of the wrong type is a type error, caught by `boardsmith typecheck` before any test runs.

### From setup, or from a position

A table starts one of two ways:

- **From setup**: `table(game, { seats: 2 })`, with an optional `seed`, `options`, `seatOptions` (each seat's picks by seat, such as `{ 2: { faction: 'red' } }`) and, for a campaign, `carried`, what the last sitting left. It runs the game's `setup`, then `after`, exactly as a real table starts. Options and seat options you leave out take their defaults. To prove what a campaign carries, play one sitting to its end and start the next from it: `table(game, { seats: 2, carried: first.carry() })`. A recording of a sitting started this way keeps what it was given, so it replays.
- **From a position**: `table(game, { seats: 2, data: { ... } })`. The data is used as it is: `setup` and `after` do not run first (`after` does run after each move you play). The position is type-checked against the schema, so a test cannot build a position the game could not hold. This is the way to test a rule in the middle of a game without playing up to it.

<!-- typecheck: game tests/game.test.ts -->
```ts
import { describe, expect, it } from 'vitest';
import { table } from '@boardsmith/engine/stepped/testing';
import { game, type Showdown } from '../src/rules/index.js';

// Seat 1 holds 2, 6 and 9; seat 2 holds 4, 7 and 8.
const dealt: Showdown = {
  deck: {},
  hands: {
    1: { a: { rank: 2 }, b: { rank: 6 }, c: { rank: 9 } },
    2: { d: { rank: 4 }, e: { rank: 7 }, f: { rank: 8 } },
  },
  committed: { 1: {}, 2: {} },
  shown: {},
  scores: { 1: 0, 2: 0 },
  roundsLeft: 3,
};

describe('showdown', () => {
  it('scores the higher card once both seats have committed', () => {
    const played = table(game, { seats: 2, data: dealt });
    played.play(1, 'commit', { card: 'c' });
    expect(played.data.scores).toEqual({ 1: 0, 2: 0 });
    played.play(2, 'commit', { card: 'f' });
    expect(played.data.scores).toEqual({ 1: 1, 2: 0 });
    expect(played.data.roundsLeft).toBe(2);
  });

  it('refuses a card the seat does not hold, and a second card in one round', () => {
    const played = table(game, { seats: 2, data: dealt });
    expect(played.refusal(1, 'commit', { card: 'f' })).toMatch(/./);
    played.play(1, 'commit', { card: 'a' });
    expect(played.refusal(1, 'commit', { card: 'b' })).toBe('Commit a card is not yours to make now.');
  });

  it('offers the move to both seats at once, and to neither once the rounds are played', () => {
    const played = table(game, { seats: 2, options: { rounds: 1 } });
    expect(played.offers(1).moves.map((offer) => offer.move)).toEqual(['commit']);
    expect(played.offers(2).moves.map((offer) => offer.move)).toEqual(['commit']);
    played.play(1, 'commit', { card: Object.keys(played.data.hands[1]!)[0]! });
    played.play(2, 'commit', { card: Object.keys(played.data.hands[2]!)[0]! });
    expect(played.offers(1).moves).toEqual([]);
    expect(played.offers(2).moves).toEqual([]);
  });

  it('deals the same hands from the same seed', () => {
    const first = table(game, { seats: 2, seed: 'deal' });
    const again = table(game, { seats: 2, seed: 'deal' });
    expect(again.data.hands).toEqual(first.data.hands);
    expect(Object.keys(first.data.hands[1]!)).toHaveLength(3);
  });
});
```

### Seeds

Every table is seeded, so it deals and draws the same way every run. With no `seed` the seed is `test`. Two tables with the same seed, seats and options start identically and, given the same moves, end identically. A test that needs a particular deal should start from a position instead of hunting for a seed: a position says what the deal is, a seed only reproduces one.

The rules must draw only from the `random` the engine hands them. In tests and in `boardsmith dev`, every rules call runs twice and must give the same result, and `Math.random`, `Date.now` and timers throw, so a rule that is not deterministic fails at once.

## Hidden information and views

`table.data` holds everything. What a player gets is `table.view(seat)`, and that is what to check when a rule is about who sees what. For a spectator, call `view` from `@boardsmith/engine/stepped` on the table's state.

`boardsmith test` already runs `checkHiddenInformation` on random games (see [What `boardsmith test` checks](#what-boardsmith-test-checks-by-itself)). It changes what a seat cannot see, keeps the seat's view the same, and fails if anything the seat is offered or told (moves, reasons, options, log lines, events) comes out different, because then the seat could work out what it should not know.

<!-- motion: catching-a-leak -->
> **Catching a leak.** A test looks for moves that give away hidden cards. Seat 1 holds a nine, a seven and a two. Seat 2’s hand and the deck are hidden from it. The rule lets seat 1 ask for any rank it holds, so it is offered a nine, a seven and a two. The test swaps two of the hidden cards: a nine from seat 2’s hand and a two from the deck. What seat 1 sees stays the same, and it is offered the same three moves, so the test passes. Then the rule is changed so that seat 2 must hold the rank too, which looks at a hand that seat 1 cannot see. Now seat 1 is offered only a two. The test swaps the same two cards again, and seat 1 is offered only a nine. The test fails and says “Seat 1 is offered something that depends on what it cannot see.”

Call it yourself to play more games than `boardsmith test` does, or more seats:

<!-- typecheck: game tests/views.test.ts -->
```ts
import { describe, expect, it } from 'vitest';
import { checkHiddenInformation, view } from '@boardsmith/engine/stepped';
import { table } from '@boardsmith/engine/stepped/testing';
import { game } from '../src/rules/index.js';

describe('what each seat sees', () => {
  it('shows a seat its own hand and only the size of the other', () => {
    const played = table(game, { seats: 2, seed: 'views' });
    const mine = played.view(1).data.hands.mine;
    expect(Object.keys(mine)).toHaveLength(3);
    expect(played.view(1).data.hands.others['2']).toEqual({ hidden: true, count: 3 });
    expect(played.view(1).data.deck).toEqual({ hidden: true, count: 4 });
  });

  it('shows a spectator no hand at all', () => {
    const played = table(game, { seats: 2, seed: 'views' });
    expect(view(game, played.state, 'spectator').data.hands).toEqual({ others: { 1: { hidden: true, count: 3 }, 2: { hidden: true, count: 3 } } });
  });

  it('keeps a committed card face down until both seats have committed', () => {
    const played = table(game, { seats: 2, seed: 'views' });
    const card = Object.keys(played.data.hands[1]!)[0]!;
    played.play(1, 'commit', { card });
    expect(played.view(2).data.committed.others['1']).toEqual({ hidden: true, count: 1 });
    played.play(2, 'commit', { card: Object.keys(played.data.hands[2]!)[0]! });
    expect(Object.keys(played.view(2).data.shown)).toContain(card);
  });

  it('leaks nothing a seat cannot see over more random games than boardsmith test plays', () => {
    expect(checkHiddenInformation(game, { seats: 2, games: 20 }).positions).toBeGreaterThan(0);
  });
});
```

`checkHiddenInformation(game, options)` takes `seats` (required), `games` (default 10), `plies`, the most moves per game (default 100), `seed`, and `watched`, how many seats to check at each position (default all).

## Testing undo

The test kit's `table` has no undo. Test undo with the calls a host makes, from `@boardsmith/engine/stepped`: `play` returns each move's undo row, the host keeps the rows in order, and `undo` and `canUndo` take them.

<!-- typecheck: game tests/undo.test.ts -->
```ts
import { describe, expect, it } from 'vitest';
import { canUndo, play, start, undo, type State, type UndoRow } from '@boardsmith/engine/stepped';
import { game, type Showdown } from '../src/rules/index.js';

// Plays a move as a host does, keeping the undo row the host keeps for it.
function commit(state: State<Showdown>, rows: UndoRow[], seat: number): State<Showdown> {
  const card = Object.keys(state.data.hands[seat]!)[0]!;
  const played = play(game, state, { seat, move: 'commit', picks: { card }, step: state.steps[seat]! });
  if (!played.ok) throw new Error(played.reason);
  rows.push(played.undo);
  return played.state;
}

describe('taking a move back', () => {
  it('lets a seat take back its commit until the other seat commits', () => {
    const rows: UndoRow[] = [];
    const dealt = start(game, { seed: 'undo', seats: 2 }).state;
    const committed = commit(dealt, rows, 1);
    const taken = undo(game, committed, rows, { seat: 1, step: committed.steps[1]! });
    if (!taken.ok) throw new Error(taken.reason);
    expect(taken.state.data).toEqual(dealt.data);
  });

  it('refuses once both cards are shown', () => {
    const rows: UndoRow[] = [];
    const shown = commit(commit(start(game, { seed: 'undo', seats: 2 }).state, rows, 1), rows, 2);
    expect(canUndo(game, shown, rows, 2)).toBe('Your last move showed hidden information, so it cannot be taken back.');
  });
});
```

`undo(game, state, rows, { seat, step })` returns `{ ok: true, state, rows }` (the rows to keep from then on) or `{ ok: false, reason }`. `canUndo(game, state, rows, seat)` returns `true` or the reason a player would see. The reasons a move cannot be taken back are listed under "Undo" in [Writing rules](./rules.md).

## Recordings

A recording is one played game as plain JSON: how it started, every move, and the data it ended on.

```json
{
  "seats": 2,
  "seed": "dev-1797709457979",
  "options": {},
  "moves": [{ "seat": 1, "move": "commit", "picks": { "card": "1" } }],
  "data": { "deck": { "...": "the whole data the game reached" } }
}
```

| Field | Meaning |
|---|---|
| `seats`, `seed` | The table it was played at. |
| `options` | The game options it started with, when it started from setup. |
| `seatOptions` | Each seat's [seat options](./rules.md#seat-options), by seat, when the game declares any. `replay` deals the table with them. |
| `position` | The whole state it started from, when it started from a position instead of setup: its `data`, and the `nextId`, `random` and `steps` the engine had reached, so its moves issue the same ids and draws. A table started from `data` and a game saved after a dev edit record one. |
| `moves` | Each move: `seat`, `move` and `picks`. |
| `data` | The data the moves reached. |
| `ending` | What the rules gave `end`, when the moves ended the game. |

`replay(game, recording)` starts the table again, plays every move, and checks it reaches `data`. It throws `Move N of the recording (seat S "move") was refused: <reason>` when a move no longer plays, and "The recording ended in another position than the one it recorded: the rules changed what its moves do. If the change is meant, record the game again." when the moves play but end elsewhere. It throws too when the moves now end the game another way, such as with another winner.

### Saving a game from `boardsmith dev`

Play a game in `boardsmith dev` up to a position worth keeping, then press **Save as test** in the bar. It writes `tests/recordings/<date and time>.json`, a recording of the moves up to where the table stands (if you have gone back in the move list, only up to there), and the bar says which file it wrote. Commit the file.

Every full `boardsmith test` replays every `tests/recordings/*.json`, in file-name order, and fails naming the file and the first move that no longer plays. So a saved game guards every rule it passed through. When you change a rule on purpose and a recording no longer ends where it did, delete the file and record the game again.

### Recordings in your own tests

`table.recording()` gives the recording of a test table, and `replay` plays one in a test. `playLesson(game, id)` plays one lesson of the game's tutorial through its steps, every seat's, filling each pick a learner step leaves open with its first option; it throws naming the first step that cannot be made. `boardsmith test` runs it for every lesson already; call it yourself to check where a lesson ends, or to play a lesson's goal on (see [Tutorials](./tutorials.md#test-it)):

<!-- typecheck: game tests/recording.test.ts -->
```ts
import { describe, expect, it } from 'vitest';
import { playLesson, replay, table } from '@boardsmith/engine/stepped/testing';
import { game } from '../src/rules/index.js';

describe('recordings and the tutorial', () => {
  it('replays a recorded game to the position it reached', () => {
    const played = table(game, { seats: 2, seed: 'recorded', options: { rounds: 1 } });
    played.play(1, 'commit', { card: Object.keys(played.data.hands[1]!)[0]! });
    played.play(2, 'commit', { card: Object.keys(played.data.hands[2]!)[0]! });
    const recording = played.recording();
    expect(recording.moves).toHaveLength(2);
    expect(replay(game, recording).data).toEqual(played.data);
  });

  it('plays the lesson to a win for the learner', () => {
    expect(playLesson(game, 'rounds').data.scores).toEqual({ 1: 1, 2: 0 });
  });
});
```

## Testing a board

A board is a Vue component, so it is tested by mounting it. Mount it beside the real `ActionPanel`, both under one seat, and drive the seat from the rules with `createSeat` and `provideSeat` from `@boardsmith/engine/stepped/ui`. A test then proves what players rely on: what the board highlights, what a press on it does, and that the panel offers the same thing. Put `// @vitest-environment jsdom` on the file's first line; `jsdom` and `@vue/test-utils` come with every new project.

The board under test:

<!-- typecheck: game src/ui/Board.vue -->
```vue
<script setup lang="ts">
import { computed } from 'vue';
import { useSeat } from '@boardsmith/engine/stepped/ui';
import type { game } from '../rules/index.js';

const seat = useSeat<typeof game>();

const hand = computed(() => Object.entries(seat.view?.data.hands.mine ?? {}));
const shown = computed(() => Object.values(seat.view?.data.shown ?? {}));
</script>

<template>
  <section class="showdown" aria-label="Your hand">
    <p v-if="shown.length > 0">Last round: {{ shown.map((card) => `${seat.nameOf(card.by)} showed ${card.rank}`).join(', ') }}</p>
    <button
      v-for="[id, card] in hand"
      :key="id"
      type="button"
      class="showdown__card"
      :class="{ 'showdown__card--target': seat.isTarget(id) }"
      :data-card="id"
      @click="seat.pick(id)"
    >
      {{ card.rank }}
    </button>
  </section>
</template>

<style scoped>
.showdown__card {
  min-width: var(--bsg-tap-min);
  min-height: var(--bsg-tap-min);
}

.showdown__card--target {
  outline: 3px solid var(--bsg-accent);
}
</style>
```

The test gives the seat a table link that answers from the rules, as a host does: `nextPick` and `play` from `@boardsmith/engine/stepped`, and after each accepted move a new view with the seat's moves and their first picks, from `choices`. Everything sent to the page passes through JSON, as it does between a host and a real page. `createSeat` takes the players' names as an optional second argument, a function from a seat to its name or `undefined`, such as `(seat) => ({ 1: 'Ivy', 2: 'Rook' })[seat]`; without it `seat.nameOf(2)` is "Seat 2". `provideSeat` also gives the board what `useMenuCommands` and `useHideChrome` need, so a board that calls them mounts here too.

<!-- typecheck: game tests/board.test.ts -->
```ts
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { defineComponent, h } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { choices, nextPick, play, view, type State } from '@boardsmith/engine/stepped';
import { ActionPanel, createSeat, provideSeat, type TableView } from '@boardsmith/engine/stepped/ui';
import { table } from '@boardsmith/engine/stepped/testing';
import Board from '../src/ui/Board.vue';
import { game, type Showdown } from '../src/rules/index.js';

// What the table sends the page is plain JSON.
const sent = (value: Pick<TableView, 'offers'>): TableView => JSON.parse(JSON.stringify(value)) as TableView;

// Seat 1's page, the board and the Action Panel sharing one seat with a table that answers from the rules.
async function page(start: State<Showdown>) {
  let state = start;
  const shown = (): TableView => sent({ ...view(game, state, 1), offers: choices(game, state)[1] });
  const seat = createSeat<typeof game>({
    nextPick: async (partial) => nextPick(game, state, { seat: 1, ...partial }),
    play: async (submission) => {
      const played = play(game, state, { seat: 1, ...submission });
      if (!played.ok) return played;
      state = played.state;
      await seat.show(shown());
      return { ok: true };
    },
    undo: async () => ({ ok: false, reason: 'This test does not take moves back.' }),
  });
  await seat.show(shown());
  const wrapper = mount(
    defineComponent({
      setup() {
        provideSeat(seat);
        return () => h('div', [h(Board), h(ActionPanel)]);
      },
    }),
  );
  return { wrapper, state: () => state };
}

describe('the board and the Action Panel', () => {
  it('highlights the cards the seat may commit, and commits one with a press', async () => {
    const { wrapper, state } = await page(table(game, { seats: 2, seed: 'board' }).state);
    const cards = wrapper.findAll('[data-card]');
    expect(cards).toHaveLength(3);
    expect(cards.every((card) => card.classes('showdown__card--target'))).toBe(true);
    const id = cards[0]!.attributes('data-card')!;
    await cards[0]!.trigger('click');
    await flushPromises();
    expect(Object.keys(state().data.committed[1]!)).toEqual([id]);
    expect(wrapper.findAll('[data-card]')).toHaveLength(2);
  });

  it('offers the same cards in the Action Panel once the move is started there', async () => {
    const { wrapper } = await page(table(game, { seats: 2, seed: 'board' }).state);
    const panel = wrapper.get('[aria-label="Actions"]');
    await panel.findAll('button').find((button) => button.text() === 'Commit a card')!.trigger('click');
    await flushPromises();
    const inPanel = panel.findAll('button').map((button) => button.text()).filter((text) => !['Back', 'Cancel', 'Undo'].includes(text));
    expect(inPanel.sort()).toEqual(wrapper.findAll('[data-card]').map((card) => card.attributes('data-card')!).sort());
  });
});
```

Find the panel by its `aria-label="Actions"` and its buttons by their text, as a player does, rather than by the panel's class names, which may change.

This checks markup and behaviour, not looks: whether the board fits a phone, or reads in dark mode, needs a browser (see "Playing on a Phone" in [The game page](./ui.md)).

## What `boardsmith test` checks by itself

`boardsmith test` runs the project's Vitest suite. When it is run with no file patterns (and without `--changed`), and every test passed, it then runs the engine's checks of the game and prints one line for each:

1. **The manifest derives from the rules**: `boardsmith.json` and the rules agree (the `backend` matches, nothing is stated twice).
2. **Random games**: `checkGame` plays 5 random games, of up to 100 moves each, at the fewest and at the most seats the game takes. It fails on a hidden-information leak (as `checkHiddenInformation` above), on a position nobody can move on from that the rules have not ended (see [How a game ends](./rules.md#how-a-game-ends)), or on a state larger than a host keeps (8,323,072 bytes of JSON). A world is checked instead with `checkHostedWorld` (see [Persistent worlds](./persistent-worlds.md)).
3. **Recordings**: every `tests/recordings/*.json` is replayed. With none it says so.
4. **The tutorial**, when the game has one: `playLesson` for each of its lessons.

For Showdown it prints:

```
  The manifest derives from the rules.
  Random games reached 35 positions with no hidden information leaked; the largest state was 405 of 8323072 bytes.
  Replayed tests/recordings/2026-12-19T19-44-28-458Z.json.
  The tutorial’s lesson starts and plays through its steps.
```

A failure prints "The engine's checks of this game failed:" and the reason, and exits with code 1.

Other ways to run it:

- `boardsmith test tests/undo.test.ts` (any file patterns) runs only those files and skips the engine's checks.
- `boardsmith test --watch` reruns the tests as files change, without the engine's checks.
- `boardsmith test --changed main` runs only the tests related to what changed since the merge base with `main`, without the engine's checks.
- `boardsmith test --coverage` adds a coverage report.

`boardsmith test` does not type-check. Run `boardsmith typecheck` for that, or `boardsmith verify` for everything.

`checkGame(game, { maxStateBytes, games })` is exported too, for a test that wants more games than `boardsmith test` plays.

## `boardsmith typecheck`

Runs `vue-tsc` over the project's `tsconfig.json`: the rules, `src/ui` (each component's script and template), and the tests. Move names, pick names and values, positions given as `data`, and what a board reads from its view are all checked here. `npx tsc` is not a substitute: it cannot read `.vue` files.

## `boardsmith validate`

The pre-publish checks that are not tests: `boardsmith.json`'s required fields, the type check, that every test file is covered by the type check, a security scan, asset paths, cover art, the built bundle's size (it warns when there is no build in `dist/` yet), the required files (`boardsmith.json`, `package.json`, `src/rules/index.ts`), that the manifest derives from the rules, and that the rules bundle builds and fits a host's size limit. The game's own behaviour is `boardsmith test`'s job, not validate's.

## `boardsmith verify`

Run it when the work is committed and you want to publish:

1. It needs a clean tree: commit everything first, including `package-lock.json` after `npm install`. With uncommitted changes it runs nothing and says so. `.boardsmith/` must be in `.gitignore` (a new project's is).
2. It runs these side by side and reports each:
   - **test**: the whole suite and the engine's checks, as a full `boardsmith test`.
   - **typecheck**: `boardsmith typecheck`.
   - **build**: `boardsmith build`.
   - **validate**: `boardsmith validate`, after the build.
   - **verbs**: every move the rules define is made by at least one test, with `table.play(seat, 'move')` (or `world.play` for a world), or a helper of your own under `tests/` that passes the move name to one. Calling the rules' functions directly does not count.
3. It records the result for that commit in `.boardsmith/verify/`.

`boardsmith publish` refuses unless the commit it would publish has a passing `boardsmith verify` result on a clean tree. `boardsmith publish --preview` needs only a build and `boardsmith validate`, which it runs itself. `boardsmith verify --check` runs nothing and says whether the current commit has one.
