# The game page

BoardSmith builds every game's page itself. You write no `index.html`, no `main.ts` and no `App.vue`. A game with only rules is playable as soon as it builds. Whatever the page shows of the game's own, a board first of all, goes through one optional file, `src/ui/index.ts`, and BoardSmith's shell draws it with the players, the log and the Action Panel.

This page covers what the page shows, how a board shares a move with the Action Panel, the `useSeat` API, styling, playing on a phone, and the messages the page and its host send each other. Rules are in [Writing rules](./rules.md); testing a board is in [Testing](./testing.md).

## What BoardSmith builds

`boardsmith build` writes the page to `dist/index.html` (a world's page is `dist/world.html`; a game with a tutorial also gets `dist/tutorial.html`, see [Tutorials](./tutorials.md), and one that a single player can play gets `dist/solo.html`, see [Playing solo](#playing-solo)). `boardsmith dev` serves the same page.

The page is BoardSmith's game shell, the same one every engine's game is drawn in, a real-time game's included. It shows:

- **The board**: the one the game gives [`defineUi`](#the-games-own-ui-srcuiindexts), or with no board the table BoardSmith draws from the rules (see [The table BoardSmith draws](#the-table-boardsmith-draws)).
- **The players**: a card for each seat the host names, with "(You)" on the seat this page shows and the game's player stats when it has them (see [The players](#the-players)).
- **The message log**: the lines the rules `log`, only those addressed to this seat, newest first. A player who has scrolled down to older lines keeps their place when a line arrives.
- **The Action Panel**, described below, under the board while it is open.
- **The menu**: **Actions**, which opens and closes the Action Panel, the game controls (Reduce motion, Sound and Volume, and the game's own [preferences](#game-preferences)), and the host's items (home, help, chat, leave) when the host offers them.
- **An ending line** over the board once the game is over (see [Game over](#game-over)).

On a window 640px wide or wider, the players, the log and the menu are in a sidebar on the left, which the player can fold to a rail of tokens. Below 640px, a strip across the top shows each seat's token and one menu button, whose badge counts new log lines and the host's unread chat; the button opens the menu in the strip's place, above a drawer with the players and the log.

Do not put an `index.html` (or `world.html`, or a `tutorial.html` or `solo.html` where the build writes one) in the project root. `boardsmith dev` and `boardsmith build` refuse one, because BoardSmith's own page would be shown instead.

## The table BoardSmith draws

A game with no board gets one from its rules once they give a zone a kind or a pick a zone (see [Names and kinds](./rules.md#names-and-kinds-a-table-with-no-board-of-its-own)). The other seats sit around the top in turn order, what everyone shares is in the middle, and the player's own hand is at the bottom, near the thumb. A face-down deck and another seat's hand show a count.

It offers the moves through the same seat as the Action Panel, so the two always agree. A piece or cell the player may pick is ringed and is a button, for a press, a tap or the keyboard; a line over the hand names the move it starts, and holds the moves that start on no piece, the picks that are nowhere on the table, **Back** and **Undo**. Every move can be made there, so the panel starts closed.

A game whose rules give no zone a kind is drawn as its fields in words instead, such as "Stones 15", with the panel open. A board of the game's own takes the place of either.

## The game's own UI: `src/ui/index.ts`

`src/ui/index.ts`, exactly that path, default-exports what `defineUi` returns. A table game, a world and a real-time game all write it; this page covers the first two, and [Real-time games](./realtime-games.md#the-page) the third. For the Three in a Row game below:

<!-- typecheck: game src/ui/index.ts -->
```ts
import { defineUi } from '@boardsmith/engine/ui';
import type { Cell, game } from '../rules/index.js';
import Board from './Board.vue';
import Stats from './Stats.vue';
import preferences from './preferences.js';

const NAMES: Record<Cell, string> = {
  a1: 'top left', b1: 'top middle', c1: 'top right',
  a2: 'middle left', b2: 'centre', c2: 'middle right',
  a3: 'bottom left', b3: 'bottom middle', c3: 'bottom right',
};

export default defineUi<typeof game>({
  board: Board,
  handles: ['place'],
  labels: {
    move: ({ view }) => (Object.keys(view.data.marks).length === 8 ? 'Place the last mark' : undefined),
    option: ({ option }) => NAMES[option],
  },
  stats: Stats,
  preferences,
});
```

Every entry is optional, so most games start with `defineUi<typeof game>({ board: Board })`:

| Entry | What it is |
|---|---|
| `board` | The board component. See [Adding a board](#adding-a-board). |
| `handles` | The moves the board makes whole, given only with a `board`. See [Moves the board handles](#moves-the-board-handles-handles). |
| `labels` | How the Action Panel words the game. See [Wording moves, prompts and options](#wording-moves-prompts-and-options-labels). |
| `stats`, `details` | What each player's card shows. See [The players](#the-players). |
| `sidebarStartsCollapsed` | `true` starts the sidebar folded to its rail, for a board that wants the width; the player can still open it. |
| `preferences` | The game's own settings. See [Game preferences](#game-preferences). |

`<typeof game>` types every entry from the rules, so a move, a pick or an option the rules do not have fails `boardsmith typecheck`. Import the game with `type` only, so no rules code is bundled into the page. The components may have any names; only `src/ui/index.ts` is looked for. `boardsmith dev` and `boardsmith build` refuse a project with code in `src/ui` and no `src/ui/index.ts`, since nothing would show it.

Creating or deleting `src/ui/index.ts` while `boardsmith dev` runs reloads the page with or without it. Edits to a component reach the open page straight away, keeping the game in progress.

## The Action Panel

The Action Panel is the text panel that holds every move a seat has. **Actions** opens it under the board, and its **X** closes it; while it is closed it takes no room at all. **Actions** is always there, by mouse, touch and keyboard, whatever the board does or claims to do: in the menu, and over the board's top-left corner while the board has [hidden the page's chrome](#hiding-the-pages-chrome-usehidechrome) (on a phone the menu button stays instead). The player's choice is kept for every game they play on BoardSmith, from one turn and one game to the next; the host may say whether it starts open for a player who has never chosen.

Unless the board has hidden the chrome, the page keeps the panel open, and offers no way to close it, while the board cannot offer every move the seat has now:

- the game has no board and its rules give nothing a kind, or its board threw while drawing (the page then says so over the game's state);
- the seat is offered an available move `handles` does not list (below), or is making one.

Once that passes, the panel goes back to what the player chose. A board that handles every move the seat is offered starts with the panel closed, so the board has the screen.

The panel lists the seat's moves as buttons, in each move's `order` (lowest first), and a move with a `prompt` has a "?" beside it that opens the prompt as a tip, on hover, a tap or the keyboard. Moves with no `group` come first; each `group` follows under its name as a heading, where its first move sorts.

- An **available** move is a plain button. Pressing it starts the move.
- An **unavailable** move (its seat is in `who`, but `when` returned a reason) is listed with `aria-disabled`, and its "?" opens the reason above the prompt. Pressing the move shows the reason as the panel's error.
- A move the seat is not in `who` for is not listed.

Once a move is started, the panel shows its label and the prompt of the pick it needs next (or the pick's name when it has no prompt), then controls for that pick:

| Pick | Controls |
|---|---|
| `choose` | One button per option. |
| `chooseMany` | A checkbox per option, "Choose min to max" (or "Choose n" for an exact count), and **Done**, enabled when the count is in range. |
| `number` | A number field with the pick's min and max, and **OK**. |
| `text` | A text field with the pick's length limits, and **OK**. |

While a path is being built (a `choose` whose options are lists, see [Paths](#paths-and-picks-of-several)) the panel shows "So far:" and the squares chosen. **Back** takes back the last square, mark or pick; **Cancel** drops the move. When the move needs no more picks it is sent.

An option is shown by its value: a string or number as is, a list joined with " → ", an object in words ("Name mill, Minimum 3"). A square name like `c5` reads well; an id like `17` does not. When the pick names its `zone` (see [Picks](./rules.md#picks)), an id is shown as its piece's name; for anything else, word the option with `labels`.

### Wording moves, prompts and options: `labels`

`labels` says how the Action Panel words the game. Each of its three words, all optional, is handed this seat's view, typed from the rules, and returns the words, or `undefined` to keep what the rules say:

- `move` words a move's name, in the list of moves and while it is being made, handed the move. Use it when what a move does changes with the state, as when an upgrade replaces it.
- `prompt` words the prompt of the pick a move needs next, handed the move, the pick and the picks made so far. Without it the panel shows the rules' prompt, or the pick's name.
- `option` words an option of a pick, handed the move, the pick, the option and the picks made so far, as when an option's price depends on an earlier pick. Without it the panel shows the piece's name, or the option's value.

It may also name, in `destructive`, the moves the panel draws as destructive, such as one that ends a player's game for good: `destructive: ['concede']`. Each is drawn with a ring, a warning sign and words for a screen reader, on the theme's `--bsg-destructive-surface` and `--bsg-destructive-ink`, so it stands apart from the moves beside it by more than colour. It changes only how the move is drawn: the rules still decide whether it may be made.

For a pick of several (`chooseMany`) the option is one of the options it offers; for a path (a `choose` whose options are lists) it is a whole path, and the "So far:" line hands it the path built so far, which may be shorter than any option (its type allows for that). Write a seat as `Seat ${number}` and the panel shows its player's name (see [The players](#the-players)). To keep the labels in a file of their own, type them there: `const labels: Labels<typeof game> = { ... }`, with `Labels` from `@boardsmith/engine/stepped/ui`.

**Undo** shows while the host says the seat may take back its last move (as the rules answered with the last change, sent as the view's `canUndo`), so never to a spectator, at the end of the game, or to a seat whose last move is fenced (see "Undo" in [Writing rules](./rules.md)). It asks the table to take back this seat's last move; if the table refuses after all, the reason shows as the panel's error.

Errors (a refused move, a refused undo, a table that could not be reached) show at the top of the panel with `role="alert"`, and over the board while the panel is closed. The panel shows the same way to a seat the game is not waiting on, so it can still undo and read a refusal; only a seat with an available move gets "your move" on **Actions**.

### Moves the board handles: `handles`

`handles` lists the moves the board makes whole: it can start the move and make every pick it needs, to the last. The panel stays closed for those and opens by itself for any other, so without `handles` it stays open whenever the seat has a move.

List a move only when the board can make all of it. A board that starts a move but leaves a pick to the panel does not handle it, and nor does one that shows a move without offering it. A wrong entry never leaves a player stuck, since **Actions** still opens the panel with every move in it, but they have to think of pressing it. The page never guesses from what the board does.

## The rule: every move is in the Action Panel

Every move a player can make is in the Action Panel. The board may show only state, or offer some of those moves, because a game starts on the Action Panel alone and gains its own board in stages. Whatever the board offers must also be in the panel: a board control is in addition to the panel, never instead of it.

What a board offers must go through the seat it shares with the panel, never around it. The board and the Action Panel read and write the same `Seat` (from `useSeat()`): the same move in progress, the same picks so far, the same highlighted options, the same submit. Start a move on the board and the panel shows its prompt and the options left; pick in the panel and the board's highlights follow. The board and the panel never show different states, because there is only one.

<!-- motion: board-and-panel-in-sync -->
> **Board and panel in sync.** The board and the Action Panel are two views of one move in progress. The move is “Play a card”: choose a card, then a pile of the same suit or rank. The hand is the nine of hearts, the seven of clubs, the two of spades and the king of spades. The board lights up the first three, and the panel lists the same three by name. Picking the seven on the board lights up both piles, and at the same moment the panel asks for a pile and lists both. Back in the panel clears the pick, on the board as well. Picking the nine in the panel lifts it on the board and lights up the left pile, the only one it may go to.

Keyboard and screen-reader players play from the Action Panel: **Actions** is a button, and the panel's moves are buttons and fields. So:

- Never hide the Action Panel or its **Actions** button with CSS, and never cover them. The player opens and closes it with **Actions**, and the page holds it open while the board cannot make a move. CSS-hiding it still leaves it in the tab order and the accessibility tree, so it is worse than showing it.
- Never offer a move only on the board. If a move cannot be made from the panel, some players cannot make it.
- Never keep a move in progress in board-only state (a `ref` of your own holding "the selected piece"). Use the seat: `pick`, `extend`, `isPicked`.

## Adding a board

The board is one Vue component, the `board` of `defineUi`; this page calls it `src/ui/Board.vue`. There is one board per game.

A board takes no props. Everything it needs comes from `useSeat`:

```ts
const seat = useSeat<typeof game>();
```

The board needs only the game's type, so import it with `type`: `import type { game } from '../rules/index.js'`, or `type game` inside the braces beside values. A board may import values from the rules as well (the example below imports the list of squares); they are bundled into the page.

### `useSeat` and the Seat API

`useSeat<typeof game>()` returns the seat this page plays, shared with the Action Panel. Call it in the board's `<script setup>`. Called outside the page (in a component test with no seat provided, say) it throws and says how to provide one.

| Member | What it is for |
|---|---|
| `view` | What this seat sees now: `{ data, derived }`, typed from the rules. `null` until the table first shows the seat. Read it with `seat.view?.data`. |
| `nameOf(seat)` | What the page calls a seat, for a board to write in place of "Seat 2": its player's name, "Sam (seat 2)" for one of two players who share a name, "You (seat 2)" for a player called "You", or "Seat 2" for a seat the host has not named. See [The players](#the-players). |
| `moves` | The seat's moves now, as the panel lists them: `move`, `label`, `prompt`, `group`, `order`, `available`, and `reason` when not available. |
| `making` | The move in progress, or `null`: its `move`, `label`, `picks` so far, `next` (the pick it needs next), `view` (the view the table last checked the picks against, to word them from until it checks them against a newer one), `path` (squares of a path so far) and `marked` (options marked so far for a pick of several). |
| `choices` | The options of the next pick still open. While a path is built, only the options that continue it. |
| `error` | Why the last thing this seat tried was refused or could not be sent, or `null`. |
| `playing` | Whether the seat plays. `false` for a spectator and for every seat once the game is over. |
| `deadline` | When the game's time limit runs out, in milliseconds on this page's clock, or `null` while none runs (see "Timers and idle moves" in [Writing rules](./rules.md)). Count down with `seat.deadline - Date.now()`, from a timer the board sets itself. It is the host's deadline, so a page opened or reloaded mid-window shows the time really left. |
| `holding` | Why the board holds this seat's moves while it plays something back, or `null`. See [Playing a move back](#playing-a-move-back). |
| `start(move)` | Start a move by name, as pressing it in the panel does. |
| `pick(option)` | Pick an option for the move in progress. With no move in progress, starts the one available move whose first pick offers this option, then picks it. For a pick of several (`chooseMany`) it marks or unmarks the option instead. An option the rules list as unavailable (a `choose`'s `when`) is not picked: `seat.error` gives its reason, and the move's `making.next.unavailable` lists each one. When the move needs nothing more, it is sent. |
| `extend(square)` | Add one square to a path being built (a `choose` whose options are lists). When the path matches exactly one option it is picked; pressing the last square again ends the path there, when that shorter path is an option. With no move in progress, starts the one move whose first pick has a path from this square. |
| `confirm()` | Pick the options marked so far, for a pick of several. |
| `back()` | Take back the last square, mark or pick; with none, stop making the move. |
| `cancel()` | Stop making the move, and drop what it was refused. With no move being made, `error` stays for the player to read. |
| `undo()` | Take back this seat's last move. A refusal's reason becomes `error`. |
| `isTarget(option)` | Whether `pick(option)` does something now: highlight it. With no move in progress, true for the first-pick options of every available move. |
| `canExtend(square)` | Whether `extend(square)` does something now: highlight it. |
| `isPicked(value)` | Whether this is already part of the move in progress: a pick, a square of the path, or a marked option. Show it as chosen. |
| `isMarked(option)` | Whether this option is marked, for a pick of several. |
| `onEvent(handler)` | Hear each event the rules `emit` to this seat, typed as the game's event union (`GameEvent<typeof game>`). Call it in the board's `<script setup>` and it stops when the board unmounts; it also returns a function that stops it sooner. See [Animations](#animations). |
| `onHanded(handler)` | Hear the Action Panel hand the pick being made to the board, with the move being made (`making`), to bring the board's options into view and focus the first. Call it in the board's `<script setup>` and it stops when the board unmounts; it also returns a function that stops it sooner. See [Large picks](#large-picks). |
| `boardListens` | Whether a board hears `onHanded`, so the panel offers **Choose on the board**. |
| `handToBoard()` | Hand the pick being made to the board, as the panel's **Choose on the board** does. |
| `hold(reason, playback)` | Hold the seat's moves, the game's result and the host's bots until the `playback` promise settles. See [Playing a move back](#playing-a-move-back). |
| `release()` | End every hold at once. The page calls it when the board cannot be drawn. |
| `show(view, events)` | Used by the page, not by a board: it hands the seat each new view from the table, and its listeners the events of the move that led to it. |

All of these are reactive: read them in a template or a `computed` and the board follows every change.

`pick`, `extend`, `isTarget`, `canExtend` and `isPicked` take only values some move of the game can pick: `seat.pick('z9')` on a game whose cells are `a1` to `c3` is a type error, as is `seat.start('jump')` on a game with no `jump` move.

Two moves whose first picks offer the same option cannot be started from the board by that option: `pick` sets the error "More than one move can start with this. Choose which in the action panel." Start one in the panel (or with `start`) and the board's clicks then go to it.

When this seat's step changes (it made a move, or another seat's move changed what it is offered), a move in progress is dropped and the error cleared. Any other new view keeps the move in progress and asks the table for its options again, since another seat's move may have changed them.

### A seat sees only its view

`seat.view.data` is this seat's view, not the game's state, and its type says so. A field declared `see: 'nobody'` is `{ hidden: true; count: number }`; a `perSeat` field with `see: 'owner'` is `{ mine, others }`, where `others` holds only what other seats show; a `value` with `see: 'nobody'` is not there at all. For a schema with

```ts
hands: perSeat(zone(card), { see: 'owner' }),
```

a board reads its own cards as `seat.view?.data.hands.mine`, and `seat.view?.data.hands.others['2']` is `{ hidden: true, count }`. Reading another seat's cards is a type error, and they are never sent to the page. See "Hidden information" in [Writing rules](./rules.md).

`seat.view.derived` holds the values the rules' `derived.shared` and `derived.mine` compute for this seat.

### A whole small board

Three in a row on a 3 by 3 grid. The rules offer one move with one `choose` pick of a square:

<!-- typecheck: game src/rules/index.ts -->
```ts
import { defineSchema, nextSeat, rulesFor, value } from '@boardsmith/engine/stepped';

export const CELLS = ['a1', 'b1', 'c1', 'a2', 'b2', 'c2', 'a3', 'b3', 'c3'] as const;
export type Cell = (typeof CELLS)[number];

const LINES: readonly (readonly Cell[])[] = [
  ['a1', 'b1', 'c1'], ['a2', 'b2', 'c2'], ['a3', 'b3', 'c3'],
  ['a1', 'a2', 'a3'], ['b1', 'b2', 'b3'], ['c1', 'c2', 'c3'],
  ['a1', 'b2', 'c3'], ['c1', 'b2', 'a3'],
];

const schema = defineSchema({
  // Which seat marked each square; a square nobody marked is not a key.
  marks: value<Record<string, number>>(),
  turn: value<number>(),
});

const rules = rulesFor(schema);

const place = rules
  .move({ label: 'Place a mark', who: (state) => state.turn })
  .choose('cell', ({ state }) => CELLS.filter((cell) => !(cell in state.marks)), 'Choose an empty square')
  .apply(({ draft, picks, seat, log, end }) => {
    draft.marks[picks.cell] = seat;
    log(`Seat ${seat} marked ${picks.cell}.`);
    if (LINES.some((line) => line.every((cell) => draft.marks[cell] === seat))) {
      end({ winners: [seat] });
    } else if (Object.keys(draft.marks).length === CELLS.length) {
      end({ draw: true });
    } else {
      draft.turn = nextSeat(seat, 2);
    }
  });

export const game = rules.game({
  name: 'Three in a Row',
  players: { min: 2, max: 2 },
  setup: () => ({ marks: {}, turn: 1 }),
  moves: { place },
});
```

The board draws the grid, highlights the squares the seat may pick now, and picks a square on a press. It keeps no state of its own:

<!-- typecheck: game src/ui/Board.vue -->
```vue
<script setup lang="ts">
import { computed } from 'vue';
import { useSeat } from '@boardsmith/engine/stepped/ui';
import { CELLS, type Cell, type game } from '../rules/index.js';

const seat = useSeat<typeof game>();

// The view is null until the table first shows this seat its view.
const marks = computed(() => seat.view?.data.marks ?? {});

const symbol = (cell: Cell): string => ({ 1: 'X', 2: 'O' })[marks.value[cell] ?? 0] ?? '';
</script>

<template>
  <div class="board">
    <button
      v-for="cell in CELLS"
      :key="cell"
      type="button"
      class="board__cell"
      :class="{ 'board__cell--target': seat.isTarget(cell) }"
      :aria-label="`${cell} ${symbol(cell) || 'empty'}`"
      @click="seat.pick(cell)"
    >
      {{ symbol(cell) }}
    </button>
  </div>
</template>

<style scoped>
.board {
  display: grid;
  grid-template-columns: repeat(3, minmax(var(--bsg-tap-min), 1fr));
  gap: 4px;
  width: min(100%, 20rem);
}

.board__cell {
  aspect-ratio: 1;
  font-size: 2rem;
  color: var(--bsg-ink);
  background: var(--bsg-surface);
  border: 1px solid var(--bsg-line);
}

.board__cell--target {
  box-shadow: inset 0 0 0 3px var(--bsg-accent);
}
</style>
```

Pressing an empty square starts "Place a mark" and plays it in one press, since the move has one pick. Pressing "Place a mark" in the panel instead shows the same squares as buttons there, while the board keeps them highlighted. Either way the move is the same.

### A move with a second pick, or with none

A move may need a pick that is on no square or card, such as the suit a wild card names. Once the player has made the first pick, `seat.making` says which pick is `next`, so offer its options while it is that one:

```ts
// SUITS is the list the move's `choose` offers, exported by the rules.
const naming = computed(() => SUITS.filter((suit) => seat.making?.next.name === 'suit' && seat.isTarget(suit)));
```

Draw a button for each, which calls `seat.pick(suit)`. A move with no picks, such as drawing a card, has nothing to press on the board, so give it a button that calls `seat.start('draw')`, enabled while `seat.moves` lists the move as `available`.

### Paths and picks of several

A `choose` whose options are lists (a checkers jump `['e5', 'g3']`, a route) is built square by square: call `seat.extend(square)` on a press and highlight with `seat.canExtend(square)` and `seat.isPicked(square)`. The panel shows "So far:" and the paths still open. When the press is on something that is itself a pick (a piece whose id is the first pick), pick it instead:

```ts
function pressed(square: string): void {
  const piece = pieceAt.value.get(square);
  void (piece !== undefined && seat.isTarget(piece.id) ? seat.pick(piece.id) : seat.extend(square));
}
```

For a `chooseMany` pick, `seat.pick(option)` marks and unmarks, `seat.isMarked(option)` shows the marks, and `seat.confirm()` sends them. The panel's checkboxes and **Done** follow the same marks.

### Large picks

A pick of more than 24 options (a strike on any of a large board's spaces) draws only the first 24 in the panel, with a field that narrows the list by the options' labels as the player types (what reads exactly as typed first) and **Show more** for the rest, so every option can still be chosen from the panel. Options marked for a pick of several always show. When the board listens with `seat.onHanded`, the panel also offers **Choose on the board**, which hands the pick to it:

```ts
const first = ref<HTMLElement | null>(null);
seat.onHanded(() => first.value?.focus());
```

The board then takes focus on its first target, and the player picks there as on any pick.

## Asking the page for more

A board, or a component inside it, may call these in its `setup`. All three are from `@boardsmith/engine/ui` and work the same in a real-time game.

### Hiding the page's chrome: `useHideChrome`

A full-screen moment, such as a map or a cutscene, can have the whole page. The players, the log and the Action Panel are hidden while the function returns true:

```ts
const mapOpen = ref(false);
useHideChrome(() => mapOpen.value);
```

The player can still make every move: from 640px up an **Actions** button floats over the board's top-left corner, the first thing the keyboard reaches in the board area, and on a phone the menu button stays. The Action Panel does not open by itself over a hidden page, whatever `handles` leaves out, so hide the chrome only while the board shows the player what to do next.

### Commands in the menu: `useMenuCommands`

The game's own commands, such as centring a map, go in the game controls menu, in a group of their own:

```ts
useMenuCommands(() => [{ label: 'Centre the map', enabled: !centred.value, run: centre }]);
```

`run` is called once the menu has closed. A command changes only the page: a move belongs in the rules, where the Action Panel offers it.

### A passing message: `useToast`

`useToast()` shows a line at the edge of the page for a few seconds, and a screen reader hears it:

```ts
const toast = useToast();
toast.success('Copied the position.');
```

It has `success`, `info`, `warning` and `error`. Anything a player must not miss goes on the board or in the log.

## Styling and layout

The page sets these, and a board works inside them:

- **Layout.** The board fills the area right of the sidebar (below the strip on a phone), scrolling when it is bigger, and the Action Panel opens across the bottom of that area alone, never over the sidebar. The page keeps the bottom of the board clear of the open panel, and reserves no room for it while it is closed. The page never scales the board: size it yourself.
- **Theme tokens.** The page loads BoardSmith's theme as CSS custom properties named `--bsg-*` on the root: colours (`--bsg-bg`, `--bsg-surface`, `--bsg-surface-2`, `--bsg-surface-3`, `--bsg-ink`, `--bsg-ink-2`, `--bsg-line`, `--bsg-accent`, `--bsg-danger`, `--bsg-ok`, `--bsg-warn`, `--bsg-destructive-surface` and `--bsg-destructive-ink` (a destructive move's plate and ink in the Action Panel), `--bsg-seat-1` to `--bsg-seat-6`, see "Seat colours" below), spacing (`--bsg-s1` to `--bsg-s6`), radii (`--bsg-r-sm`, `--bsg-r-md`, `--bsg-r-lg`), type (`--bsg-font`, `--bsg-text-xs` to `--bsg-text-2xl`) and `--bsg-tap-min`. Colour the board with them, not with fixed colours. The page sets no font of its own, so give the board `font-family: var(--bsg-font)` if it shows text. The host may send its own theme and a light or dark scheme; with none, the tokens follow the device's light or dark setting. A board drawn in tokens follows both. To give the game its own colours, set the tokens in a stylesheet the board imports, once per scheme, under the four selectors the page's light and dark follow: `:root` (dark, the default); `:root:not([data-theme])` inside `@media (prefers-color-scheme: light)` (light); `html[data-theme="light"]`; `html[data-theme="dark"]`.
- **Scoped styles.** Put the board's CSS in `<style scoped>` in `Board.vue`. The Action Panel's classes (`bs-stepped-panel*`), the page's (`bs-stepped-page*`) and the shell's are not an API: do not style or hide them.
- **Assets.** Put images and fonts in `public/` and name them by a path relative to the page: `public/cards/ace.png` is `cards/ace.png`, never `/cards/ace.png`. The platform serves a game from a folder of its own, so a path from the site root breaks once published, and `boardsmith validate` refuses one.

### Seat colours

Draw each seat's pieces in its token, `--bsg-seat-N` for seat N: seat 2's in `var(--bsg-seat-2)`. By default each seat has the theme's colour: seats 1 to 6 have one each, and a game for more seats sets the rest in its stylesheet.

To let players choose their colour, list the choices in `boardsmith.json`:

```json
"colorPalette": [
  { "id": "red", "label": "Red", "hex": "#b5544e" },
  { "id": "blue", "label": "Blue", "hex": "#5a7fa8" }
]
```

Give at least one colour per seat the game can have, each with its own id and its own `hex` of `#` and six hex digits. `boardsmith build` refuses any other palette, and carries this one into the manifest. The platform's lobby offers these colours, and its host sends each seat's choice in the page's theme as `--bsg-seat-N`, so a board drawn in those tokens shows the chosen colours with no code of its own. The rules never see the palette, so a log line names a seat (`Seat 2 jumped.`), not a colour. `boardsmith dev` gives each seat a colour from the palette, which its Table setup changes, never two the same, and sends them the same way, so the board shows the lobby's colours. Only a table game takes `colorPalette`: a world seats players as they arrive, and a real-time game's page never receives a choice.

### Game preferences

A setting each player picks for themselves, such as whether battles animate, goes in the game controls menu (the gear), below Reduce motion, Sound and Volume, so the board needs no settings menu of its own. Declare them with `definePlayerPreferences` and give the result to `defineUi` as `preferences`. Keep it in a file of its own, such as `src/ui/preferences.ts`, since the board reads it too:

<!-- typecheck: game src/ui/preferences.ts -->
```ts
import { definePlayerPreferences } from '@boardsmith/engine/ui';

const preferences = definePlayerPreferences('three-in-a-row', {
  markAnimations: { label: 'Mark animations', description: 'Each mark is drawn in stroke by stroke.', default: true },
  markStyle: { label: 'Mark style', options: [{ value: 'chalk', label: 'Chalk' }, { value: 'ink', label: 'Ink' }], default: 'chalk' },
});

export default preferences;
```

The board imports the same object (`import preferences from './preferences.js'`) and reads each value as a ref, so a change in the menu shows on the board at once:

```ts
const markAnimations = preferences.use('markAnimations');
```

The first argument names the game the values are saved under, in the player's browser, so they last from one visit and one game to the next; keep it once players have saved any. Preferences change only how the page looks and sounds to this player: the rules, the host and the other seats never see them.

## Playing on a Phone

Most players will hold a phone **upright in one hand** and play with one thumb, on a screen about 390 by 844 CSS pixels. Design the board for that first, then let it grow on a wider screen, rather than shrinking a desktop layout.

### Keep the board on one screen

On a phone the strip takes the top of the screen, and the open Action Panel covers up to two rows at the bottom of the board area, scrolling when its moves need more. Size the board from the screen's height as well as its width, so it fits between them without scrolling:

```css
.board {
  width: min(100%, 55dvh);
}
```

In a tutorial the step bar above the page takes some of the height too. Keep what a player needs every turn (their hand, whose turn it is, the score) on the board itself; put rarely read detail lower down.

Text on the board must be readable at phone width without pinching or scrolling sideways. A card's rules text that does not fit belongs in the view on a press (or in the log), not in a smaller font.

### A board that fills the board area

A board that covers the whole board area, such as a map the player drags, does not size itself from the screen. Give its outer element `position: absolute; inset: 0`: the board area is the box it fills, so the board runs on behind the open Action Panel and the area never scrolls. A board that scrolls stays in the area's normal flow instead.

The page gives the board `--bsg-board-visible-height`, the height from the top of the board area's content to the first thing covering it from below: the open Action Panel and its close tab or, while the panel is closed, the bottom safe area. Put the board's own controls in a box that tall, so neither covers them, and let presses through its empty part to the board:

```css
.map {
  position: absolute;
  inset: 0;
}

.map__controls {
  position: absolute;
  top: 0;
  right: 0;
  height: var(--bsg-board-visible-height);
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  pointer-events: none;
}

.map__controls > * {
  pointer-events: auto;
}
```

### Tap targets

Anything a thumb must hit is at least `--bsg-tap-min` (44px) on its short side. A dense board may go smaller, never below 24px, and the gap between two targets counts toward that size. Size cells between the floor and their natural size, so a large board stays usable:

```css
.board__cell {
  min-width: max(24px, var(--bsg-tap-min));
  min-height: max(24px, var(--bsg-tap-min));
}
```

The page must not scroll sideways at 390px wide. Use `minmax(0, 1fr)` or `minmax(var(--bsg-tap-min), 1fr)` grid columns and `width: min(100%, ...)`, never a fixed width wider than the screen.

### Every board move is a tap

Make every move a board offers work with a single press: a `@click` that calls `seat.pick` or `seat.extend` works for a finger, a mouse and a pen alike. `@boardsmith/engine/stepped` has no drag and drop. A move that takes two presses (a piece, then a square) is two picks, which the seat already tracks; show the first press with `seat.isPicked` so the player sees it took.

Do not set `touch-action` on large containers: it turns off scrolling and zoom over the whole area.

### Hover is a bonus, never the only way

A tapped element keeps `:hover` until the next tap somewhere else, so a hover style sticks on a phone. Put every hover style behind `@media (hover: hover)`:

```css
@media (hover: hover) {
  .board__cell:hover { outline: 2px solid var(--bsg-accent); }
}
```

Never show information only on hover. A coordinate, a card's text or why something cannot be chosen must also show on a press, on keyboard focus, or all the time. A `title` tooltip does nothing on touch. The Action Panel already shows each unavailable move's reason on a press of the move or its "?".

### Edges, notches and safe areas

The page keeps the host's safe areas clear around itself: on Shufflewick it pads its edges by the insets the host sends (`--bsg-safe-top`, `--bsg-safe-right`, `--bsg-safe-bottom` and `--bsg-safe-left`, `0px` until it does), and draws the host's items in its own menu when the host offers them. `env(safe-area-inset-*)` cannot be trusted inside the game's frame. Keep the board in the board area, in its normal flow or over the whole area as above, and do not pin anything (`position: fixed`) to the frame's edges, where a notch, a rounded corner, the home indicator, the strip or the Action Panel could cover it.

At 640px and wider the button that widens and narrows the players panel sits on the panel's right edge, so it reaches over the board area's top-left corner: 13px in from its left edge (22px on a touch screen), from 14px below the top of the players panel for 26px (44px on touch), which is higher against the board while a notice shows above it. The page gives that reach to the board as `--bsg-rail-toggle-overhang`, which is `0px` below 640px and on a phone held sideways. While the board has hidden the chrome, it is the reach of the 44px **Actions** button in that corner instead, on a phone held sideways too. Pad whatever the board draws in that corner by it rather than copying the numbers:

```css
.board__top-bar {
  padding-left: var(--bsg-rail-toggle-overhang);
}
```

### Test it in a narrow window

While you build, run `boardsmith dev` and look at each seat (open it at `?seat=2`, which seats no bot) in the browser's device mode at 390 by 844, upright, and also turned (844 by 390). Check that:

- the page does not scroll sideways,
- the board fits between the strip and the open Action Panel without scrolling, or, filling the board area, keeps its controls clear of the panel,
- every board target is easy to hit, and highlighted when `seat.isTarget` says so,
- a whole game can be played from the Action Panel alone with the keyboard (Tab and Enter), and
- the board looks right in both light and dark (set the browser's colour scheme).

### Check it on a real phone

The oldest browsers a game supports are Safari 16.4, iOS 16.4, Chrome 111, Edge 111 and Firefox 128. `boardsmith build` rewrites CSS for them where it can, ships JavaScript as written, and fails, naming the file and the code, when the page holds JavaScript or CSS they cannot parse. It checks syntax, not every newer built-in function or CSS feature, so test on the oldest phone you can find, not only on a new one.

`boardsmith dev --lan` serves the dev host to your network and prints its address; open it on a phone on the same network (add `?seat=2` to play another seat). Emulation proves layout, not the device. Before you publish a game with a board, play a whole game on a real iPhone and a real Android phone, held both ways, and check what no emulator shows:

- The notch and home indicator cover nothing you drew.
- A long press on the board does what you expect: no callout, text selection or magnifier on your pieces.
- No hover style sticks after a tap, and nothing shown on hover is missing.
- Every target is easy to hit with a thumb, and the board stays smooth on a mid-range phone.

Before you launch, hand a real phone running the game to five players who do not know it, one at a time, and say nothing. Do not explain the rules, point at a button, or rescue a missed tap. Watch where they hesitate, mis-tap or give up. Fix every spot where two or more of them do, then try those spots again.

## The players

The host names the players. On Shufflewick a seat shows its player's name; `boardsmith dev` names each seat by its number ("Seat 2", "Seat 2 (bot)" for a seat its bots play), and a tutorial names its seats the same way. A seat's token is drawn in its colour, `--bsg-seat-N`, read again when the theme or the light and dark scheme changes; a seat past those the theme colours gets the accent colour, and its token's shape and initial still tell it apart. Two players with the same name are told apart by seat wherever the page names them ("Sam (seat 2)"), and so is a player called "You", so a board can call its reader "You". A spectator's page marks no seat as theirs. In a world the cards list the seats the world holds now, and change as players join and leave.

A board, `stats` or `details` names a seat as the page does with `seat.nameOf(2)`, as in `{{ seat.nameOf(data.turn) }} to play`, and follows the names as they change. A seat the host has not named, such as one of a large world's that nobody holds, is "Seat 2".

The rules never know the names, so what they write says `Seat 2`, and the page shows the name in its place: in a table game's message log, in a refusal, in the reason a move or an option is greyed, and in the words of moves and prompts, whether from the rules or a game's `labels`. It does so for `Seat` or `seat` and a number, when that seat has a name, so say "chair 3" or "row 3" for anything else the game numbers. Words between double quotes stay as written, so put a player's own words in them: `Seat ${seat} said "${picks.text}"`. An option shown by its own value is never changed.

A world's message log keeps "Seat 2", because a world gives a seat somebody has left to the next player, who did not do what its older lines tell.

The names are for display only. They give no seat any view or move: what a seat sees and may do comes from the table, as ever.

The page marks the seats the table waits on: each one with a move open that is not `optional` (see [Move options](./rules.md#move-options)). In the phone strip, the rail and the player cards, each such seat's token is enlarged with a ring that pulses, every one in step when several seats are waited on at once; the other seats' tokens stay at their own size and full strength, so every player can be read. With reduced motion the ring holds still and thick. A screen reader hears "to move" after each waited seat's name. While the table waits on no seat, as when the game is over or the platform runs work, nothing is marked, and a host that sends no list of seats waited on gets no marker. In a game or world where every seat can always act, give `rules.game` or `rules.world` `waitingMarker: false` and the page marks no one.

### Player stats: `stats`

A game where each player has a score, health or gear can show it beside their name, with no room taken from the board: give `defineUi` a component as `stats`. The shell draws it once for each seat the host names: in the phone strip and the collapsed rail beside or under each token with `compact` true, and in each player card (the sidebar, and the phone's drawer) with `compact` false. It takes two props, `seat`, the seat it is drawn for, and `compact`, and reads the viewer's view from `useSeat`, as the board does. For the Three in a Row game above, the squares each seat has marked:

<!-- typecheck: game src/ui/Stats.vue -->
```vue
<script setup lang="ts">
import { computed } from 'vue';
import { useSeat } from '@boardsmith/engine/stepped/ui';
import type { game } from '../rules/index.js';

const props = defineProps<{ seat: number; compact: boolean }>();
const seat = useSeat<typeof game>();

const marked = computed(() => Object.values(seat.view?.data.marks ?? {}).filter((by) => by === props.seat).length);
</script>

<template>
  <span v-if="compact" class="stats" role="img" :aria-label="`${marked} marked`">{{ marked }}</span>
  <span v-else class="stats">{{ marked }} {{ marked === 1 ? 'square' : 'squares' }} marked</span>
</template>

<style scoped>
.stats {
  font-size: 0.8rem;
  color: var(--bsg-ink-2);
}
</style>
```

The view is the viewer's, never the seat's the component is drawn for: a card for another seat can show only what the viewer may see of it (its hidden fields are `{ hidden: true, count }`, see [A seat sees only its view](#a-seat-sees-only-its-view)), and a spectator's page shows what a spectator sees. The shell draws nothing in place of the stats until the viewer's first view comes, again when the host names another viewer, until that viewer's view comes, so a card never shows the last viewer's data, and for a seat that joins a world until a view sent with it at the table comes. A component that throws while drawing shows "The stats could not be drawn." in that seat's place (a red "!" in the strip), logs why, and is drawn again with the next view; the board and the Action Panel carry on. Keep the compact form short: it sits beside a 28px token in the phone strip. Without `stats`, the strip and the cards show only each seat's token and name, at their usual size.

### Player details: `details`

In a player card the stats sit beside the token, which suits a line or two of numbers. Something larger, such as a picture of a player's board or a rack of items, goes in a component given to `defineUi` as `details`. The shell draws it in each open player card (the sidebar, and the phone's drawer), below the token, name and stats and across the card's full width, and never in the phone strip or the collapsed rail. It takes one prop, `seat`, the seat it is drawn for, and reads the viewer's view from `useSeat`. A game may give either, both or neither.

It follows the same rules as the stats: nothing is drawn until a view for the current viewer, with that seat at the table, has come, and a component that throws while drawing shows "The details could not be drawn." in that seat's card, logs why, and is drawn again with the next view. A component that renders nothing, as with a `v-if` on its root that is false, leaves no gap in the card; an empty element does.

## Game over

The game is over once its rules call `end` (see "How a game ends" in [Writing rules](./rules.md#how-a-game-ends)). Then every seat only watches: the panel lists no moves and shows no Undo, and the page shows "The game is over." over the board. The page then names the winners the host sends, which `boardsmith dev` and the platform take from what the rules gave `end`, by the names on their player cards ("Ana and Ben won."). A winner the host lists no name for is "Seat 2". When `end({ winners: [] })` ended it, the page says "Everyone lost."; a draw, and a world that ended, get "The game is over." alone. Show more of the outcome, such as the scores, on the board yourself, from state the rules keep. While the board plays back the last moves (see [Playing a move back](#playing-a-move-back)), the line waits until the playback ends.

## Animations

A board animates from the events the rules `emit` (see [Events and the message log](./rules.md#events-and-the-message-log)). `seat.onEvent` hands it each event addressed to its seat, typed from the rules, once, as the view the move led to is shown:

```ts
const seat = useSeat<typeof game>();
seat.onEvent((event) => {
  if (event.type === 'played') flyCard(event.card, event.by);
});
```

The new view is already in `seat.view` when the handler runs, and Vue has not yet redrawn the board, so the handler can still measure where pieces were. An event comes only with the move that emitted it: a view the host sends again (after a reload, say) carries none, so the board must draw right from the view alone. Events `after` emits as the game is set up, such as a deal, come with the first view of a new game, in `boardsmith dev`, a tutorial and a solo run alike; a game reloaded or gone on with sends none. A world is set up before any seat arrives, so no board hears its setup. The tutorial page sends a learner's move's events the same way, with those of the work, scripted moves and bot moves after it, and `boardsmith dev` sends each move's events, a bot's and the platform's work included.

For a change of view that no event names, use CSS transitions on the board's own elements.

A `boardsmith dev` tab that follows whose turn it is turns the same page to the next seat, so a sound, a transition or an animation the board started for the move plays on. The board stays mounted, so its own refs and watchers live on too: keep nothing in them that only one seat may see, and expect a watcher to run when the two seats' views differ. Following waits for a playback handed to [`seat.hold`](#playing-a-move-back) in an event's handler before it changes seat. A seat chosen in the seat menu loads the page again.

### Playing a move back

A view arrives once its move is made, so a board that plays the move back for a while (a battle fought blow by blow, say) shows the past while the rest of the page is already on the next view. Hand the playback to `seat.hold` from the event handler, with the reason to show:

```ts
seat.onEvent((event) => {
  if (event.type === 'battle') seat.hold('The battle is playing.', playBattle(event));
});
```

Until the promise settles, every move in the Action Panel is greyed with that reason, the board's `isTarget` and `canExtend` are false, a move in progress is dropped, Undo is not offered, the message log and its unread count stay as they were before the move's view came, and the page does not announce the game's result. `boardsmith dev` makes no bot move and runs no platform work while any seat's page holds, and after each view with events it waits for the page to say whether those events started a playback. It stops waiting for a page that has not said its playback ended 10 seconds past the three-minute limit (a phone gone to sleep, say), and says so. Call `hold` in the handler itself, not later, so the host hears of it before its bots move. The tutorial page plays a lesson's bot moves with the learner's, so its bot never waits, but its bar shows a played step's text, progress and result only once the page's playback of that step has ended.

A playback the players may act during names the moves it leaves open:

```ts
seat.hold('The battle is playing.', playBattle(event), { open: ['vote', 'checkIn'] });
```

Those moves stay offered in the panel and on the board, and a move in progress among them is kept; every other move and Undo stay closed, and the log and the result stay held. Such a hold does not hold `boardsmith dev`'s bots or platform work, since the players may move meanwhile too. While several holds run, a move is open only if each of them leaves it open, and `seat.holding` gives the first one's reason and the moves they all leave open.

A hold ends when its promise resolves or rejects (a rejection is logged), after three minutes at most (logged, since the board never ended it), and when the board unmounts: when it cannot be drawn, and when it is replaced or reloaded, as saving the board's file in `boardsmith dev` does. While it holds, the board's `pick` and `extend` are refused with its reason for the moves it closes, and `undo` always is. Several holds may run at once; the panel shows the first one's reason until they have all ended.

## What the page does not do

- No more than one board, and no other UI entry point than `src/ui/index.ts`.
- No layout of its own beside the shell: the board can hide the players, the log and the Action Panel ([Hiding the page's chrome](#hiding-the-pages-chrome-usehidechrome)), but not move them.
- No drag and drop helper.

## Playing solo

`boardsmith build` writes `dist/solo.html` for a table game that takes one player or has a [bot](./bots.md). It is the same page, board and Action Panel, but the game runs in the player's browser with no table and no server: the player holds seat 1, a bot plays every other seat at `medium`, and the game has the fewest seats it takes and every option at its default. You write nothing for it.

- The rules, their work and the bots run in a worker, so the page still answers while a bot searches.
- A bot moves once the board has played the last move back, one move at a time, and several bots with moves to make take turns. After 50 bot moves in a row the bots wait whenever the player has a move too; after 1000, a run the player has no move in stops as one that would never end.
- A time limit runs in the page as it does at a table: when it ends, each seat still offered the idle move makes it. A run that is resumed starts the current limit afresh.
- A seed always deals the same game, and the bots answer the same moves with the same replies, so everyone given one seed plays the same challenge.

A run is its seed and its move list, which the page gives its host after every move, so a player can leave and go on later with nothing kept in the browser (see [the solo messages](#the-host-frame)). `solo.html` plays only in a host's frame. `boardsmith dev` does not serve it: `boardsmith dev --bot 2` plays the same game against the bot.

## The host frame

A host shows a game's page in a frame and talks to it with `postMessage`. Every page, whether a table, world, tutorial, real-time or solo game's, uses the one format described here. `boardsmith dev`, the tutorial page and Shufflewick each do the host's side; a host of your own does the same with `@boardsmith/engine/host`, which has the types, the readers and `framePage`:

```ts
// framePage comes from @boardsmith/engine/host.
const page = framePage(() => frame.contentWindow, 'https://game.example', (message) => {
  if (message.type === 'ready') {
    page.post({ type: 'init', scheme: 'dark' });
    page.post({ type: 'host_chrome', items: ['home', 'leave'] });
  }
});
frame.src = 'https://game.example/index.html';
```

A message is an object with `boardsmith`, the version of the format its sender was built with (`PAGE_FORMAT_VERSION`), its `type`, and the fields below. `framePage` and the page add the version and check every message with `readFromPage` or `readFromHost`: a message without a `boardsmith` field is someone else's and is passed over; one that cannot be read is ignored and the reason logged, and when it is an answer the page asked for, the page takes it as a refusal with that reason, and when it is a `solo_start` for a page with no run, the page answers `solo_failed`; a field the reader does not know is dropped.

**Who hears what.** Any window may frame a page, so the page's first message, `ready`, goes to any origin and says nothing else. The page takes the origin of the first message its parent window answers with, and from then on sends only to that origin and hears only that window on that origin. What it has to say sooner waits for the answer. A host gives `framePage` the origin the game is served from: it hears only the frame's window on that origin, and posts nowhere else, so a frame that has moved to another address gets nothing. Both need an `http:` or `https:` origin, so give a sandboxed frame `allow-same-origin`, and do not frame a game from a page opened from disk. Every host message goes to the page this way, never with a target of `'*'`, since a view is private to its seat and a relay address is a credential.

What a page says comes from the game's own code, so the readers show only that a message has the right form, not that it is true. A host takes a request as coming from the seat it framed the page for, and checks a result it will rank or reward by replaying the moves.

**Starting.** Call `framePage` before the frame loads. The page says `ready` once a second until it is answered, and again after a reload. Each time it does, send everything it needs: `init`, `safe_area`, `host_chrome`, and for a table or world page `roster` and then `game_state`. A page whose host sends no `game_state` waits for it.

**Versions.** A built game's manifest names as `pageFormat` the `version` its page sends and the `oldest` it reads, and `pageFormatProblem(pageFormat)` says why your copy of BoardSmith cannot host it, or gives null. A new message or a new optional field raises the version, and each side passes over what it does not know, so a host runs pages older and newer than itself. A change that is not an addition also raises `FIRST_PAGE_FORMAT`, the oldest version still read. See [The page format version](./engine-contract.md#the-page-format-version).

From every page:

- `ready`: the page is loaded and hears its host. It has no other field.
- `host_action`: `{ action }`, when the player picks one of the bar items `host_chrome` offers. `action` is one of `home`, `help`, `chat`, `messages`, `report_bug`, `leave`, `copy_lesson_link` and `reload_update` (`HOST_ACTIONS`). A page names an action and never a URL; the host decides what it does, and confirms anything that cannot be undone, such as leaving.

To every page:

- `init`: `{ theme, scheme, actionPanel, firstTurnTip }`, each left out to keep what the page has: `--bsg-*` token overrides (seat colours among them), a colour scheme (`light`, `dark` or `auto`), `'open'` or `'closed'` for the Action Panel of a player who has never chosen, and `false` to show no first-turn tip (the tutorial page sends it) or `true` to allow it again. A real-time page has no such tip.
- `safe_area`: `{ top, right, bottom, left }`, the frame's safe areas in CSS pixels, each 0 or more. The page keeps clear of them with its `--bsg-safe-*` insets.
- `host_chrome`: the bar the host offers, which the page draws, so the host draws none. `items` lists the actions it offers now, each once (`[]` for none), with `reload_update` only while an update is waiting. The rest may be left out: `unread`, `{ chat, messages }` counts; `connection`, `good`, `slow` or `lost`; `helpUrl`, where Help opens (an `http:` or `https:` address, only with `help` among the items; without it, Help sends `host_action`); `notice`, a line about pacing or bots at work; and `theme`, `--bsg-*` tokens for the bar alone. Send it again, whole, whenever any of it changes. A tutorial page draws the bar over its steps, and the table page it frames draws none.

From a table or world page:

- `request`: `{ requestId, viewer, op, payload }`, where `viewer` is the roster's `viewer` as the page asked, left out before any roster, and `op` is `nextPick` (`{ move, picks }`, asked only for a pick the view's `offers.first` does not hold), `play` (`{ move, picks, step }`) or `undo` (`{ step }`). The host answers each with `answer` or `unreachable`, and sends the new views first. A host that turns one page to another viewer passes over a request whose `viewer` is the last one's, which the page no longer waits for. The page sets no time limit of its own on an answer, since only the host knows the table is gone.
- `playback`: `{ holding, playing, eventsId }`, after every `game_state` that carries events, and whenever any of it changes. `playing` is `true` while the board plays a move back, and `holding` while that closes every move (see [Playing a move back](#playing-a-move-back)). `eventsId` is the last one a `game_state` brought, left out before the first. After sending a seat's page events, a host makes no bot move until the page answers those events, by their `eventsId`, with `holding: false`; an answer naming older events does not end the wait. The wait runs from when the events were sent, so `holding: true` does not stretch it.
- `game_over_shown`: the page shows the game's result, after any playback of the moves that led to it. A host shows its own game-over card no sooner.

To a table or world page:

- `roster`: `{ viewer, players }`, after `init` and again whenever either changes, such as when a world's seats come and go. `players` lists `{ seat, name }` for each seat the table holds, each seat once, a seat a whole number of 1 or more and a name text that is not blank; the page shows a name as text, never as markup. `viewer` is the seat the page shows, one of those in `players`, or `'spectator'` for a viewer who holds no seat. Before the first, the page shows no players; it never makes up a name. When the viewer changes or a seat joins, send the roster first and the view for it after: the page draws a seat's player stats only from a view that came after the roster that named its viewer and listed the seat.
- `game_state`: `{ view, log, events, eventsId, ending, awaiting, timeLimit }`, the whole of what the seat sees now, never a change to what it had.
  - `view` is `{ data, derived, offers, canUndo }`; a spectator's has no `offers`. `canUndo` is `true` when the rules let the seat take its last move back.
  - `log` is the whole log the seat may read.
  - `events` are those of the move that led to this view, sent once, with `eventsId`, a number of the host's choosing that the page's `playback` gives back. Leave both out of a view sent again.
  - `ending` is `null` while the game goes on, and then what the rules ended it with: `{ winners, scores }`, or `{ draw: true, scores }`, with `scores` left out when the game gives none. A world that ended has no winners: `{ winners: [] }`.
  - `awaiting` lists the seats the table waits on: each with an available move that is not `optional`, the seats a host would ask a bot to move for. The page marks them (see [The players](#the-players)); left out, it marks no one.
  - `timeLimit` is `{ deadlineAt, serverNow, receivedAt }`, or `null` or left out when none runs: when the limit runs out on the host's server clock, that clock when it sent the state, and the host page's clock when the state arrived, kept when the state is posted again. The page sets `seat.deadline` to `deadlineAt - (serverNow - receivedAt)`.
- `answer`: `{ requestId, result }`, where `result` is `{ ok: true }`, with the pick as `next` for a `nextPick`, or `{ ok: false, reason }`, which the page shows as the rules' own refusal. It also refuses a real-time page's `relay_request`.
- `unreachable`: `{ requestId }`, when the host cannot reach the table or the relay: for each request still unanswered when it loses the table, and for any sent after. The page then says the table could not be reached and, unless a newer view has moved the game on, keeps the move being made, so the player can send it again. Never answer a lost table with a refusal.

From a tutorial page:

- `lessons_passed`: the learner has passed every lesson, sent once. The tutorial page is the host of the table page it frames, so your host hears nothing else about the game.

From and to a real-time page, whose game runs in the page itself (see [Running under a host](./realtime-games.md#running-under-a-host)):

- `relay_request`: `{ requestId }`, from the page on every try to reach its relay. Answer it with `relay_address`; with `unreachable` when there is no address to give now, which counts as a failed try; or with an `answer` whose `result` is `{ ok: false, reason }`, which the page shows and does not ask again.
- `relay_address`: `{ requestId, url, names }`, from the host. `url` is a `ws:` or `wss:` address with no `#fragment`, freshly authorised for this one try (a new one-time code, say). `names` is each seat's player name, seat 1 first, one for every seat of the match; `null` names no one, and a name may not be blank. Leave it out to name no seat.
- `game_over`: `{ ending }`, from the page when the game first ends, with the same `ending` a `game_state` has. The page sends it again after a reload, a reconnect or a repair that leaves the match ended, so take a repeat as the same result.

A solo page plays its game in the page itself (see [Playing solo](#playing-solo)). It asks nothing of the host, which starts the run and keeps what the page says; it draws its own players and passes over `roster` and `game_state`. It also sends `game_over_shown`, when the player sees the result:

- `solo_start`: `{ seed, moves }`, from the host. With neither, the page starts a new run; with `seed`, a new run from that seed, such as one every player shares; with both, it resumes a run left before. A page plays one run: it passes over a second `solo_start` unless the run has failed, so answering a repeated `ready` is harmless. To start another run, load the page again in a new frame.
- `solo_progress`: `{ seed, moves }`, from the page after each move, the whole run so far. Keep the last one, and give it back in `solo_start` to resume. `moves` lists what the player and any bots did, in order: `{ seat, move, picks }`, or `{ seat, undo: true }`. The idle moves made when a time limit ran out have `timedOut: true`, one for each seat it ran out for. The work the game waited on is not listed. The run replays exactly in the game version that made it: set the game up with its seed and the fewest seats it takes, then before each entry run any work the game waits on, and make the entry with `play` or `undo`, or for one that is `timedOut` run out the time limit with `expire`, which makes that move and the `timedOut` ones listed after it for the other seats at once. A player who leaves needs nothing more.
- `solo_over`: `{ seed, moves, ending }`, from the page when the run ends, before the board has played the last move back; wait for `game_over_shown` to show a card of your own. The player's score is `ending.scores[1]`, left out when the game gives no scores. Resuming a run that had ended sends it again, so take a repeat as the same result.
- `solo_failed`: `{ reason }`, from the page when it cannot start, resume or go on with the run, such as one saved in an older version of the game. Show the reason, which is written for the player. The host may start a new run in the same page.
