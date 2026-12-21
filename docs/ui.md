# The game page

BoardSmith builds every game's page itself. You write no `index.html`, no `main.ts` and no `App.vue`. A game with only rules is playable as soon as it builds; a board is one optional Vue component, `src/ui/Board.vue`, that sits beside the Action Panel.

This page covers what the page shows, how a board shares a move with the Action Panel, the `useSeat` API, styling, and playing on a phone. Rules are in [Writing rules](./rules.md); testing a board is in [Testing](./testing.md).

## What BoardSmith builds

`boardsmith build` writes the page to `dist/ui/index.html` (a world's page is `dist/ui/world.html`; a game with a tutorial also gets `dist/ui/tutorial.html`, see [Tutorials](./tutorials.md)). `boardsmith dev` serves the same page.

With no board, the page shows:

- **The game's state**: every top-level field of the seat's view, as `name` and its JSON. Ugly, but complete, so a game can be played and tested from its rules alone.
- **The Action Panel**, described below.
- **The message log**: the lines the rules `log`, only those addressed to this seat, oldest first.
- **An ending line** once the game is over (see [Game over](#game-over)).

With a board, the board takes the place of the state list. The Action Panel and the log are always there.

Do not put an `index.html` (or `world.html`, or with a tutorial `tutorial.html`) in the project root. `boardsmith dev` and `boardsmith build` refuse one, because BoardSmith's own page would be shown instead.

## The Action Panel

The Action Panel is the text panel every seat plays from. It lists the seat's moves as buttons, in each move's `order` (lowest first), with each move's `prompt` beside it. Moves with no `group` come first; each `group` follows under its name as a heading, where its first move sorts.

- An **available** move is a plain button. Pressing it starts the move.
- An **unavailable** move (its seat is in `who`, but `when` returned a reason) is listed with `aria-disabled` and its reason beside it. Pressing it shows the reason as the panel's error.
- A move the seat is not in `who` for is not listed.

Once a move is started, the panel shows its label and the prompt of the pick it needs next (or the pick's name when it has no prompt), then controls for that pick:

| Pick | Controls |
|---|---|
| `choose` | One button per option. |
| `chooseMany` | A checkbox per option, "Choose min to max", and **Done**, enabled when the count is in range. |
| `number` | A number field with the pick's min and max, and **OK**. |
| `text` | A text field with the pick's length limits, and **OK**. |

While a path is being built (a `choose` whose options are lists, see [Paths](#paths-and-picks-of-several)) the panel shows "So far:" and the squares chosen. **Back** takes back the last square, mark or pick; **Cancel** drops the move. When the move needs no more picks it is sent.

An option is shown by its value: a string or number as is, a list joined with " → ", an object as JSON. A square name like `c5` reads well; an id like `17` does not, so word such options in a labels file.

### Wording options: `src/ui/labels.ts`

A game may add `src/ui/labels.ts`, exactly that path, whose default export says how the Action Panel words an option. It is handed the move, the pick, the option and this seat's view, typed from the rules, and returns the words, or `undefined` to show the option's value:

<!-- typecheck: game src/ui/labels.ts -->
```ts
import type { OptionLabel } from 'boardsmith/stepped/ui';
import type { Cell, game } from '../rules/index.js';

const NAMES: Record<Cell, string> = {
  a1: 'top left', b1: 'top middle', c1: 'top right',
  a2: 'middle left', b2: 'centre', c2: 'middle right',
  a3: 'bottom left', b3: 'bottom middle', c3: 'bottom right',
};

// For the Three in a Row game below. A game of several moves tells them apart by move and pick.
const label: OptionLabel<typeof game> = ({ option }) => NAMES[option];

export default label;
```

Import the game with `type` only, so no rules code is bundled into the page. For a pick of several (`chooseMany`) the option is one of the options it offers; for a path (a `choose` whose options are lists) it is a whole path, and the "So far:" line hands it the path built so far, which may be shorter than any option (its type allows for that). The page throws if the file has no default export. Like the board, the file is found while `boardsmith dev` runs.

**Undo** shows while the host says the seat may take back its last move (the engine's `canUndo`, sent as the view's `canUndo`), so never to a spectator, at the end of the game, or to a seat whose last move is fenced (see "Undo" in [Writing rules](./rules.md)). It asks the table to take back this seat's last move; if the table refuses after all, the reason shows as the panel's error.

Errors (a refused move, a refused undo, a table that could not be reached) show at the top of the panel with `role="alert"`.

## The rule: every move is in the Action Panel

The Action Panel is always on. Every move a player can make is in the Action Panel. The board may show only state, or offer some of those moves, because a game starts on the Action Panel alone and gains its own board in stages. Whatever the board offers must also be in the panel: a board control is in addition to the panel, never instead of it.

What a board offers must go through the seat it shares with the panel, never around it. The board and the Action Panel read and write the same `Seat` (from `useSeat()`): the same move in progress, the same picks so far, the same highlighted options, the same submit. Start a move on the board and the panel shows its prompt and the options left; pick in the panel and the board's highlights follow. The board and the panel never show different states, because there is only one.

Keyboard and screen-reader players play from the Action Panel. So:

- Never hide the Action Panel, with CSS or anything else, and never cover it. CSS-hiding it still leaves it in the tab order and the accessibility tree, so it is worse than showing it.
- Never offer a move only on the board. If a move cannot be made from the panel, some players cannot make it.
- Never keep a move in progress in board-only state (a `ref` of your own holding "the selected piece"). Use the seat: `pick`, `extend`, `isPicked`.

## Adding a board

The board is `src/ui/Board.vue`, exactly that path, with a default export (every `.vue` file has one). The page looks for that file and nowhere else: `paths.ui` in `boardsmith.json` does not move it, and there is one board per game.

Creating or deleting `src/ui/Board.vue` while `boardsmith dev` runs reloads the page with or without it. Edits to an existing board reach the open page straight away, keeping the game in progress.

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
| `moves` | The seat's moves now, as the panel lists them: `move`, `label`, `prompt`, `group`, `order`, `available`, and `reason` when not available. |
| `making` | The move in progress, or `null`: its `move`, `label`, `picks` so far, `next` (the pick it needs next), `path` (squares of a path so far) and `marked` (options marked so far for a pick of several). |
| `choices` | The options of the next pick still open. While a path is built, only the options that continue it. |
| `error` | Why the last thing this seat tried was refused or could not be sent, or `null`. |
| `playing` | Whether the seat plays. `false` for a spectator and for every seat once the game is over. |
| `start(move)` | Start a move by name, as pressing it in the panel does. |
| `pick(option)` | Pick an option for the move in progress. With no move in progress, starts the one available move whose first pick offers this option, then picks it. For a pick of several (`chooseMany`) it marks or unmarks the option instead. When the move needs nothing more, it is sent. |
| `extend(square)` | Add one square to a path being built (a `choose` whose options are lists). When the path matches exactly one option it is picked; pressing the last square again ends the path there, when that shorter path is an option. With no move in progress, starts the one move whose first pick has a path from this square. |
| `confirm()` | Pick the options marked so far, for a pick of several. |
| `back()` | Take back the last square, mark or pick; with none, stop making the move. |
| `cancel()` | Stop making the move. |
| `undo()` | Take back this seat's last move. A refusal's reason becomes `error`. |
| `isTarget(option)` | Whether `pick(option)` does something now: highlight it. With no move in progress, true for the first-pick options of every available move. |
| `canExtend(square)` | Whether `extend(square)` does something now: highlight it. |
| `isPicked(value)` | Whether this is already part of the move in progress: a pick, a square of the path, or a marked option. Show it as chosen. |
| `isMarked(option)` | Whether this option is marked, for a pick of several. |
| `onEvent(handler)` | Hear each event the rules `emit` to this seat, typed as the game's event union (`GameEvent<typeof game>`). Call it in the board's `<script setup>` and it stops when the board unmounts; it also returns a function that stops it sooner. See [Animations](#animations). |
| `show(view, events)` | Used by the page, not by a board: it hands the seat each new view from the table, and its listeners the events of the move that led to it. |

All of these are reactive: read them in a template or a `computed` and the board follows every change.

`pick`, `extend`, `isTarget`, `canExtend` and `isPicked` take only values some move of the game can pick: `seat.pick('z9')` on a game whose cells are `a1` to `c3` is a type error, as is `seat.start('jump')` on a game with no `jump` move.

Two moves whose first picks offer the same option cannot be started from the board by that option: `pick` sets the error "A and B can each start with this. Choose which move in the action panel." Start one in the panel (or with `start`) and the board's clicks then go to it.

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
import { defineSchema, nextSeat, rulesFor, value } from 'boardsmith/stepped';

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
  winner: value<number | null>(),
  over: value<boolean>(),
});

const rules = rulesFor(schema);

const place = rules
  .move({ label: 'Place a mark', who: (state) => (state.over ? [] : state.turn) })
  .choose('cell', ({ state }) => CELLS.filter((cell) => !(cell in state.marks)), 'Choose an empty square')
  .apply(({ draft, picks, seat, log }) => {
    draft.marks[picks.cell] = seat;
    log(`Seat ${seat} marked ${picks.cell}.`);
    if (LINES.some((line) => line.every((cell) => draft.marks[cell] === seat))) {
      draft.winner = seat;
      draft.over = true;
    } else if (Object.keys(draft.marks).length === CELLS.length) {
      draft.over = true;
    } else {
      draft.turn = nextSeat(seat, 2);
    }
  });

export const game = rules.game({
  name: 'Three in a Row',
  players: { min: 2, max: 2 },
  setup: () => ({ marks: {}, turn: 1, winner: null, over: false }),
  moves: { place },
});
```

The board draws the grid, highlights the squares the seat may pick now, and picks a square on a press. It keeps no state of its own:

<!-- typecheck: game src/ui/Board.vue -->
```vue
<script setup lang="ts">
import { computed } from 'vue';
import { useSeat } from 'boardsmith/stepped/ui';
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

### Paths and picks of several

A `choose` whose options are lists (a checkers jump `['e5', 'g3']`, a route) is built square by square: call `seat.extend(square)` on a press and highlight with `seat.canExtend(square)` and `seat.isPicked(square)`. The panel shows "So far:" and the paths still open. When the press is on something that is itself a pick (a piece whose id is the first pick), pick it instead:

```ts
function pressed(square: string): void {
  const piece = pieceAt.value.get(square);
  void (piece !== undefined && seat.isTarget(piece.id) ? seat.pick(piece.id) : seat.extend(square));
}
```

For a `chooseMany` pick, `seat.pick(option)` marks and unmarks, `seat.isMarked(option)` shows the marks, and `seat.confirm()` sends them. The panel's checkboxes and **Done** follow the same marks.

## Styling and layout

The page sets these, and a board works inside them:

- **Layout.** The board comes first, then a side column (at least 16rem wide) holding the ending line, the Action Panel and the log. They sit side by side when the window is wide enough for both, and the side column wraps below the board when it is not, which on a phone it is not. The page has 1rem padding and 1rem gaps. The page never scales the board: size it yourself.
- **Theme tokens.** The page loads BoardSmith's theme as CSS custom properties named `--bsg-*` on the root: colours (`--bsg-bg`, `--bsg-surface`, `--bsg-surface-2`, `--bsg-surface-3`, `--bsg-ink`, `--bsg-ink-2`, `--bsg-line`, `--bsg-accent`, `--bsg-danger`, `--bsg-ok`, `--bsg-warn`, `--bsg-seat-1` to `--bsg-seat-6`, see "Seat colours" below), spacing (`--bsg-s1` to `--bsg-s6`), radii (`--bsg-r-sm`, `--bsg-r-md`, `--bsg-r-lg`), type (`--bsg-font`, `--bsg-text-xs` to `--bsg-text-2xl`) and `--bsg-tap-min`. Colour the board with them, not with fixed colours. The page sets no font of its own, so give the board `font-family: var(--bsg-font)` if it shows text. The host may send its own theme and a light or dark scheme; with none, the tokens follow the device's light or dark setting. A board drawn in tokens follows both. To give the game its own colours, set the tokens in a stylesheet the board imports, once per scheme, under the four selectors the page's light and dark follow: `:root` (dark, the default); `:root:not([data-theme])` inside `@media (prefers-color-scheme: light)` (light); `html[data-theme="light"]`; `html[data-theme="dark"]`.
- **Scoped styles.** Put the board's CSS in `<style scoped>` in `Board.vue`. The Action Panel's classes (`bs-stepped-panel*`) and the page's (`bs-stepped-table*`) are not an API: do not style or hide them.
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

Give at least one colour per seat the game can have, each with its own id and its own `hex` of `#` and six hex digits. `boardsmith build` refuses any other palette, and carries this one into the manifest. The platform's lobby offers these colours, and its host sends each seat's choice in the page's theme as `--bsg-seat-N`, so a board drawn in those tokens shows the chosen colours with no code of its own. The rules never see the palette, so a log line names a seat (`Seat 2 jumped.`), not a colour. `boardsmith dev` offers no choice: its seats keep the theme's colours. Only a table game takes `colorPalette`: a world seats players as they arrive, and a real-time game's page never receives a choice.

## Playing on a Phone

Most players will hold a phone **upright in one hand** and play with one thumb, on a screen about 390 by 844 CSS pixels. Design the board for that first, then let it grow on a wider screen, rather than shrinking a desktop layout.

### Keep the board and the panel on one screen

On a phone the side column wraps below the board, so a tall board pushes the Action Panel, and the moves in it, off the bottom of the screen. Size the board from the screen's height as well as its width, so the board and the first moves of the panel fit together without scrolling:

```css
.board {
  width: min(100%, 55dvh);
}
```

In a tutorial the step bar above the page takes some of the height too. Keep what a player needs every turn (their hand, whose turn it is, the score) on the board itself, near the panel; put rarely read detail lower down.

Text on the board must be readable at phone width without pinching or scrolling sideways. A card's rules text that does not fit belongs in the view on a press (or in the log), not in a smaller font.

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

Make every move a board offers work with a single press: a `@click` that calls `seat.pick` or `seat.extend` works for a finger, a mouse and a pen alike. `boardsmith/stepped` has no drag and drop. A move that takes two presses (a piece, then a square) is two picks, which the seat already tracks; show the first press with `seat.isPicked` so the player sees it took.

Do not set `touch-action` on large containers: it turns off scrolling and zoom over the whole area.

### Hover is a bonus, never the only way

A tapped element keeps `:hover` until the next tap somewhere else, so a hover style sticks on a phone. Put every hover style behind `@media (hover: hover)`:

```css
@media (hover: hover) {
  .board__cell:hover { outline: 2px solid var(--bsg-accent); }
}
```

Never show information only on hover. A coordinate, a card's text or why something cannot be chosen must also show on a press, on keyboard focus, or all the time. A `title` tooltip does nothing on touch. The Action Panel already shows each unavailable move's reason as text.

### Edges, notches and safe areas

The page keeps the host's safe areas clear around itself: on Shufflewick it pads its edges by the insets the host sends (`--bsg-safe-top`, `--bsg-safe-right`, `--bsg-safe-bottom` and `--bsg-safe-left`, `0px` until it does), and draws the host's bar (home, help, chat, leave) at its top when the host offers one. `env(safe-area-inset-*)` cannot be trusted inside the game's frame. Keep the board in the page's normal flow, inside its 1rem padding, and do not pin anything (`position: fixed`) to the frame's edges, where a notch, a rounded corner, the home indicator or Shufflewick's bar could cover it.

### Test it in a narrow window

While you build, run `boardsmith dev` and look at each seat's tab in the browser's device mode at 390 by 844, upright, and also turned (844 by 390). Check that:

- the page does not scroll sideways,
- the board and the panel's moves show together without scrolling,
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

## Game over

The game is over when no seat is offered any move and the game waits on no platform work. Then every seat only watches: the panel lists no moves and shows no Undo, and the page shows "The game is over." The page names the winners ("Seat 2 won.") the host sends, which `boardsmith dev` and the platform take from the game's `result` (see "How a game ends" in [Writing rules](./rules.md)); a draw, or a game with no `result`, names none. Show more of the outcome on the board yourself, from state the rules keep (such as `winner` above).

## Animations

A board animates from the events the rules `emit` (see [Events and the message log](./rules.md#events-and-the-message-log)). `seat.onEvent` hands it each event addressed to its seat, typed from the rules, once, as the view the move led to is shown:

```ts
const seat = useSeat<typeof game>();
seat.onEvent((event) => {
  if (event.type === 'played') flyCard(event.card, event.by);
});
```

The new view is already in `seat.view` when the handler runs, and Vue has not yet redrawn the board, so the handler can still measure where pieces were. An event comes only with the move that emitted it: a view the host sends again (after a reload, say) carries none, so the board must draw right from the view alone. The tutorial page sends a step's events the same way, with those of the scripted moves after it, and `boardsmith dev` sends each move's events, a bot's and the platform's work included.

For a change of view that no event names, use CSS transitions on the board's own elements.

## What the page does not do

- No more than one board, no other UI entry point, and no other paths than `src/ui/Board.vue` and `src/ui/labels.ts`.
- No drag and drop helper.
