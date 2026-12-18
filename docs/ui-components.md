# UI Components & Composables

BoardSmith provides Vue 3 components and composables for building game UIs. The `boardsmith/ui` package includes everything from high-level shells to low-level animation utilities.

## Core Components

### GameShell

The main wrapper component that provides the complete game UI structure: player panels, game board area, action panel, and game history. It runs inside a host's iframe (`boardsmith dev` locally, Shufflewick in production); opened directly it only says so.

The board itself is not a slot. `GameShell` renders the default UI from the game's registry in `src/ui/uis.ts` (see [Dev-time UI switcher](#dev-time-ui-switcher)) and hands it the props listed under [Board props](#board-props).

A game's `src/ui/App.vue` renders it, importing `GameShell` from `boardsmith/ui`
and `uis` from `./uis.js`. Its template, with two of the shell's slots filled
(`portraitFor` stands for the game's own helper):

```vue
<template>
  <GameShell
    :uis="uis"
  >
    <!-- Custom player stats display. The slot also receives interaction state so a
         player's panel can be actionable (e.g. tap your own ability to use it), not
         just informational: playerSeat (the local seat), isMyTurn, availableActions,
         and actionController. `player` is the panel's player — gate actions on
         `player.seat === playerSeat`. While the player browses history, `player`
         and `players` are as that past position had them, like `gameView`. -->
    <template #player-stats="{ player, players, playerSeat, isMyTurn, availableActions, actionController }">
      <div class="player-stat">
        <span class="label">Score:</span>
        <span class="value">{{ player.score }}</span>
      </div>
      <button
        v-if="player.seat === playerSeat && isMyTurn && availableActions.includes('useAbility')"
        @click="actionController.start('useAbility')"
      >
        Use ability
      </button>
    </template>

    <!-- Content directly BENEATH the seat's identity token, in the card's narrow
         first column — for things that read as part of who the player is (a
         character portrait, a rank pip) rather than as stats. -->
    <template #player-token-extra="{ player }">
      <img class="portrait" :src="portraitFor(player)" alt="" />
    </template>
  </GameShell>
</template>
```

#### Players-panel order

The players panel lists seats **in the order the flow will actually take them**,
not in seat order. Nothing to declare: `eachPlayer` resolves its running order
once per round — applying `direction`, `startingPlayer`, and `filter` — and the
shell reads that back. A rotating dealer, a reversed round, or a round that
skips folded players all read correctly out of the box.

The list is **not** rotated to put the acting player on top. The panel is the one
stable reference surface in the UI: players track opponents by position ("the one
on two cards is second"), and screen-reader users navigate it by index. Moving
every row on every turn costs more than the single wrap it saves when reading
"who's next", so the acting seat is marked in place instead. Rows move only when
the running order itself changes — typically once a round, if the game rotates a
starting player.

Control it with `playerOrder`:

| Value | Behaviour |
|---|---|
| `'turn'` *(default)* | The flow's running order; falls back to seat order when there isn't one. |
| `'seat'` | Plain seat order. The opt-out. |
| `number[]` | An explicit seat order the game supplies. |

```vue
<!-- A co-op whose turn order is each role's printed rank, chosen at setup:
     no eachPlayer frame describes that, so declare it. -->
<GameShell :player-order="playersByRoleRank" ... />
```

Seats you leave out of an explicit array keep their seat-ordered place after the
ones you name — **no seat is ever dropped from the panel**, including one the
round's `filter` excluded. A player sitting the round out still has a name, a
score, and a presence indicator to show.

There is no running order during a simultaneous step (no one is "next"), before
the flow starts, or in a game with a hand-rolled turn structure. All three fall
back to seat order rather than inventing a sequence.

Reordering the panel never changes a player's identity token. The token's shape
comes from the **seat**, so it is the same glyph in the panel, the seat strip,
and the action bar's turn indicator, and it does not change when the running
order rotates. Shape is the identity that survives colour-blindness and
colourless games; it is never positional.

A game's own board draws the same token with `PlayerToken` from `boardsmith/ui`,
so a seat keeps its shape on the board too. Pass `seat` and `name`; `color`,
`size` (px) and `glyph` (text in place of the name's letter, such as the seat
number) are optional.

```vue
<PlayerToken :seat="owner.seat" :name="owner.name" :color="gameView.players[owner.seat - 1].color" :glyph="String(owner.seat)" :size="14" />
```

The glyph's font size is 42% of `size` by default, which is too small to read
on a small piece. Set the CSS custom property `--tok-glyph-size` to a px length
on the token's own class to size it yourself; placement and contrast stay
BoardSmith's. It inherits, so set on a container it overrides every token inside,
whatever its `size`.

```vue
<PlayerToken class="pawn-token" ... :size="14" />
<style scoped>
.pawn-token { --tok-glyph-size: 10px; }
</style>
```

#### Keeping seat cards short

Each seat card is a two-column grid: the identity token, then a name row, the
turn-status sentence, and your `#player-stats` content. A game with rich
per-seat content (portrait, role, rank, an action counter) can run out of
vertical room well before the panel's seat limit, so there are two levers:

- **`#player-token-extra`** puts content under the token, in the narrow first
  column, instead of stacking it below the name row where it costs every card
  its full height.
- **`:show-turn-status="false"`** drops the shell's "Your move" / "{name} is
  playing" sentence. Use it only when your own slot content already states turn
  state for that seat — every other turn cue stays either way: the indicator
  dot, the active-card highlight, the turn-change pulse, and `aria-current`.

#### Marking each card with its player's colour

`:player-color-marks` turns on colour treatments BoardSmith draws on each seat
card, so a player's card reads as theirs at a glance:

```vue
<GameShell :uis="uis" :player-color-marks="['stripe', 'name']" />
```

- **`'stripe'`** draws a stripe in the player's colour down the card's edge,
  with a 1px black or white hairline beside it, whichever contrasts with the
  colour, so the stripe stands out even on a card close to its colour.
- **`'name'`** writes the player's name in their colour where it reads on the
  card at WCAG AA (4.5:1) in the current theme, and in the normal text colour
  where it would not.

A seat with no colour gets neither. These are the only options: the card's
size, layout, font and background stay BoardSmith's, so every game's panel
looks alike.

#### The collapsed panel: `#player-strip-extra`

When the sidebar is collapsed to the desktop rail, and on phones, the panel
becomes the seat strip: one token per seat and no cards, so `#player-stats` and
`#player-token-extra` do not show. For the one number a player needs at a
glance there (HP, say), fill `#player-strip-extra`. It renders under every
seat's token in the rail and beside it in the phone strip, and gets `player` (as
the state on screen has it, like `#player-stats`), `gameView` and `playerSeat`.
The strip shows whose turn it is with a throbbing outline on the acting token
(a still one under reduced motion); its turn sentence is for screen readers only.

```vue
<template #player-strip-extra="{ player, playerSeat }">
  <PlayerHp :seat="player.seat" :viewer-seat="playerSeat" compact />
</template>
```

Keep it small: the rail is about 64px wide and the phone strip is one row.
Pass `phone-strip-extra="below"` to put it under the token on phones too: the strip
gets taller, and six seats with an 18px score each fit in the row. When the
seats do not fit, the strip scrolls and fades the edge with more seats past it.
The token is hidden from assistive tech but your content is not, so give it an
accessible label. It sits outside the strip's live region, so a changing
number does not re-announce the turn sentence. Leave the slot out and the strip
is unchanged.

#### The sidebar can start collapsed

The player collapses the sidebar to the rail with the round arrow button on its
right edge. A game whose players rarely need the full cards can start it there:

```vue
<GameShell :uis="uis" sidebar-starts-collapsed />
```

`sidebarStartsCollapsed` sets only the starting state, default open, and
`WorldShell` and `RealtimeShell` take the same prop. The player can still open the sidebar with
the same button. On phones the sidebar is the one-line strip either way, and
opening it shows the full players and log as before.

#### Turn-change cue

When the turn passes, the newly-active card plays a one-shot ring pulse. It
marks the *transition* — a static highlight alone is easy to miss in a tall
column of near-identical cards, which is exactly when a player misses their own
turn starting. It does not loop: a permanently animating border becomes noise,
and a seat that acts for a long time would never stop. Under
reduced motion (see "Reduce motion" below) the pulse is removed and the standing
high-contrast border carries the cue instead.

The engine helpers behind this are exported if a custom UI wants the same
ordering: `turnSequence(flowState)` and `orderSeatsByTurn(allSeats, sequence)`.
Note that `Game.nextAfter()` is **not** one of them: it is a seat successor,
and it disagrees with the real turn order in exactly the games that need this.

#### Board props

The board component (the registry's default UI, its phone UI on a phone, or
the dev switcher's selection) receives one typed set of props. Declare it by importing the type
rather than restating the list:

<!-- typecheck: board -->
```vue
<script setup lang="ts">
import type { TableBoardProps } from 'boardsmith/ui';
const props = defineProps<TableBoardProps>();
</script>
```

`GameShell` builds the object it binds with the function whose return type is
`TableBoardProps`, so the type is exactly what a table board receives.
`WorldShell` does the same with `WorldBoardProps` for a world's board. Both
extend `BoardBaseProps`, which is what a board that renders in either declares.
A board that reads only some of them can declare `Pick<TableBoardProps, ...>`;
anything it leaves undeclared falls through onto its root element as an
attribute.

`BoardBaseProps`, given by both shells:

| Prop | Type | Description |
|------|------|-------------|
| `gameView` | `GameRootView \| null` | Player-filtered element tree, from the game root down. The root also carries `phase`, `isFinished` and `settings` |
| `players` | `GameContextPlayer[]` | Every seat's player, in seat order |
| `myPlayer` | `GameContextPlayer \| undefined` | This seat's player, or undefined for a spectator |
| `playerSeat` | `number` | This seat; -1 before one is assigned |
| `isMyTurn` | `boolean` | Whether this seat may act now |
| `availableActions` | `string[]` | Actions this seat may take now |
| `actionController` | `UseActionControllerReturn` | The one write path: start, fill, execute, cancel. Read the current selection from `actionController.currentArgs` |
| `disabledActions` | `Record<string, string> \| undefined` | Action name → why it is disabled, for greying a control WITH its reason |
| `formFactor` | `'compact' \| 'medium' \| 'wide'` | The viewport's size tier: compact below 640px, medium below 1024px, wide from there (`BREAKPOINTS`). Updates on resize and rotation |
| `orientation` | `'portrait' \| 'landscape'` | The viewport's shape: portrait when it is at least as tall as it is wide. Updates on rotation |

`TableBoardProps` adds:

| Prop | Type | Description |
|------|------|-------------|
| `state` | `DisplayedGameState \| null` | This seat's frame, `{ flowState, state }`, for the position shown. `state.flowState` is the part of the flow state every seat may see, and `null` while browsing history |
| `isViewingHistory` | `boolean` | True while the player is browsing a past position (see below) |
| `canUndo` | `boolean` | Whether undo is available |
| `undo` | `() => Promise<void>` | Undo to turn start |
| `setBoardPrompt` | `(text: string \| null) => void` | Replace the action bar's prompt with the board's own text; `null` gives it back |

`WorldBoardProps` adds `presence` (the seats awake, or null), `events` (the
narration since the page mounted), `worldName` and `phase`. WorldShell does not
let a board replace its prompt, so a world board is not given `setBoardPrompt`.

#### Time travel: browsing a past position

Clicking a log line puts the shell into a read-only historical view. Your board
is told, and is pre-gated so it cannot act by accident:

- `isViewingHistory` is `true`.
- `gameView` / `state` show the HISTORICAL position, and `state.flowState` is
  `null`: there is no historical flow state to substitute.
- `isMyTurn` is `false`, `availableActions` is `[]`, `disabledActions` is
  undefined and `canUndo` is `false` for the whole browse, the same values the
  auto-UI's Action Panel gets. A control your board gates on those props
  therefore goes inert on its own.

Use `isViewingHistory` for anything the props cannot gate for you — most often to
tell "the game moved" from "the player clicked a log line" when you react to
`gameView` changing. Do not infer the mode from `state.flowState === null`; the
boolean is the stated fact.

#### Undo, rewind, a new game, and an open pick

An undo or rewind replaces the server's runner, and a new game replaces the
game, and either invalidates every element id captured from the old one.
GameShell handles this for you: it cancels the shared `actionController` and
clears board interaction the moment the server reports the replacement
(`PlayerGameState.restoreEpoch` or `PlayerGameState.gameInstanceId` changes),
then re-offers the action from the new position. A board that drives selection through
`actionController` / `useBoardInteraction` needs no watcher of its own — and
should not add one, since a game-specific "is my snapshot stale" fingerprint can
only restate a fact the shell already acts on.

#### Action state (`actionController.currentArgs`)

`actionController.currentArgs` holds the current action's selection values.
**Use it for reading and display only**: every change goes through
`actionController` methods.

**Reading the selection (safe)**
```vue
<template>
  <div
    v-for="card in cards"
    :key="card.id"
    class="card"
    :class="{ selected: actionController.currentArgs.value.card === card.id }"
  >
    <!-- Card shows selected state from ActionPanel selections -->
  </div>
</template>
```

**Modifying selections (use actionController)**
```typescript
// Starting an action with pre-filled values
actionController.start('move', { args: { piece: pieceId } });

// Filling a selection during an action
actionController.fill('destination', squareId);

// currentArgs is read-only: use fill() instead
// actionController.currentArgs.value.destination = squareId;  // Type error
```

**Why not write directly?**

`currentArgs` is typed read-only, so a write is a type error. The controller
tracks which values it has set, and when it fetches choices from the server it
sends only those, which keeps async steps such as `followUp` chains free of
races.

**Board interactions pattern**
<!-- typecheck: board -->
```vue
<script setup lang="ts">
import type { TableBoardProps } from 'boardsmith/ui';

const props = defineProps<Pick<TableBoardProps, 'actionController'>>();

// When user clicks a piece, start the action with that piece pre-selected
function onPieceClick(pieceId: number) {
  props.actionController.start('move', { args: { piece: pieceId } });
}

// When user clicks a destination during an active action
function onSquareClick(squareId: number) {
  if (props.actionController.currentAction.value === 'move') {
    props.actionController.fill('destination', squareId);
  }
}
</script>
```

#### Replacing the action panel

The `action-panel` slot replaces the built-in Action Panel wholesale. It receives
`boardFailed`: true while the board shows its error message instead of drawing,
false otherwise. The built-in panel lists a large pick's candidates while it is
true, rather than handing the pick to a board that is not there; your panel
should do the same.

```vue
<GameShell :uis="uis">
  <template #action-panel="{ boardFailed }">
    <MyActionPanel :list-every-choice="boardFailed" />
  </template>
</GameShell>
```

#### The action bar can start collapsed

The player can collapse the action bar with the round arrow button on its top
edge. Collapsed, the bar is a thin line along the bottom of the screen holding
only the controls menu (the three dots, drawn horizontally) and that button, which
then reads "Actions", and the board gets the rest of the space. A dot on the
button and its spoken label ("Show actions, your move") say when the game is
waiting on this player. The bar opens itself while an action is asking a question
and collapses again after.

A game whose board offers every action, on the phone layout too, can start the
bar collapsed. It needs the game's `preferences` (see
[Player preferences](#player-preferences)), even an empty set, because each
player's choice is saved under that game name:

```vue
<GameShell :uis="uis" :preferences="preferences" action-bar-starts-collapsed />
```

Do not set it for a board that leaves any action to the panel: a closed bar
hides those actions until the player opens it. `boardsmith smoke` warns about
each action it had to start from the panel, at desktop size or on a phone (see
[the smoke test](./browser-testing.md#the-smoke-test-every-game-has-testsbrowsersmokespects)). The automatic UI always starts
open, since its panel is the only way to start most actions. `WorldShell` takes
the same prop.

Where the game starts collapsed, the controls menu offers "Action panel: Open /
Closed", saved for this game in this browser. A host may set the pick for a
player who has not chosen with `actionPanel: 'open' | 'closed'` on its `init`
message, from an account setting; it has no effect on a game that starts open.
`boardsmith dev` sends nothing, so designers see the game's own start. The arrow
button is not saved: it changes the bar for this visit only.

The player can still open and close the bar, and it stays on screen, so the
controls menu and the button stay reachable by keyboard and screen reader, unless
the board hides it (see
[Hiding the chrome to show the field](#hiding-the-chrome-to-show-the-field)).

A game whose board answers every question, confirmation and Cancel itself, by
keyboard and screen reader too, can keep the bar from opening itself:

```vue
<GameShell :uis="uis" :preferences="preferences" action-bar-starts-collapsed :action-bar-opens-for-actions="false" />
```

With `actionBarOpensForActions` set to `false` (default `true`), a bar the player
put down stays down until the player opens it, even while an action is asking a
question; the dot on the button still says when it is their move. A bar the player
left open stays open. `WorldShell` takes the same prop.

#### Player preferences

A game can declare its own preferences, such as turning off battle effects, and
GameShell lists them in the controls menu under "Preferences". Each one is an
on/off switch (`default: true` or `false`) or a pick from a list (`options` and a
`default` that is one of their values), with a label and an optional short
description:

<!-- typecheck: game src/ui/preferences.ts -->
```ts
import { definePlayerPreferences } from 'boardsmith/ui';

export const preferences = definePlayerPreferences('my-game', {
  battleEffects: { label: 'Battle effects', description: 'Bursts and explosions', default: true },
  flicker: {
    label: 'Flicker',
    options: [{ value: 'full', label: 'Full' }, { value: 'slow', label: 'Slow' }],
    default: 'full',
  },
});
```

Pass them to the shell:

```vue
<GameShell :uis="uis" :preferences="preferences" />
```

and read a value anywhere in the UI. `use` returns a ref that updates the moment
the player changes the setting, typed from the declaration:

```ts
// preferences comes from './preferences'
const battleEffects = preferences.use('battleEffects'); // Ref<boolean>
const flicker = preferences.use('flicker'); // Ref<'full' | 'slow'>
```

Values are saved in this browser's localStorage under
`boardsmith-preference:<game>:<key>`, so two games never share a setting, and
they are never sent to the server or other players. A saved value the game no
longer accepts (an option you removed, say) reads as the declared default.
`definePlayerPreferences` throws if the game name is empty or a default is not
one of its options, and `use` throws for a key that was not declared. On/off
preferences are menu checkboxes and list picks are menu radio buttons, so both
work by keyboard and screen reader.

`preferences.seed('flicker', 'slow')` uses a value for this visit while the
player has never chosen one, such as a setting the host sent. It is not saved,
and a value the declaration does not accept is ignored.

`WorldShell` takes the same prop. A world has no turn, undo or zoom, so its
controls menu holds only "Preferences": Reduce motion, Show action help, Sound
and Volume, then the world's own.
Pass them where the world entry mounts the shell, in `src/world-main.ts`:

```ts
render: () => h(WorldShell, { uis, displayName: 'My World', preferences }),
```

#### Reduce motion

Every game also gets a built-in "Reduce motion" item at the top of
"Preferences". It is saved once for all BoardSmith games in this browser
(`boardsmith-preference:boardsmith:reduceMotion`), like the device setting it
stands beside: needing less motion belongs to the player, not to one game.
Motion is reduced while either the device asks for less motion or the item is
on, and both script and CSS follow that one setting:

- `prefersReducedMotion` (from `boardsmith/ui`) reads `true`. `useFLIP` and
  `useFlyingElements` skip their animations.
- GameShell and WorldShell keep the class `bs-reduce-motion` on `<html>`, with
  a page-wide rule that cuts every CSS animation and transition under it to
  near zero. Key a
  reduced-motion CSS rule on it, never on the `prefers-reduced-motion` media
  query, which sees only the device and would keep animating for a player who
  turned the item on:

```css
.bs-reduce-motion .my-spinner {
  animation: none;
}
```

A test refuses any `prefers-reduced-motion` in BoardSmith's own source outside
`src/ui/composables/reducedMotion.ts`, the one place that reads the device setting.
A BoardSmith component whose CSS keys on `.bs-reduce-motion` calls
`syncReducedMotionClass()` in its setup, and a stylesheet's classes are set by a
script that calls it (`drag-drop.css` by `useDragDrop`), so the rule works on a
page with no shell. The call does its work once per page. A test refuses a
component or stylesheet that skips it.

#### Action help

Every game also gets a built-in "Show action help" item in "Preferences", just
after Reduce motion, in both GameShell and WorldShell. While it is on, the
action panel puts a "?" beside each action that has `.help(text)`, and the "?"
shows that text. A disabled action's reason is shown as text in the panel's
"not available yet" row instead. While an action is open, including one the
panel started because it was the step's only action, its "?" sits beside its
prompt. It is on by default and saved once for all
BoardSmith games in this browser (`boardsmith-preference:boardsmith:actionHelp`).
The item is hidden while neither the open action nor any available action has
help text, so it never shows a switch that does nothing. Host teaching lockout
(`teachingDisabled`) does not hide it: help explains the rules, not a good move.

#### Sound

Every game also gets a built-in "Sound" switch and "Volume" slider in
"Preferences", after Show action help, in both GameShell and WorldShell. They
set `audioService` from `boardsmith/client`, which saves them once for all
BoardSmith games in this browser (`boardsmith-audio-enabled` and
`boardsmith-audio-volume`) and which the turn chime follows. A game that makes
its own sound reads `audioService.isEnabled()` and `getVolume()` when it plays
(see [boardsmith/client](./api/client.md#audio-service)).

#### Game commands

A game can add its own one-shot commands to the controls menu, such as "Watch
the last battle". They are listed under "Game", above "Preferences", in both
GameShell and WorldShell. The board that owns the state a command acts on
registers it with `useMenuCommands` in its `setup`:

```ts
// useMenuCommands comes from 'boardsmith/ui'; call it in a board's setup
useMenuCommands(() => [
  { label: 'Watch the last battle', enabled: lastBattle.value !== null, run: replayLastBattle },
]);
```

Each command has a `label`, an optional `enabled` (default true) and a `run`
function. The function you pass is read reactively, so a label or `enabled`
that reads board state follows it. A command is a `role="menuitem"` button; a
disabled one is greyed out and cannot be pressed. Pressing one closes the menu,
returns focus to the menu button, and then calls `run`, so a command that opens
a dialog keeps the focus it moves there. The commands leave the menu when the
board unmounts. `useMenuCommands` works in any board GameShell or WorldShell
renders and in one `renderAsSeat` mounts; called anywhere else it throws.

A command is for doing something once. A setting the player turns on or off
belongs in [Player preferences](#player-preferences).

#### Hiding the chrome to show the field

A board can offer its player a button that hides everything over the field,
such as an eye in its own top bar. The board hides its own HUD and asks the
shell to hide its chrome with `useHideChrome` in its `setup`:

```ts
// useHideChrome comes from 'boardsmith/ui'; call it in a board's setup
const fieldOnly = ref(false);
useHideChrome(() => fieldOnly.value);
```

While the function returns true, the shell hides the players panel (on phones,
the one-line players strip) and the action bar with its toggle and controls
menu, and the board region takes the space they used. The function is read
reactively, so the chrome comes back when it returns false, and when the board
unmounts. Focus inside the chrome moves to the board region, and GameShell
shows the chrome while the player browses history, whose banner is on the
action bar. Otherwise the shell does not show the chrome again by itself, not
even for an action the board starts, so the board must keep its own button to bring it
back on screen and reachable by keyboard. `useHideChrome` works in any board
GameShell or WorldShell renders and in one `renderAsSeat` mounts; called
anywhere else it throws.

#### Holding actions on this screen

Some states exist only on one player's screen, such as watching a battle
replay. While the board is in one, it can hold back the actions it cannot take
part in yet, by name, with a reason, using `useActionHolds` in its `setup`:

```ts
// useActionHolds comes from 'boardsmith/ui'; call it in a board's setup
useActionHolds(() => (replaying.value
  ? { placePack: 'Placing packs waits until the battle playback ends. Skip to end to place now.' }
  : null));
```

The function is read reactively and returns `null` when nothing is held. The shell adds the holds to the
`disabledActions` the Action Panel, the board's `disabledActions` prop and the
action controller already read, so a held action is shown with its reason
exactly like a rule's own `.disabled()` reason (in the panel's "not available
yet" row), and neither the panel nor the
board can start it. When the hold lifts, the action is back at once.

- **It is this screen only.** Nothing is sent to the server and other seats
  see no change. The rules still decide what the server accepts. When an
  action is both disabled by its rule and held, the rule's reason shows.
- **An open action that becomes held is cancelled**, and the hold's reason
  shows as a notice (`toast.info`, and the shell's polite live region, so a
  screen reader hears it), not as an error. Left open, it would wait at a pick the board will not answer
  until the hold lifts. The player did nothing wrong, so `boardsmith smoke`
  does not report it either. The controller exposes the reason as
  `holdNotice`. An action whose submission is already on its way to the
  server is left to finish.
- **The holds lift when the board unmounts.** `useActionHolds` works in any
  board GameShell or WorldShell renders, in one `renderAsSeat` mounts, and
  below a test harness's `provideTableActionWiring` (see
  [useTableActionWiring](#usetableactionwiring)); called anywhere else it throws.

### AutoUI

Automatic UI generation from game state. A production-ready UI for any game — ideal for simple games or as a starting point before investing in a custom UI.

`boardsmith dev` always offers it as `Auto` in the UI switcher. To ship it,
make it the game's default UI in `src/ui/uis.ts`:

<!-- typecheck: game src/ui/uis.ts -->
```ts
import { defaultUI, defineGameUIs } from 'boardsmith/ui';
// AutoUI has its own entry point, so a game with a custom UI never ships it
import { AutoUI } from 'boardsmith/ui/auto-ui';

export default defineGameUIs({ Auto: defaultUI(AutoUI) });
```

The auto-generated UI includes:
- **AutoRenderer**: Selects an archetype template by introspection and renders the game element tree via a ranked-tester renderer registry
- **registerRenderer**: Register a higher-priority renderer for an element type to upgrade the auto-UI in place (no core edits)
- **ActionPanel**: Displays available actions with selection UI
- **Piece details**: a piece is named in full with its game attributes beside it where its row has room. On a board cell, in a hand or in a deck they show in a tip on hover, on tap, and on keyboard focus of the piece or its cell. A space lists its own game attributes beside its name. Every `Space` carries `$type: 'space'` (or its subclass's own), so an empty one is drawn as a space, not a piece
- Ships as your production UI for simple games — no custom UI required

#### The start buttons can be a game-authored hierarchy

By default every available action is one button in a flat row. A game that
offers many verbs at once arranges them with `.group()` and `.order()` on the
action: a group takes ONE button at its parent level and opens onto its members,
with `Back`, the current level's name, `Escape`, and focus restored to the button
that opened it. Only available actions contribute, so an emptied group is simply
not there.

**Opening a group is navigation, not a game command** -- no order submitted, no
turn consumed, no persistent state moved -- and grouping changes neither
executability nor server-side validation. A game that declares no grouping keeps
the flat panel exactly as it is. The same metadata reaches this panel in world
mode, where it matters most. The full rule is in
[Actions & Flow](./actions-and-flow.md#group-and-order-arrange-the-start-buttons).

#### A pick's choices can be grouped too

The same idea works inside one question. `group` on `chooseFrom` or
`chooseElement` puts each choice under a category path, and the panel shows the
categories and the ungrouped choices first. Opening a category shows its
choices, with `Back` and the category's name; it never submits anything, and a
category with no choices does not appear. The board still offers every choice,
so a board click answers the pick whatever category the panel shows. See
[Actions & Flow](./actions-and-flow.md#group-arranges-the-choices-inside-a-pick).

#### The ActionPanel offers hierarchy, never free text

The panel is a hierarchy a person walks with a few buttons. **It has no search
box, no typed coordinate entry and no filter field, and it will not get one.** A
search box is a second enumeration: it has to decide what matches, and the moment
it decides differently from the engine the panel is showing a different game from
the board and the bots.

For the same reason, **the panel never applies a filter of its own.** Hiding an
option the engine allows is a divergence bug, not a layout improvement. Scoping
by selection is authored inside the action system — a first `chooseElement` step
with a dependent `filter` — so the panel, the board and move enumeration all read
one enumeration. See
[Actions & Flow](./actions-and-flow.md#the-panel-offers-hierarchy-never-free-text),
which is where that rule is stated in full.

**Cardinality is the author's to shape**, with `boardRef` (anchor the step on the
board) or `dependsOn` (narrow it with an earlier step).

**What the panel does with a set that is still too large.** Above
`MAX_FLAT_CHOICE_CANDIDATES` (24, in
`engine/element/action-metadata.ts`, beside the code that builds a pick's
candidates — three things read it: this panel, `boardsmith validate`, and
`worldBudgets`, whose own per-selection cap must sit strictly above it), a pick whose
candidates the board ALL offers is handed to the board: the panel keeps the
prompt and renders one control, "Choose on the board (N)", instead of N buttons.
That is an `element`/`elements` pick, or a `chooseFrom` whose every candidate
names its own board element by `id` or `notation` (see `docs/actions-and-flow.md`).
The board is the better surface for a set that size — it draws the candidates in
the geometry the choice actually has.

This is a change of surface, not of content, and three things keep it honest:

- The board offers the identical enumeration. Nothing is dropped, nothing is
  hidden, and the count is stated on the control so a screen-reader user knows
  the size of the choice before walking into it.
- If even ONE candidate lacks a board ref, or the board does not offer it, the
  panel keeps every button, because deferring would leave that candidate
  reachable from neither surface. A board may show only state, so the board
  says what it offers: `useDrawnBoardElements` (installed by the shell, and by
  a test harness's `provideTableActionWiring`) reports
  every element the board draws marked with `candidateAttrs` beside
  `anchorAttrs`, as `useSelectable`, `useSelectableGrid` and the AutoUI
  renderers do, and every pick a surface takes whole with `pickSurfaceAttrs`
  (#1644).
- While the board shows its error message in place of the board (it threw while
  drawing), there is no board to choose on, so the panel lists every candidate;
  it hands the pick back once the board draws again (#1153).
- **Focus goes with the choice** (see "Board keyboard handoff" below). Without
  that the player who pressed the control would be standing on something that
  just unmounted.

A `choice` pick below the threshold, or one with a candidate that names no board
element of its own, is partitioned by `splitAnchoredChoices` instead, which keeps
every choice in the panel.

#### Text and number picks are editors, not buttons

A `text` or `number` pick is the one pick the panel cannot draw as a list, so it
draws a labelled editor: the selection's own prompt as a real `<label>` bound to
the field, the bound as a hint below it, and a submit button.

- **The hint states the bound it has.** `up to 1000 characters` for a field with
  only a maximum, `at least 10 characters` for one with only a minimum, `10 to
  1000 characters` for one with both, and nothing at all for one with neither.
  It is built by `textLengthHint` in `action-panel-helpers.ts` so the single-line
  field and the multiline box cannot drift into two different sentences. It
  replaced an interpolated range that rendered `(?-1000 chars)` for the
  commonest field in the library.
- **The number hint does the same, in numbers.** `1 to 10`, `up to 10`, `at
  least 1`, and `whole numbers` on its own for an unbounded integer pick, from
  `numberRangeHint` in the same file. It replaced `(1-?, integer)`: the same
  interpolated range, with the same question mark where a number belongs, and
  "integer" is a programmer's noun in a sentence a player reads.
- **A multiline field states only its floor there**, because its character count
  already carries the ceiling and where the player stands in it. Two lines saying
  the maximum would be the same fact twice, and the action bar caps its own
  height -- the row it costs is the row the count gets scrolled out of.
- **`multiline: true` on `enterText` draws a resizable box** instead of a single
  line, sized to six rows and growable by the player, plus a live character count
  and an explicit submit button so Enter inserts a newline rather than
  submitting. See
  [Actions & Flow](./actions-and-flow.md#entertext---enter-text). It is
  presentation only, except that it admits line feed and tab: the same value,
  the same bounds, the same validation.
- **A refused value says why.** The panel applies the engine's own
  `textRuleErrors` -- imported, not reimplemented -- so the sentence it shows
  before submitting is the sentence the server would answer with. The message is
  `role="alert"`, associated with the field through `aria-describedby`, and the
  field carries `aria-invalid` while it stands.
- **The count is described, not announced.** It sits in the field's
  `aria-describedby`, so it is read on arrival rather than after every keystroke.
  A live region speaks exactly once, at the character limit, which is the one
  moment a keystroke silently stops working.

This is not a free-text search box and the rule above is untouched: a text pick
is a value the ACTION asked for, enumerated by nothing and matched against
nothing.

#### What the player has entered survives the panel

An editor's value is **not** held in `ActionPanel`. It lives in
`useActionController` as `currentPickDraft`, written with `setPickDraft`, beside
`multiSelectDraft` and for the same two reasons.

- **The panel is unmounted more often than it looks.** Collapsing the action bar
  is a `v-if` swap, not a hidden element, so a ref inside the panel goes with it
  -- and 1,000 characters of empire description went with it silently, from a
  control whose whole promise is that it is reversible.
- **A custom UI can see it.** The two surfaces are two representations of one
  state, and a value only the panel could read was a piece of that state a custom
  UI had no way to show.

**The lifetime is exact.** A draft belongs to one action asking one selection,
and it is stored with that identity and resolved against it on every read. So it
survives any number of collapses and re-renders, and reads as empty the moment
the question changes -- a new action, the next selection, a cancel, a submit. That direction matters as much:
before the draft was reset at all, cancelling a 200-character creed opened a
20-character nickname prefilled and already refusing its own contents.

The refusal message is not part of the draft. It is about the player's last
press rather than anything they wrote, so it does not come back with the value.

**The open level of the action hierarchy is held the same way**, as
`actionMenuPath`. The controller stores an opaque list of group labels and never
reads it -- it does not import the menu model and cannot tell a group from an
action, which is what keeps "opening a menu is not a game command" structurally
true. The panel resolves that path against the menu on every read, so a collapse
of any duration is safe: a group that stopped existing while the bar was down
lands the player on the deepest level that did not.

#### Board keyboard handoff

When the panel hands a choice to the board, the board becomes the only path into
it, so it has to be operable without a pointer.

- `boardInteraction.requestBoardFocus()` asks the board to take focus; it bumps
  the monotonic `boardInteraction.boardFocusRequest` counter.
- AutoUI's `GridBoardRenderer` and `HexBoardRenderer` watch that counter and move
  focus onto their **first valid target for the current pick** — not cell 0. They
  get that from `useSelectableGrid`'s new `isCandidate` predicate, which also
  parks the roving tab stop on a candidate whenever a pick starts. Arrow keys
  then move between cells and Enter chooses, exactly as before.
- `useBoardFocusHandoff` (installed by GameShell for every board, custom ones
  included) is the floor beneath that: if nothing inside the board region took
  focus, it focuses the board's first tab stop. A custom board that wants the
  cursor on a real candidate should watch `boardFocusRequest` itself, which
  pre-empts the fallback.


### Dev-time UI switcher

A game declares every board it has in one file, `src/ui/uis.ts`, and passes
that registry to `<GameShell :uis="uis">`:

```ts
// src/ui/uis.ts: defineGameUIs, defaultUI and devUI come from 'boardsmith/ui',
// and HeirloomTable from './heirloom/HeirloomTable.vue'

export default defineGameUIs({
  HeirloomTable: defaultUI(HeirloomTable),
  Classic: devUI(() => import('./components/CribbageBoard.vue')),
});
```

Exactly one entry is `defaultUI()`: that is the board a production build
renders. `devUI()` entries exist only under `boardsmith dev`.

The default is one responsive board at every size: read the `formFactor` and
`orientation` props to lay it out, rather than a `matchMedia` of your own, so
the board and the shell's chrome always agree on the size. A game that wants a
different board on a phone opts in with at most one `phoneUI()` entry:

```ts
// src/ui/uis.ts: phoneUI also comes from 'boardsmith/ui'

export default defineGameUIs({
  HeirloomTable: defaultUI(HeirloomTable),
  HeirloomPocket: phoneUI(HeirloomPocket),
});
```

The shell renders the phone UI at the compact size (below 640px) and the
default everywhere else, swapping as the viewport crosses the line. It ships,
so like `defaultUI()` it takes the component itself. Under `boardsmith dev`,
choosing the default in the UI dropdown shows what ships (the phone UI on a
phone), and choosing the phone UI by name shows it at any size.
`defaultUI()` takes the board component itself, not a loader and not a bare
functional component (wrap one in `defineComponent`), and refuses a function
both when compiling and when running.

Under `boardsmith dev`, the dev host shows a **UI dropdown** to switch which UI
renders the running game, without restarting. It lists every entry in the
registry, the default first and the rest in declared order, and then **Auto**, the built-in auto-UI, which
`GameShell` adds itself in dev builds. Do not list it in `uis.ts`. A game that
declares its own entry named `Auto` (an auto-UI game whose default IS the
auto-UI) keeps that entry, and no second one is added.

Everything dev-only is gated behind `import.meta.env.DEV`, so a production
`boardsmith build` folds it away: neither `devUI()` boards nor the shell's Auto
entry reach the bundle, JS or CSS (see SHIP-02 and `treeshake-bundle.test.ts`).

### DebugPanel

Development tool for inspecting game state, history, and debugging. `GameShell`
mounts it itself under `boardsmith dev`, where the dev header's Debug button
toggles it, and a production build drops it, its tabs and its styles from the
bundle. A test that drives it imports it from `boardsmith/ui/debug`, not
`boardsmith/ui`, so the barrel never carries its stylesheet into a player bundle.

It can change the live game, to reach a case without playing up to it (#1989).
The Elements tab moves the element picked into any other element (a space, or
a piece that holds cards), and sets the attributes its class lists in
`static debugEditable`, each with the kind of value it takes: `'number'`,
`'text'`, `'boolean'`, or `'seat'` for an attribute holding a Player, such as
`player`, which the panel sets to a seat or none. Naming the kind lets the
panel set an attribute that still holds nothing (#1993):

```ts
class Unit extends Piece<MyGame> {
  health = 3;
  damage?: number;
  static debugEditable = { health: 'number', damage: 'number', player: 'seat' } as const;
}
```

The Controls tab saves the whole game state to a file and loads one in its
place; `boardsmith dev --seed <file>` starts from the same file. Every edit is
a step of the history, so undo and rewind take it back. The dev header's Table
setup starts the game again from a scenario the game declares.

## Game Setup

A game is configured before it starts by its host, not by `GameShell`: the
`boardsmith dev` host's Table setup locally, and ShufflewickPub's lobby in
production. Both read the game options, player options and presets the game
declares, so a game declares them once and never draws a lobby of its own.

## Player Colors

Players automatically receive colors from the engine's color palette. Access them via the `color` property:

```typescript
// In rules code
const myColor = player.color;  // '#e74c3c'

// In UI via gameView
const playerColor = gameView.players[playerSeat - 1].color;
```

### Custom Color Palette

To give players your own colours to choose from, define `colorPalette` in `boardsmith.json`:

```json
{
  "colorPalette": [
    { "id": "fire", "hex": "#ff0000", "label": "Fire" },
    { "id": "ice", "hex": "#0000ff", "label": "Ice" }
  ]
}
```

If `colorPalette` is omitted, the engine's 16 named colours (`DEFAULT_COLOR_PALETTE`: Red, Blue, Green, Yellow, ...) are used. `createTestGame`, `createHeadlessSession`, `boardsmith validate`, `boardsmith simulate`, `boardsmith build` and `boardsmith evolve-bot-weights` seat players in the declared palette too, as the lobby does.

A colour list declared in code (a `color` player option or `gameDefinition.colorPalette`) is never published, so `boardsmith dev` refuses to start unless it matches exactly what the lobby will offer; declare custom colours in `boardsmith.json`'s `colorPalette` instead.

## Helper Components

### AssetImage

The one sanctioned way to render game art. A missing, unresolved, or broken `src`
always leaves the game's own drawn fallback visible; a broken `<img>` never
reaches a player. The real image overlays the fallback only after `@load` fires,
and `@error` reverts to the fallback.

The fallback is your DEFAULT SLOT, because the placeholder that reads correctly
is always the game's own drawn face (a card's rank and suit, a part's name and
roll condition, a piece's glyph) — never something the library could guess at.
The fallback layer is a bare `position: absolute; inset: 0` box, so your slot
content owns its own presentation.

<!-- typecheck: board -->
```vue
<script setup lang="ts">
import { AssetImage } from 'boardsmith/ui';

defineProps<{ artSrc: string | null; cardName: string; rank: string; suit: string }>();
</script>

<template>
  <AssetImage class="card-art" :src="artSrc" aspect-ratio="2 / 3" :alt="cardName">
    <div class="card-drawn">
      <span class="card-rank">{{ rank }}</span>
      <span class="card-suit">{{ suit }}</span>
    </div>
  </AssetImage>
</template>

<style scoped>
/* The wrapper takes your class, so the game rounds its own corners and crops its
   own art. AssetImage clips to the wrapper (`overflow: hidden`). */
.card-art { border-radius: var(--bsg-r-sm); }
.card-drawn { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; }
</style>
```

**Props:**
- `src` (`string | null`, default: `null`) - The resolved asset URL, or null when there is no art (yet)
- `aspectRatio` (string, **required**) - The box both the fallback and the image fill, e.g. `'2 / 3'`. Required because reserving the right box is what makes a later asset swap a zero-layout-change edit. Pass `'auto'` when an ancestor already sizes the art
- `alt` (string, **required**) - Alt text for the image. Required so every call site decides; pass `''` when the fallback slot already carries the same words as visible text

`boardsmith audit`'s asset-reachability scan fails a game that renders art with a
bare `<img>` anywhere in `src/ui`, so this is the only path art takes.

### FlyingCardsOverlay

Overlay for card flight animations between positions. Teleports to body to render above all content.

```vue
<template>
  <FlyingCardsOverlay
    :flying-cards="flyingCards"
  />
</template>
```

### GameOverlay

Modal overlay that stays **constrained within the game content area**, keeping the players panel and ActionPanel accessible. Unlike FlyingCardsOverlay, this does NOT teleport to body.

**How it works:** GameOverlay uses `position: fixed` but renders in-place (no Teleport). When inside GameShell's zoom-container (whose transform makes it the containing block for `position: fixed`), the fixed positioning is trapped within that container.

<!-- typecheck: board -->
```vue
<script setup lang="ts">
import { ref } from 'vue';
import { GameOverlay } from 'boardsmith/ui';

const showModal = ref(false);
</script>

<template>
  <GameOverlay :active="showModal" @click="showModal = false">
    <div class="my-modal" @click.stop>
      <h2>Round Summary</h2>
      <p>Game content here...</p>
      <button @click="showModal = false">Continue</button>
    </div>
  </GameOverlay>
</template>

<style scoped>
.my-modal {
  /* Sticky keeps modal in viewport even if game content is taller */
  position: sticky;
  top: 10px;
  margin: 0 auto;
  max-height: calc(100vh - 150px);
  overflow: auto;

  /* Your styling */
  background: #1a1a2e;
  padding: 20px;
  border-radius: 12px;
  max-width: 500px;
  width: 90%;
}
</style>
```

**Props:**
- `active` (boolean) - Whether overlay is visible
- `backdrop` (boolean, default: true) - Enable backdrop blur

**Events:**
- `@click` - Fires when clicking the backdrop (use `@click.stop` on content to prevent)
- `@closed` - Fires once the fade-out has finished after `active` turns false, or at once if the overlay is unmounted part way through it. It fires only for an overlay that was rendered: setting `active` true and back to false in the same tick shows nothing and fires nothing. An animation handler that shows the overlay should wait for it, so the next animation starts on a clear board:

<!-- typecheck: board -->
```vue
<script setup lang="ts">
import { ref } from 'vue';
import { GameOverlay, useAnimationEvents } from 'boardsmith/ui';

const animationEvents = useAnimationEvents();
const showBanner = ref(false);
let bannerClosed = () => {};

animationEvents?.registerHandler('banner', async (_event, { signal }) => {
  showBanner.value = true;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 2000);
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
  const closed = new Promise<void>((resolve) => (bannerClosed = resolve));
  showBanner.value = false;
  // Skipped: stop here, as a banner skipped before it rendered has no fade-out to wait for.
  if (signal.aborted) return;
  await closed;
}, { skip: 'drop' });
</script>

<template>
  <GameOverlay :active="showBanner" @closed="bannerClosed()">
    <div>Duel Detected</div>
  </GameOverlay>
</template>
```

**Important:**
- Must be rendered inside the board component GameShell mounts from `src/ui/uis.ts`
- Use `@click.stop` on your modal content to prevent backdrop clicks from closing
- Use `position: sticky` on content for tall game boards

### BoardMessage

Transient/ephemeral message anchored to the game board. **This is the standard
primitive for short-lived board indicators** (e.g. "Select a target cell",
"Captures are mandatory").

> **Standard:** Transient board messages MUST use `<BoardMessage>` (or otherwise
> be absolutely positioned within a `position: relative` board container) so they
> **never reflow the board**. An in-flow status element shifts the board up/down
> each time it appears/disappears — this is not allowed.

**How it works:** BoardMessage is absolutely positioned inside the nearest
`position: relative` ancestor (your board wrapper), so showing/hiding it never
changes layout. It is themed entirely with `--bsg-*` tokens, exposes a
`role="status"` `aria-live="polite"` region for screen readers, and disables its
fade transition under reduced motion (`.bs-reduce-motion`). (Distinct from `Toast`, which is
for global, viewport-edge notifications.)

<!-- typecheck: board -->
```vue
<script setup lang="ts">
import { BoardMessage, type TableBoardProps } from 'boardsmith/ui';

defineProps<TableBoardProps>();
</script>

<template>
  <div class="board-wrapper"> <!-- position: relative -->
    <svg class="board">...</svg>
    <BoardMessage :visible="isMyTurn">Select a target cell</BoardMessage>
  </div>
</template>

<style scoped>
.board-wrapper { position: relative; }
</style>
```

**Props:**
- `visible` (boolean, default: true) - Whether the message is shown (toggling fades it without reflow)

## Composables

### useBoardInteraction

Bidirectional interaction between action panel and game board.

```typescript
// useBoardInteraction, createBoardInteraction and provideBoardInteraction come from 'boardsmith/ui'

// In GameShell (provide)
const boardInteraction = createBoardInteraction();
provideBoardInteraction(boardInteraction);

// In GameTable or ActionPanel (inject)
const boardInteraction = useBoardInteraction();

// Check element states
boardInteraction.isHighlighted(element)  // Hovered in action panel
boardInteraction.isSelected(element)     // Currently selected
boardInteraction.isValidTarget(element)  // Valid drop/selection target
boardInteraction.isSelectableElement(element)  // Can be clicked to select

// Trigger selections
boardInteraction.triggerElementSelect(element)

// Drag and drop
boardInteraction.canStartDrag(element)  // False for a disabled candidate, as a click on it chooses nothing; the auto-filled source still drags
boardInteraction.startDrag(element)  // Returns false, starting nothing, when canStartDrag refuses: cancel the browser drag then
boardInteraction.endDrag()
boardInteraction.isDropTarget(element)
boardInteraction.isDraggedElement(element)
```

A custom board or panel is always rendered inside `<GameShell>`, so
`useBoardInteraction()` returns a guaranteed instance. It throws an actionable
error if called outside a `<GameShell>`.
If a component must work without a provider, use `tryUseBoardInteraction()`,
which returns `BoardInteraction | undefined`.

#### Action State Detection

Custom game boards can detect which action is currently being filled in. This is useful when:
- Showing visual feedback based on the active action
- Displaying on-demand choices (e.g., cards drawn when action clicked)
- Customizing the board based on current selection step

<!-- typecheck: game src/ui/action-state.ts -->
```typescript
import { useBoardInteraction, type GameViewElement } from 'boardsmith/ui';
import { computed, watch } from 'vue';

const boardInteraction = useBoardInteraction();

// Current action being filled in (null if none)
boardInteraction.currentAction         // string | null

// Which selection step the player is on (0-based)
boardInteraction.currentPickIndex // number

// Name of the current pick
boardInteraction.currentPickName  // string | null
```

**Example: Detecting when "Hire First Hero" is clicked**

<!-- typecheck: board -->
```vue
<script setup lang="ts">
import { computed, watch } from 'vue';
import { findElement, useBoardInteraction, type GameViewElement, type TableBoardProps } from 'boardsmith/ui';

const props = defineProps<TableBoardProps>();

const boardInteraction = useBoardInteraction();

// Detect when hiring action is active
const isHiringHero = computed(() => boardInteraction.currentAction === 'hireFirstHero');

// Get drawn heroes from game settings (stored by on-demand choices callback)
const drawnHeroes = computed(() => {
  if (!isHiringHero.value) return [];

  const ids = props.gameView?.settings._drawnHeroesForHiring as number[] | undefined;
  if (!ids?.length) return [];

  // Find the elements by ID in the game view
  return ids
    .map((id) => findElement(props.gameView, { id }))
    .filter((hero): hero is GameViewElement => hero !== undefined);
});

// React to action changes
watch(() => boardInteraction.currentAction, (action, prevAction) => {
  if (action === 'hireFirstHero') {
    console.log('Player started hiring a hero');
  }
  if (prevAction === 'hireFirstHero' && !action) {
    console.log('Hiring action completed or cancelled');
  }
});
</script>

<template>
  <div class="game-board">
    <!-- Show drawn hero cards when hiring -->
    <div v-if="isHiringHero && drawnHeroes.length" class="hiring-overlay">
      <h3>Choose a hero to hire:</h3>
      <div class="drawn-heroes">
        <div v-for="hero in drawnHeroes" :key="hero.id" class="hero-card">{{ hero.name }}</div>
      </div>
    </div>
  </div>
</template>
```

> **Note:** Action state is automatically cleared when the action completes, is cancelled, or the turn ends.

### useTableActionWiring

Builds a table's action controller and the board bridge that feeds the board
from it, out of one seat's published state. GameShell calls it, so a game built
on the shell never does. Call it yourself only where you mount a board without
the shell, which in practice means a test (see the a11y floor in
`src/cli/slash-command/bs/build/test.md`).

<!-- typecheck: game tests/wiring.ts -->
```typescript
import { computed, ref, type Ref } from 'vue';
import type { PlayerGameState } from 'boardsmith/session';
import {
  createBoardInteraction,
  provideTableActionWiring,
  useTableActionWiring,
  type TableActionWiringOptions,
} from 'boardsmith/ui';

export function wireSeat(
  seatState: Ref<PlayerGameState | null>, // replaced on every broadcast
  seat: number,
  // How this seat's moves reach the game, e.g. a test session's.
  sendAction: TableActionWiringOptions['sendAction'],
  fetchPickChoices: TableActionWiringOptions['fetchPickChoices'],
  // Bound as the `ref` of the element that holds the board.
  boardEl: Ref<HTMLElement | null>,
) {
  const wiring = useTableActionWiring({
    seatState,
    availableActions: computed(() => seatState.value?.availableActions ?? []),
    isMyTurn: computed(() => seatState.value?.isMyTurn ?? false),
    playerSeat: ref(seat),
    boardInteraction: createBoardInteraction(),
    autoEndTurn: ref(true),
    isViewingHistory: ref(false),
    sendAction,
    fetchPickChoices,
  });
  // The board below injects its board interaction and action holds from this wiring.
  provideTableActionWiring(wiring, boardEl);
  return wiring;
}
```

`provideTableActionWiring(wiring, boardEl)` provides, to the components below, the two
things a board injects from the wiring: the board interaction and the register
`useActionHolds` adds to. It also reports what `boardEl` draws, offers and takes
whole to that board interaction, as the shell reports its own board, so the
harness's panel can hand a long pick to the board (#1678). Call it in the `setup` of the component that renders
your board, and feed the Action Panel `wiring.disabledActions`, which already
carries the board's holds. So a board's holds reach the harness's panel, and
its controller cancels a held draft. The controller is not among them: it is
part of the game context (`GAME_CONTEXT_KEYS.actionController`, which the
Action Panel reads), and a shell provides that context whole.

A harness that puts its board inside a real GameShell (to give the board the
rest of the table's context) still calls it, around the board: the nearest
provide wins, so the board's holds and its board interaction go to the
harness's wiring, and the shell's own panel and controller do not see them,
nor does the shell announce a held draft the harness's controller cancels
(read `wiring.controller.holdNotice` instead). Commands a
board lists with `useMenuCommands` belong to a controls menu, which only
GameShell and WorldShell have, so they go to the shell's menu.

It reads the action metadata, disabled reasons, tutorial step and which game
tree the state came from (`gameInstanceId`, `restoreEpoch`) off `seatState`, so
an undo or a new game cancels an open pick with nothing passed for it. The
bridge underneath is not exported: see the migration guide, contract r106.

### useDragDrop

Composable for drag-and-drop in custom UIs. Call once at setup, get functions that work with any element. ActionPanel automatically orchestrates drag-drop by detecting when drag starts, finding matching actions, and executing on drop.

Drag is pointer-event drag, so it works by mouse, pen and touch (#1605). A press that moves a few pixels starts the drag and a copy of the element follows the pointer; the drop target under it gets `.bs-drop-hover`, and letting go drops there. `drag().props` sets `touch-action: none` on the draggable element only, so the page still scrolls under a finger everywhere else. A press that does not move is a click, and both `drag().props` and `drop().props` carry an `onClick` that chooses the element, so a board wired only with them is played by tap too: tap the piece, then the zone. A tap chooses the innermost candidate under it and goes no further, so a piece inside a zone chooses the piece. Do not add your own click handler beside them, or one tap chooses twice. `drop().props` also writes the target's `data-bs-el-*` anchors, which the drag hit-tests to find it.

#### Quick Start (Recommended)

Use the pit-of-success API with the library's CSS for minimal boilerplate:

<!-- typecheck: board -->
```vue
<script setup lang="ts">
import { computed } from 'vue';
import { findElements, useBoardInteraction, useDragDrop, type TableBoardProps } from 'boardsmith/ui';
import 'boardsmith/ui/animation/drag-drop.css';

const props = defineProps<TableBoardProps>();
const { drag, drop } = useDragDrop();
const board = useBoardInteraction();

const cards = computed(() => findElements(props.gameView, { className: 'Card' }));
const zones = computed(() => findElements(props.gameView, { className: 'Zone' }));

// A candidate of the open pick, an action's first pick when none is open, or the auto-filled card to drag on.
const canDragCard = (cardId: number) =>
  board.isSelectableElement({ id: cardId }) || board.isDraggableSelectedElement({ id: cardId });
</script>

<template>
  <div
    v-for="card in cards"
    :key="card.id"
    v-bind="drag({ id: card.id }, { when: canDragCard(card.id) }).props"
    :class="drag({ id: card.id }, { when: canDragCard(card.id) }).classes"
  >
    {{ card.name }}
  </div>
  <div
    v-for="zone in zones"
    :key="zone.id"
    v-bind="drop({ id: zone.id }).props"
    :class="drop({ id: zone.id }).classes"
  >
    {{ zone.name }}
  </div>
</template>
```

The library CSS provides:
- `.bs-draggable` - cursor: grab, smooth transitions
- `.bs-dragging` - opacity: 0.5, scale(0.95), cursor: grabbing
- `.bs-drop-target` - green highlight with glow

#### Customizing Drag-Drop Styles

Override CSS variables in your game's stylesheet:

```css
:root {
  --bs-draggable-cursor: grab;
  --bs-dragging-opacity: 0.5;
  --bs-dragging-scale: 0.95;
  --bs-drop-target-bg: rgba(236, 72, 153, 0.15);  /* Pink instead of green */
  --bs-drop-target-border-color: rgba(236, 72, 153, 0.6);
  --bs-drop-target-shadow: 0 0 12px rgba(236, 72, 153, 0.4);
}
```

Or use your own class names alongside the library classes:

```css
/* Game-specific styling that extends the library's bs-* classes */
.card.bs-draggable {
  border-color: rgba(236, 72, 153, 0.6);
  animation: pulse-drag 1.5s ease-in-out infinite;
}

.zone.bs-drop-target {
  background: rgba(236, 72, 153, 0.15);
}
```

#### API Reference

| Function | Signature | Description |
|----------|-----------|-------------|
| `drag` | `(ref, options?) => { props, classes }` | **Recommended.** Combined helper for draggable elements |
| `drop` | `(ref) => { props, classes }` | **Recommended.** Combined helper for drop targets |
| `dragClasses` | `(ref, options?) => DragClasses` | Just the CSS classes for draggable elements |
| `dropClasses` | `(ref) => DropClasses` | Just the CSS classes for drop targets |
| `dragProps` | `(ref, options?) => DragProps` | Low-level: just the drag props (`onClick`, and `onPointerdown` and `style` while it may drag) |
| `dropProps` | `(ref) => DropProps` | Low-level: just the drop props (`onClick` and the anchor attributes) |
| `isDragging` | `(ref) => boolean` | Check if element is being dragged |
| `isDropTarget` | `(ref) => boolean` | Check if element is valid drop target |

**DragOptions:**
- `when?: boolean | (() => boolean)` - Condition for enabling drag. When false, the props carry only the click handler and `.bs-draggable` is not applied. A disabled candidate of the pick in progress is never draggable, whatever `when` says, as a click on it chooses nothing; the auto-filled source of the pick still drags on (#1299).

**ElementRef:**
- Can include `id`, `name`, or `notation` to identify the element.
- Matching is **precedence-based**, not OR-based: if `id` is present it is the sole criterion (`name`/`notation` are ignored); otherwise `notation` is tried, then `name`. This prevents duplicate-named elements (e.g. several `'Guards'` pieces) from cross-talking — a ref carrying a precise `id` always resolves to exactly that element. Use `id` for unambiguous selection; reserve bare `name`/`notation` refs for when you genuinely want to match every element sharing that property.
- A board click (`selectElement`) or drag (`startDrag`) starts an action by the same rule: it starts the first action whose first element pick has a candidate that is the ref's element, or whose board ref the element matches as above. So a name-only ref starts an action exactly when the candidate's board ref is that name (#945). With no action open, it reads each available action's first-pick candidates off the seat's state (`actionController.startCandidates`), so this works when a turn offers several actions and opens none, as Chess does (#1192), and asks the server nothing for them. The state carries a first element pick's candidates only when the seat can see every one of them (#1615), and only while every carried first pick fits in 16,384 JSON characters a seat (#2032); for any other element-first action, the client asks the server once per state. Opening an action whose first pick (element or choice) the state carries asks the server nothing.
- In the AutoUI, while a pick is open, a piece standing on a square that is one of that pick's candidates is draggable, and its drag carries the square, so it chooses that square's candidate (#943). Checkers is the case: its move action opens on its own, and each piece's board ref is its square's notation. With no action open, the board offers each action's first-pick candidates the state carries instead, so a piece is clickable and draggable when it, or the square it stands on, can start an action (#1192).

#### Migration from Verbose Pattern

**Before (verbose):**
```ts
const { dragProps, dropProps, isDragging, isDropTarget } = useDragDrop();

const isDragDropCardSelection = computed(() =>
  currentAction.value === 'moveCard' && currentPick.value?.name === 'card'
);

function isCardDragging(cardId) { return isDragging({ id: cardId }); }
function isZoneDropTarget(zoneName) { return isDropTarget({ name: zoneName }); }
```

```vue
<template>
  <div
    v-bind="isDragDropCardSelection && isSelectable(card.id) ? dragProps({ id: card.id }) : {}"
    :class="{
      'is-dragging': isCardDragging(card.id),
      'draggable': isDragDropCardSelection && isSelectable(card.id),
    }"
  />
</template>

<style>
.draggable { cursor: grab; }
.is-dragging { opacity: 0.5; }
.drop-target { background: rgba(0, 255, 136, 0.3); }
</style>
```

**After (pit of success):**
<!-- typecheck: board -->
```vue
<script setup lang="ts">
import { computed } from 'vue';
import { findElements, useBoardInteraction, useDragDrop, type TableBoardProps } from 'boardsmith/ui';
import 'boardsmith/ui/animation/drag-drop.css';

const props = defineProps<TableBoardProps>();
const { drag } = useDragDrop();
const board = useBoardInteraction();
const cards = computed(() => findElements(props.gameView, { className: 'Card' }));

const canDrag = (cardId: number) =>
  board.isSelectableElement({ id: cardId }) || board.isDraggableSelectedElement({ id: cardId });
</script>

<template>
  <div
    v-for="card in cards"
    :key="card.id"
    v-bind="drag({ id: card.id }, { when: canDrag(card.id) }).props"
    :class="drag({ id: card.id }, { when: canDrag(card.id) }).classes"
  />
</template>
```

**Lines reduced:** ~50 -> ~10 (80% reduction)

### Drag-and-Drop in Custom UIs

When building custom game boards with drag-and-drop, use `useDragDrop`. ActionPanel automatically:
1. Detects when drag starts (via `boardInteraction.isDragging`)
2. Finds matching actions for the dragged element
3. Sets up valid drop targets from filtered choices
4. Executes the action when dropped on a valid target

**Example: Assigning Duelists to Crews**

<!-- typecheck: board -->
```vue
<script setup lang="ts">
import { useDragDrop } from 'boardsmith/ui';
import 'boardsmith/ui/animation/drag-drop.css';

interface Crew {
  id: number;
  name: string;
  duelists: { id: number; name: string }[];
}

defineProps<{
  crews: Crew[];
}>();

const { drag, drop } = useDragDrop();

// Drag is always enabled for duelists in this simple example
const canDrag = () => true;
</script>

<template>
  <div class="crew-assignment">
    <div
      v-for="crew in crews"
      :key="crew.id"
      class="crew"
      v-bind="drop({ id: crew.id }).props"
      :class="drop({ id: crew.id }).classes"
    >
      <h3>{{ crew.name }}</h3>
      <div
        v-for="duelist in crew.duelists"
        :key="duelist.id"
        class="duelist"
        v-bind="drag({ id: duelist.id }, { when: canDrag() }).props"
        :class="drag({ id: duelist.id }, { when: canDrag() }).classes"
      >
        {{ duelist.name }}
      </div>
    </div>
  </div>
</template>
```

**Real Examples:**

1. **Demo: Complex UI Interactions**

   A dedicated demo showing this feature with multiple simultaneous actions. The custom GameTable:
   - Shows an action status panel displaying the current action and selection step
   - Changes board color based on active action (blue for Collect, red for Discard, etc.)
   - Highlights cards with action-specific colors
   - Includes a debug panel showing raw `boardInteraction` state

2. **Go Fish**

   Uses `boardInteraction.currentAction` to:
   - Show an "Asking:" indicator banner when the player clicks the Ask button
   - Display which selection step they're on (choosing player vs choosing rank)
   - Only highlight selectable elements after the action button is clicked (not just when available)

### useFlyingElements

Unified composable for flying element animations (cards, pieces, tokens).

<!-- typecheck: board -->
```vue
<script setup lang="ts">
import { computed, ref } from 'vue';
import { findElement, useFlyingElements, FlyingCardsOverlay, type TableBoardProps } from 'boardsmith/ui';

const props = defineProps<TableBoardProps>();
const deckRef = ref<HTMLElement | null>(null);
const handRef = ref<HTMLElement | null>(null);
const starterRef = ref<HTMLElement | null>(null);
const starterCard = computed(() => findElement(props.gameView, { name: 'starter' }));

const { fly, flyMultiple, flyOnAppear, flyingElements, isAnimating } = useFlyingElements();

async function draw() {
  if (!deckRef.value || !handRef.value) return;
  const deck = deckRef.value;
  const hand = handRef.value;

  // Fly a single element
  await fly({
    id: 'draw-animation',
    startRect: deck,
    endRect: () => handRef.value,  // A function tracks a moving target
    elementData: { rank: 'A', suit: 'S', faceUp: false },
    flip: true,           // Flip element during flight
    duration: 400,        // Animation duration in ms
    elementSize: { width: 60, height: 84 },
  });

  // Fly multiple elements with stagger
  await flyMultiple([
    { id: 'card-1', startRect: deck, endRect: () => hand, elementData: { rank: 'K', suit: 'H' } },
    { id: 'card-2', startRect: deck, endRect: () => hand, elementData: { rank: 'Q', suit: 'H' } },
  ], 100);  // 100ms stagger between elements
}

// Declarative fly-on-appear (replaces useFlyOnAppear)
const { isFlying } = flyOnAppear({
  element: starterCard,  // Ref or ComputedRef that triggers when truthy
  sourceRef: deckRef,
  targetRef: starterRef,
  getElementData: (el) => ({ rank: String(el.attributes?.rank), suit: String(el.attributes?.suit) }),
  flip: true,
});
</script>

<template>
  <div ref="deckRef" class="deck" :class="{ busy: isAnimating }" @click="draw" />
  <div ref="handRef" class="hand" />
  <div ref="starterRef" class="starter" :class="{ arriving: isFlying }" />
  <FlyingCardsOverlay :flying-cards="flyingElements" />
</template>
```

### useFLIP

Unified FLIP animation API with multi-container support. FLIP (First-Last-Invert-Play) animations smoothly transition elements when they move within containers.

<!-- typecheck: board -->
```vue
<script setup lang="ts">
import { ref } from 'vue';
import { useFLIP, type TableBoardProps } from 'boardsmith/ui';

const props = defineProps<TableBoardProps>();
const boardRef = ref<HTMLElement | null>(null);
const handRef = ref<HTMLElement | null>(null);

// Single container (manual mode)
const manual = useFLIP({
  containerRef: boardRef,
  selector: '[data-element-id]',
  duration: 300,
});

async function moveWithAnimation(change: () => void) {
  manual.capture();   // Before state change
  change();
  await manual.animate();
}

// Multi-container support
const multi = useFLIP({
  containers: [
    { ref: boardRef, selector: '[data-piece-id]' },
    { ref: handRef, selector: '[data-card-id]' },
  ],
  duration: 300,
});

// Auto mode (watches game state automatically)
const auto = useFLIP({
  containerRef: boardRef,
  selector: '[data-element-id]',
  auto: true,
  gameView: () => props.gameView,
});
</script>

<template>
  <div ref="boardRef" class="board" :class="{ moving: auto.isAnimating.value }" />
  <div ref="handRef" class="hand" />
</template>
```

**Options:**

| Option | Type | Description |
|--------|------|-------------|
| `containerRef` | `Ref<HTMLElement \| null>` | Single container (use this OR containers) |
| `containers` | `FLIPContainer[]` | Multiple containers (use this OR containerRef) |
| `selector` | `string` | CSS selector for elements (default: '[data-element-id]') |
| `duration` | `number` | Animation duration in ms (default: 300) |
| `easing` | `string` | CSS easing (default: 'ease-out') |
| `auto` | `boolean` | Enable auto-mode with gameView watcher |
| `gameView` | `() => unknown` | Required when auto: true |

### Player stat animation

Fly elements to player stat displays. `getPlayerStatElement(seat, statName)` returns the stat's element in the players panel, for your own animations.

<!-- typecheck: board -->
```vue
<script setup lang="ts">
import { flyToPlayerStat, useFlyingElements } from 'boardsmith/ui';

// Get flyMultiple function from useFlyingElements
const { flyMultiple } = useFlyingElements();

// Fly cards to seat 1's "books" stat display (seats are 1-indexed)
function flyBooksHome(removedCards: { rect: DOMRect; rank: string; suit: string }[]) {
  flyToPlayerStat(flyMultiple, {
    cards: removedCards.map((c) => ({ rect: c.rect, rank: c.rank, suit: c.suit })),
    playerSeat: 1,
    statName: 'books',
  });
}
</script>
```

### useGameViewHelpers

Utilities for querying game state.

<!-- typecheck: game src/ui/helpers.ts -->
```typescript
import {
  findElement,
  findPlayerHand,
  getCards,
  getElementOwner,
  isMyElement,
  type GameViewElement,
} from 'boardsmith/ui';

export function describeHand(gameView: GameViewElement, playerSeat: number) {
  // Find specific element
  const deck = findElement(gameView, { type: 'deck' });

  // Find player's hand
  const myHand = findPlayerHand(gameView, playerSeat);

  // Get all cards in an element
  const cardsInHand = getCards(myHand);

  // Check ownership
  const [card] = cardsInHand;
  const owner = getElementOwner(card);
  const isMine = isMyElement(card, playerSeat);

  return { deck, cardsInHand, owner, isMine };
}
```

### useGameGrid

Utilities for square grids (chess notation, etc.).

It reads the board's cells from the game view: the board element (class `Board` by default) and its cells (class `Square`), each carrying its `row` and `col` attributes.

<!-- typecheck: board -->
```vue
<script setup lang="ts">
import { useGameGrid, toAlgebraicNotation, fromAlgebraicNotation, type TableBoardProps } from 'boardsmith/ui';

const props = defineProps<TableBoardProps>();

const { getCellAt, toNotation, fromNotation, isInBounds } = useGameGrid({
  gameView: () => props.gameView,
  boardClassName: 'Board',   // the defaults, shown for clarity
  cellClassName: 'Square',
  rows: 8,
  cols: 8,
});

const corner = getCellAt(0, 0);   // the cell at row 0, col 0, or undefined
toNotation(0, 0);                 // "a8": row 0 is the top row by default
fromNotation('e4');               // { row: 4, col: 4 }, or null off the board

// The same conversions without a board
toAlgebraicNotation(0, 0, { rowZeroAtTop: false });   // "a1"
fromAlgebraicNotation('e4');                          // { row: 4, col: 4 }
</script>

<template>
  <div class="grid" :data-corner="corner?.id" :data-in-bounds="isInBounds(7, 7)" />
</template>
```

### useHexGrid

Utilities for hexagonal grids.

It reads the board's cells from the game view. Each cell's axial coordinates come from the attributes the board names in `$qCoord`/`$rCoord` (default `q` and `r`), and the size and orientation from the board's `$hexSize`/`$hexOrientation`, falling back to the defaults you pass.

<!-- typecheck: board -->
```vue
<script setup lang="ts">
import {
  useHexGrid,
  hexToPixel,
  getHexPolygonPoints,
  calculateHexDistance,
  type TableBoardProps,
} from 'boardsmith/ui';

const props = defineProps<TableBoardProps>();

const {
  cells,
  getHexPosition,
  getHexPoints,
  getNeighbors,
  hexDistance,
  hexGridBounds,
} = useHexGrid({
  gameView: () => props.gameView,
  boardClassName: 'Board',   // the defaults, shown for clarity
  cellClassName: 'Cell',
  defaultHexSize: 30,
  defaultOrientation: 'flat',  // or 'pointy'
});

const hexPoints = getHexPoints();        // one polygon, centred on (0, 0)
const center = getHexPosition(3, 2);     // { x, y } of the hex at q=3, r=2
getNeighbors(3, 2);                      // the six { q, r } around it
hexDistance(0, 0, 3, 2);                 // 5 steps

// The same maths without a board
const { x, y } = hexToPixel(3, 2, 30, 'flat');
const points = getHexPolygonPoints(30, 'flat');
const dist = calculateHexDistance(0, 0, 3, 2);
</script>

<template>
  <svg :viewBox="`${hexGridBounds.minX} ${hexGridBounds.minY} ${hexGridBounds.width} ${hexGridBounds.height}`">
    <polygon
      v-for="cell in cells"
      :key="cell.id"
      :points="hexPoints"
      :transform="`translate(${getHexPosition(Number(cell.attributes?.q), Number(cell.attributes?.r)).x}, ${getHexPosition(Number(cell.attributes?.q), Number(cell.attributes?.r)).y})`"
    />
  </svg>
</template>
```

### Card display helpers

Card display formatting utilities.

<!-- typecheck: game src/ui/cards.ts -->
```typescript
import {
  getSuitSymbol,
  getSuitColor,
  getRankName,
  isRedSuit
} from 'boardsmith/ui';

getSuitSymbol('H');  // "♥"
getSuitSymbol('D');  // "♦"
getSuitSymbol('C');  // "♣"
getSuitSymbol('S');  // "♠"

getSuitColor('H');   // "#e74c3c" (red)
getSuitColor('S');   // "#2c3e50" (black)

getRankName('K');    // "King"
isRedSuit('D');      // true
```

### createFLIPSnapshot

One-off FLIP animation for a single update cycle. It is `useFLIP` captured on creation, so it
animates once, records traces in animation test mode, and reports an element with no anchor attribute.

<!-- typecheck: game src/ui/flip-once.ts -->
```typescript
import { nextTick, type Ref } from 'vue';
import { createFLIPSnapshot } from 'boardsmith/ui';

export async function sortWithAnimation(containerRef: Ref<HTMLElement | null>, sort: () => void) {
  // Capture positions immediately
  const snapshot = createFLIPSnapshot(containerRef, '[data-card-id]', {
    duration: 300,
    easing: 'ease-out',
  });

  sort();
  await nextTick();

  // After DOM update
  await snapshot.animate();
}
```

## Theming

A game themes itself in one of two ways: a `src/ui/theme.css` of `--bsg-*` custom properties, or
`applyTheme()`. `applyTheme()` injects the Slate token stylesheet (once, idempotently) as the
first stylesheet in `<head>`, and writes any overrides you pass it as inline custom properties on
`<html>`.

### A game's `theme.css`

A stylesheet the game imports (`import './theme.css'` in `src/ui/index.ts`) comes after the Slate
tokens in `<head>`, so at equal specificity it wins. Give each scheme its own values by using the
same four selectors Slate does, and both themes stay yours whatever the OS or the host forces:

```css
/* Dark, the default */
:root { --bsg-accent: #e0b04a; --bsg-bg: #17130f; }
/* Light when the OS asks for it and the host has not pinned a scheme */
@media (prefers-color-scheme: light) {
  :root:not([data-theme]) { --bsg-accent: #8a5a00; --bsg-bg: #fbf6ec; }
}
html[data-theme="light"] { --bsg-accent: #8a5a00; --bsg-bg: #fbf6ec; }
html[data-theme="dark"] { --bsg-accent: #e0b04a; --bsg-bg: #17130f; }
```

The game's own design tokens (a suit colour, a card back) live in the same file under a game
prefix such as `--game-*`. The bs skills' design session writes this file from the design the
designer signed off. A host's `init.theme` still overrides it, through `applyTheme()`.
`boardsmith build` also inlines this file into a tutorial's `tutorial.html`, which is the only way
a game's palette reaches the tutorial's lesson list.

### `applyTheme()`

<!-- typecheck: game src/ui/theme.ts -->
```typescript
import { applyTheme } from 'boardsmith/ui';

applyTheme({
  '--bsg-accent': '#00d9ff',
  '--bsg-accent-2': '#00ff88',
  '--bsg-accent-ink': '#04211d',
  '--bsg-bg': '#1a1a2e',
  '--bsg-surface': '#16213e',
  '--bsg-ink': '#ffffff',
  '--bsg-ink-2': '#888888',
  '--bsg-danger': '#e74c3c',
  '--bsg-ok': '#00ff88',
});
```

**Keys must be `--bsg-*` custom property names.** The signature is
`applyTheme(overrides?: Record<string, string>, options?: { scheme?: 'light' | 'dark' | 'auto' })`,
and every key is filtered through `/^--bsg-[a-z0-9-]+$/` before it is written — this is the
injection guard that stops an untrusted host page from pushing arbitrary CSS through the
`init.theme` postMessage. A key like `primary` or `background` is **not** a token name: it is
dropped (with a console warning naming the rejected keys) and nothing about the theme changes.
There is no `ThemeConfig` type — the overrides argument is a plain `Record<string, string>`.

Force a color scheme independently of the OS preference:

```typescript
applyTheme(undefined, { scheme: 'light' });  // sets <html data-theme="light">
applyTheme(undefined, { scheme: 'auto' });   // clears it; follows prefers-color-scheme
```

Common tokens (the full set lives in `src/ui/theme.ts`, the single source of truth):

| Token | Role |
| --- | --- |
| `--bsg-bg`, `--bsg-bg-2` | Page ground |
| `--bsg-surface`, `--bsg-surface-2`, `--bsg-surface-3` | Raised panels |
| `--bsg-ink`, `--bsg-ink-2`, `--bsg-ink-3` | Text: primary, secondary, tertiary |
| `--bsg-line`, `--bsg-line-2` | Borders and dividers |
| `--bsg-accent`, `--bsg-accent-2`, `--bsg-accent-ink` | Accent, hover accent, text on accent |
| `--bsg-danger`, `--bsg-ok`, `--bsg-warn` | Status colors |
| `--bsg-seat-1` … `--bsg-seat-6` | Per-seat player colors |
| `--bsg-cell`, `--bsg-cell-line` | Board cell fill and gridline colors |
| `--bsg-cell-size`, `--bsg-card-w` | Natural size of a grid cell edge and of a card's width (lengths, not colors) |
| `--bsg-tap-min` | The tap floor the auto-UI never sizes a cell, piece or card below (44px; lower it for a dense board, never under 24px) |
| `--bsg-font`, `--bsg-display`, `--bsg-mono` | Font stacks |
| `--bsg-r-sm/md/lg/pill`, `--bsg-s1`…`--bsg-s6` | Radii and spacing steps |
| `--bsg-host-corner-width`, `--bsg-host-corner-height` | The frame's top-right corner left to the host page (below) |
| `--bsg-safe-top`, `--bsg-safe-right`, `--bsg-safe-bottom`, `--bsg-safe-left` | The frame's safe areas, as the host page sends them (below); 0px until it does |
| `--bsg-rail-toggle-overhang` | How far the players panel's edge toggle reaches over the board's top-left corner: 13px, 22px on a touch screen, 0px below 640px or with the chrome hidden ([custom UI guide](./custom-ui-guide.md#keep-the-boards-top-left-corner-clear-of-the-panel-toggle)) |

### The host's corner

A host page that frames the game may draw its own control over the frame's
top-right corner, as ShufflewickPub does with its menu tab. The shell leaves
that corner, `--bsg-host-corner-width` by `--bsg-host-corner-height` (48 by
32 px), free of its own chrome at every width: the phone strip of players ends
before it, and the connection dot and the bot demo's narration sit below it. A
host that keeps its control inside that box needs no other measurement of the
shell. `scripts/host-corner-browser.mjs` holds the shell to it at 1440, 640, 639
and 390 px wide and on a landscape phone, with the connection dot, the unread
badge and a narration showing, and over a board scrolled down. The game's board is not moved, so a framed game keeps its own
board controls out of that corner.

### The host's safe areas

A notch, a rounded corner or a home indicator can cover the edges of the
screen. Inside an iframe `env(safe-area-inset-*)` cannot be trusted (Chrome
reads 0 and Safari reads the parent page's values), so the host page measures
how far each inset reaches over its frame and posts it, in CSS pixels, once the
frame says it is listening (`game_ready`, or `world_ready` for a world) and
again whenever it changes (a rotation, or the page moving the frame). A frame's
`load` event is not that signal: the shell may mount after it.

```js
frame.contentWindow.postMessage(
  { source: 'shufflewick', type: 'safe_area', top: 0, right: 47, bottom: 21, left: 47 },
  origin,
);
```

A world frame takes the same message stamped `source: 'shufflewick-world'`.
The shell writes the four values to `--bsg-safe-top`, `--bsg-safe-right`,
`--bsg-safe-bottom` and `--bsg-safe-left` and keeps its chrome and the board
region inside them. Until the message arrives they are 0px, never guessed; a
message missing a side, or with a negative or non-numeric one, is refused whole
with a console error and the insets stay as they were. A game that positions
its own element against the frame's edge pads it by these tokens. `boardsmith
dev` sends the dev page's own insets this way, and
`scripts/safe-area-browser.mjs` holds the shell to them on a phone held both
ways.

On a touch screen (`pointer: coarse`) every shell control takes at least a
44px tap: the phone strip's toggle, the sidebar and action bar edge toggles,
the controls menu and its items, Cancel, a made pick's clear button, the
log's copy button and the action help "?".

## Animation Events

BoardSmith's animation event system enables game UIs to play back animations asynchronously while game state advances immediately. Animation events are pure data signals emitted via `game.animate()` -- the server broadcasts truth and moves on, never waiting on animation playback. This is called the **soft continuation pattern**.

### Key Concepts

**Animation events are pure data.** Each event carries a `type` string and a JSON-serializable `data` payload. No mutations are attached to the event -- it simply describes what happened so the UI can visualize it.

**Game state advances immediately (soft continuation).** When `game.animate()` is called, the event is emitted and game execution continues. The game never pauses for animations.

**The client owns playback entirely.** The server broadcasts truth and moves on. The client processes events through a FIFO queue, playing animations sequentially via registered handlers. The server has no knowledge of animation playback state.

**Wait-for-handler.** When the queue encounters an event type with no registered handler, it pauses (up to a configurable `handlerWaitTimeout`, default 3s) to allow lazily-mounted components to register their handlers. If a handler registers during the wait, processing resumes once that component has mounted. If the timeout expires, the event is skipped with a console warning. AutoUI registers no handlers, so it calls `claimNoEvents()`, and while no handler is registered the queue skips every event at once, without a warning. A board that registers any handler keeps its waits, even with AutoUI inside it.

**Handlers belong to the scope that registers them.** Call `registerHandler` and `claimNoEvents` in a component's setup (or a composable it calls), before its first `await`. The queue takes them in once the update that mounts that component has finished, releases them when it unmounts, and aborts the signal of a handler still playing then, so a board that a UI switch or the phone breakpoint replaces mid-animation never holds the queue up. A registration lives as long as the effect scope it was made in: one made in an effect scope counts once its component mounts, or at once outside any component, and is released when that scope stops, so a detached scope keeps it after its component unmounts. Called outside any scope, or in one that has already stopped, they throw.

### The playback contract

What a board can rely on. `src/ui/composables/useAnimationEvents.contract.test.ts` drives a seeded random walk of frames, undos, changes of seat, boards and claims mounting and unmounting (as children of the shell and as apps of their own), Skip, settles, the wait timer and the shell's unmount, sent directly and from handlers, abort listeners and watchers. At every call, snapshot and abort listener, and after every input, it asserts that an event is offered at most once, in order within its timeline, one at a time, only to a mounted board and only after its frame is drawn; that `isAnimating` and `pendingCount` agree with the events the queue still holds; that every signal that must abort has; that a stopped event runs on the `'run'` handler the queue surely held for it and never on a `'drop'` one; that a wait warns only for a type no board holds; and that nothing is called after the shell unmounts. Once every board has unmounted, it asserts the queue runs dry with every event offered or ended for a reason below. It allows a claim of none to skip an event but does not assert when. Explicit releases, registrations in an effect scope, calls from a scope's teardown and `handlerWaitTimeout: 0` are checked by fixed cases in the same file instead.

- Each event your seat may see is offered at most once, in order, one at a time. At-most-once and order hold within a timeline: the game, its restore count and your seat. An undo or a restore starts a fresh timeline, which numbers its events afresh. Switching seats picks up that seat's existing timeline where the queue left it, so the queue never offers an event it already took in there.
- An event ends without calling any handler when Skip, an undo, a restore or a change of seat ends it and no `'run'` handler is counted for its type, when its wait times out, when a claim of none or `handlerWaitTimeout: 0` skips it, when the component holding its handler unmounts or releases it between the queue choosing the event and calling the handler, and when the shell unmounts.
- Your handler is called only while the effect scope it was registered in is active, so never from that scope's own teardown. In a component's setup that scope is the component's, so the handler is called only while the component is mounted; a detached scope keeps it after the component unmounts. A registration or claim made in a component's setup counts from the end of the update that mounts that component: a child under `<Suspense>` counts once it mounts, and components mounted in one update count together. It stops counting the moment its scope stops, which for a component's setup is its unmount. One made in an effect scope outside any component's setup counts at once and stops when that scope stops.
- Registrations, claims and releases count per Vue update. Among callbacks in the same update, the same tick or the same scope teardown, the order in which they count against a Skip or a claim is unspecified.
- An event plays only after Vue has drawn the frame that brought it. Vue may draw several frames in one update, rendering only the newest, so playback can start over a newer view than the event's own frame: draw each beat from the event's data (see [Keeping the Board in Step with Queued Animations](./custom-ui-guide.md#keeping-the-board-in-step-with-queued-animations)).
- From a frame landing until its last event ends, `isAnimating` is true and the Action Panel is gated. The queue publishes one snapshot of `isAnimating` and `pendingCount` per input, so a change of timeline that brings new events never shows them idle in between.
- The signal aborts on Skip, undo, restore, a change of seat, the shell's unmount or your component's unmount. By the time an abort listener runs, the queue has published its new state and moved on. It does not wait for aborted work to finish.
- Skip, an undo, a restore and a change of seat end every event that has not started. For each, in order, the queue calls the `'run'` handler counted for its type at that moment, if there is one, once with an aborted signal. It never calls a `'drop'` handler, and the shell's unmount calls none.
- With no handler, the queue waits `handlerWaitTimeout` (3s), warns and skips. A board that claimed none skips it the next time the queue advances, unless a handler for it has counted by then. `handlerWaitTimeout: 0` skips at once. Neither warns.
- Calling into the queue (Skip, a frame, a registration, a claim, a release) from a handler, an abort listener or a watcher is allowed, and takes effect after the queue's current step, in the order sent. A release by the returned function is such an input too: an event the queue handed out before the release is still offered, then aborted.

**What counts as a bug in the queue.** A sequence that breaks this contract is a bug when it can be reached through GameShell, the dev host or a pattern a shipped game uses, or when it breaks a safety invariant: a handler called after its scope stopped or after the shell unmounted, a handler called twice for one event, two handlers playing at once, events offered out of order, or the queue left busy forever. Any other sequence is a question of this contract's wording, not of the code.

- Game logic remains clean and synchronous
- UI can skip or speed through animations without affecting game correctness
- Reconnecting players see current state immediately (with optional animation replay)
- Players always see truth -- animations are visual overlays on the current state. A board whose moves arrive faster than they play draws each beat from its event's data over the latest view: see [Keeping the Board in Step with Queued Animations](./custom-ui-guide.md#keeping-the-board-in-step-with-queued-animations)

### Engine-Side: Emitting Events

Use `game.animate(type, data)` to emit pure data animation events during action execution. An optional callback can co-locate game logic with the event for convenience.

**Pure data form (preferred for signals):**

```typescript
// In action execute() or game logic
execute({ attacker, target }: { attacker: Duelist; target: Duelist }) {
  const damage = attacker.attack - target.defense;

  // Emit the animation event as pure data
  game.animate('duel', {
    attackerId: attacker.id,
    targetId: target.id,
    damage,
  });

  // Game state advances via normal code
  target.health -= damage;
  if (target.health <= 0) {
    target.putInto(this.graveyard);
  }
}
```

**Callback convenience form (co-locates game logic with the event):**

```typescript
execute({ attacker, target }: { attacker: Duelist; target: Duelist }) {
  const damage = attacker.attack - target.defense;

  // Callback runs immediately as normal game code
  game.animate('duel', {
    attackerId: attacker.id,
    targetId: target.id,
    damage,
  }, () => {
    target.health -= damage;
    if (target.health <= 0) {
      target.putInto(this.graveyard);
    }
  });
}
```

**Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `type` | `string` | Event type identifier (e.g., 'duel', 'score', 'cardFlip') |
| `data` | `Record<string, unknown>` | Event-specific payload: plain data, elements and players (see "Elements in event data" below) |
| `callback` | `() => void` | Optional. Runs immediately as normal game code. Convenience for co-locating game logic with the event it describes. Mutations are NOT captured on the event. |

**Pure signal events:**

Many events exist purely to signal the UI (e.g., score reveals, phase transitions). Use the pure data form with no callback:

```typescript
game.animate('score-reveal', { playerId: player.id, total: 42 });
```

**Elements in event data:** pass the element itself, not its id. Each seat receives an element as `{ __elementRef: '<branch>' }`, a path in that seat's own game view, worked out when the view is built, so it reflects where the element is now. A player arrives as `{ __playerRef, seat, color, name }`.

- An element the seat can see keeps its own path.
- An element the seat cannot see is named by the outermost container that conceals it from that seat: a card in another player's hand arrives as the hand, a card in a count-only deck as the deck, a card anywhere inside a `contentsHidden()` zone as the zone. The seat learns which container, never the element's name, real id or place inside it, so a shuffle or a hidden zone's size stays hidden.
- An element in `game.pile` arrives as a reference that names nothing in the seat's view.
- In world mode a reference is written as `{ __elementId }`, and the same rules apply: an element the seat cannot see arrives as its concealer's id, and an element in the pile as the same reference that names nothing. A reference to an element in a partition not loaded on this instance is withheld: every seat receives the same reference that names nothing, so no real id is sent (#1166). These rules cover every element reference a seat receives, in element attributes, settings and message data too (#1043).

A raw id such as `card.id` reaches every seat unchanged, so it gives away which card a hidden one is.

```typescript
game.animate('drew', { card, player });
// The owner's handler: event.data.card -> { __elementRef: '3/1' }, the card in its hand
// Another seat's:      event.data.card -> { __elementRef: '3' }, the owner's hand
```

**No nesting:** `animate()` throws if called inside another `animate()` callback. Each animation event must be a separate call:

```typescript
// WRONG: nested animate() calls
game.animate('attack-start', { attackerId: attacker.id }, () => {
  game.animate('damage', { damage }, () => { ... }); // throws!
});

// RIGHT: sequential animate() calls
game.animate('attack-start', { attackerId: attacker.id });
game.animate('damage', { targetId: target.id, damage }, () => {
  target.health -= damage;
});
```

### UI-Side: Consuming Events

The UI-side uses a composable pattern with provide/inject for component tree access.

**Creating the instance (in GameShell or root component):**

<!-- typecheck: game src/ui/animation-events.ts -->
```typescript
import { provide, type Ref } from 'vue';
import type { PlayerGameState } from 'boardsmith/session';
import { createAnimationEvents, ANIMATION_EVENTS_KEY } from 'boardsmith/ui';

// Call from the root component's setup, with the seat's latest state.
export function setUpAnimationEvents(state: Ref<PlayerGameState | null>) {
  const animationEvents = createAnimationEvents({
    // The seat's latest frame, replaced whole as each one lands. The queue reads
    // its events and the timeline it names, which starts the event ids again
    // after an undo, a restore or a change of seat.
    frame: () => state.value ?? undefined,

    // Optional: time to wait for handler registration before skipping (ms, default: 3000)
    handlerWaitTimeout: 3000,
  });

  // Provide to component tree
  provide(ANIMATION_EVENTS_KEY, animationEvents);
  return animationEvents;
}
```

**Registering handlers (in game board components):**

```typescript
// In a board's setup. useAnimationEvents comes from 'boardsmith/ui';
// playAttackAnimation and the rest are your game's own animations.
const animations = useAnimationEvents();

// The queue releases the handler when this component unmounts.
// The handler's second argument provides a signal for cooperative skip support.
// The third says what skipAll() does to it: 'run' calls it with the signal already
// aborted (for cleanup that must happen), 'drop' discards the event. It is required.
animations?.registerHandler('duel', async (event, { signal }) => {
  const { attackerId, targetId, damage, outcome } = event.data;

  // Find DOM elements
  const attackerEl = document.querySelector(`[data-duelist-id="${attackerId}"]`);
  const targetEl = document.querySelector(`[data-duelist-id="${targetId}"]`);

  // Play attack animation
  await playAttackAnimation(attackerEl, targetEl);
  if (signal.aborted) return; // User pressed skip

  // Show damage number
  await showDamageNumber(targetEl, damage);
  if (signal.aborted) return;

  if (outcome === 'kill') {
    await playDeathAnimation(targetEl);
  }
}, { skip: 'drop' });
```

**Composable API:**

| Function | Description |
|----------|-------------|
| `createAnimationEvents(options)` | Create an animation events instance in root component |
| `useAnimationEvents()` | Inject animation events from ancestor |

**Instance API:**

| Property/Method | Type | Description |
|-----------------|------|-------------|
| `registerHandler(type, handler, { skip })` | `(string, (event, { signal }) => Promise<void>, { skip: 'run' \| 'drop' }) => () => void` | Register a handler from a component's setup; it counts once the update that mounts that component has finished, and is released when that component unmounts (aborting it if it is playing), and the returned function releases it earlier the same way, in order with every other input. `signal` is an `AbortSignal` that fires on skip or unmount; `skip` says whether a skipped handler still runs (`'run'`, signal pre-aborted) or is dropped. |
| `claimNoEvents()` | `() => () => void` | Declare, from a component's setup, that the mounted board handles no event types, so while no handler is registered an event is skipped at once instead of waiting `handlerWaitTimeout` for one. Counts once the update that mounts that component has finished, and is released when that component unmounts, or earlier by the returned function, in order with every other input. AutoUI calls it. |
| `isAnimating` | `Readonly<Ref<boolean>>` | Whether an event is playing, waiting for its handler or queued: true from a frame landing until its last event ends |
| `skipAll()` | `() => void` | Skip remaining animations |
| `pendingCount` | `Readonly<Ref<number>>` | Number of events queued behind the one playing or waiting (for UI indicators) |

### Integration with useFLIP and useFlyingElements

For custom animation needs, combine `useFLIP` and `useFlyingElements` with animation events:

```typescript
// In a board's setup: useFLIP, useFlyingElements and useAnimationEvents come from 'boardsmith/ui'

// FLIP animations for element movements
const { capture, animate } = useFLIP({
  containers: [
    { ref: boardRef, selector: '[data-piece-id]' },
  ],
});

// Flying elements for card transitions
const { fly, flyingElements, flyOnAppear } = useFlyingElements();

// Animation events for custom handlers
const animationEvents = useAnimationEvents();
animationEvents?.registerHandler('duel', async (event, { signal }) => {
  await playDuelAnimation(event.data);
  if (signal.aborted) return; // skip support
}, { skip: 'drop' });
```

This approach gives you full control over each animation system while maintaining clean separation of concerns.

### ActionController Integration

The `useActionController` composable integrates with animation events to gate the ActionPanel on animation completion:

```typescript
const actionController = useActionController({
  // ... other options ...
  animationEvents, // Pass animation events instance for gating
});

// Available computed properties:
// actionController.animationsPending - true when animations playing
// actionController.showActionPanel - true when safe to show action UI
```

**showActionPanel** gates on three conditions:

1. `isMyTurn` - It's this player's turn
2. `!animationsPending` - No animations are currently playing
3. `!pendingFollowUp` - No follow-up action pending

This ensures players don't make decisions before seeing the results of previous actions.

### Common Pitfalls

**1. Mutating event data in handlers**

Event data is a shallow copy - nested objects share references. Don't modify `event.data` directly in handlers.

**2. Not handling handler errors gracefully**

Handler errors are logged but don't stop the processing chain. Design handlers defensively - one broken handler shouldn't break all animations.

**3. Blocking entire UI on animations**

Only gate decision-making (ActionPanel). Let players inspect the board, view history, etc. during animations.

**4. Checking isMyTurn instead of showActionPanel**

Custom UIs should use `showActionPanel` (which includes animation gating), not just `isMyTurn`. Otherwise, actions may be shown during animation playback.

**5. Forgetting handlerWaitTimeout for lazily-mounted components**

If a component registers handlers in `onMounted` and events arrive before mounting, the wait-for-handler mechanism pauses the queue. The default 3s timeout handles most cases, but games with slow-mounting components may need a longer timeout via the `handlerWaitTimeout` option in `createAnimationEvents()`.

See [Nomenclature](./nomenclature.md) for animation event terminology definitions.

## Action Controller API

The `actionController` (type: `UseActionControllerReturn`) is the unified interface for executing and managing game actions. It handles all action execution, wizard mode navigation, and auto-fill logic. A board is handed it as a prop, and a component under the board injects it with `usePlayContext()`, both as `BoardActionController`: every member but `execute`. A board takes an action with `start`, so the Action Panel shows what the board started and follows it.

### Controller Methods

| Method | Signature | Description |
|--------|-----------|-------------|
| `execute` | `(name: string, args?: Record<string, unknown>) => Promise<ControllerActionResult>` | Execute an action immediately with provided args; resolves to the server's answer as a `ControllerActionResult` (`.success`/`.error`). Not on a board's `BoardActionController`: a board uses `start` with `args`, which the Action Panel follows |
| `start` | `(name: string, options?: StartOptions) => Promise<ControllerActionResult>` | Start wizard mode for a multi-selection action (await before driving further selections). `success: true` means wizard mode began, not that the action ran. With every pick in `args` the action runs at once and the result is the server's answer, as `execute` gives it |
| `select` | `(thing: SubjectChoice \| null) => void` | Select a thing, or nothing, for the board and the Action Panel alike. `SubjectChoice` is `{ type, key, label?, related? }`; pass `label` and `related` for a thing no offered pick lists. A bound selection is written through the game instead |
| `bindSubjectSelection` | `(binding: SubjectSelectionBinding \| null) => void` | Keep the shared selection in the game's own state: `{ read, write, selects }`. `read` returns the selected thing from the game's view, `write` changes it through the game's own actions, and `selects` names those actions. `null` unbinds |
| `fill` | `(name: string, value: unknown) => Promise<PickValidationResult>` | Fill a specific selection in wizard mode (async) |
| `skip` | `(selectionName: string) => void` | Skip an optional selection (requires the selection name) |
| `clear` | `(selectionName: string) => boolean` | Take back a pick and every pick after it, keeping the action open so the cleared pick is asked again. Returns `false` and sets `lastError` when refused: a pick step still waiting on the server, a name that is not one of the action's picks, or a pick at or before an answer the server already holds. The Action Panel's clear button calls it |
| `canClear` | `(selectionName: string) => boolean` | Whether `clear()` would take this pick back now, by the same rules. Draw a clear control only where this is true, as the Action Panel does |
| `cancel` | `() => void` | Cancel wizard mode and clear selections |
| `confirm` | `() => Promise<ControllerActionResult>` | Send the open action to the server with its picks so far. A quoted action is refused until every pick is answered and the price on screen is that draft's price (see `confirmDisabledReason`) |
| `resumeFollowUp` | `() => Promise<void>` | Start the follow-up the server holds for this seat (`heldFollowUp`), even one cancelled before. Does nothing while another action is open, while an action is out to the server, while viewing history, or when no follow-up is held |
| `toggleMultiSelect` | `(selectionName: string, value: unknown, copy?: number) => Promise<void>` | Add or remove a value in the draft of a multiSelect pick of the open action; ignored for a name that is not one. An add past `max` is ignored. Confirms on its own when `min === max` and that count is reached, unless the pick declares `confirm: true`. A value the choices list offers N times is N slots, and `copy` (0 to N-1, the enabled entries counted first) names one: a held copy is removed, an unheld one adds another, and a disabled one is refused with its reason. With no `copy`, a held copy is removed, else copy 0 is added |
| `confirmMultiSelect` | `(selectionName: string) => Promise<PickValidationResult \| void>` | Fill the named multiSelect or ordered-list selection with its draft, or with `[]` when nothing is drafted and it is the current pick. Naming the pick means a repeated or stale confirm cannot answer the next one. A refusal that leaves the pick open keeps the draft |
| `isMultiSelectSelected` | `(selectionName: string, value: unknown, copy?: number) => boolean` | Whether the draft for that selection holds that `copy` of a value, or with no `copy`, any copy of it |
| `appendListEntry` | `(selectionName: string, value: unknown) => Promise<void>` | Add one entry to an `orderedList` draft (the same value again adds a second entry). Appends past `max` are ignored |
| `removeListEntry` | `(selectionName: string, index: number) => void` | Drop the ordered-list draft entry at `index` |
| `setPickDraft` | `(value: string \| number \| null) => void` | Record what the player has typed into the current number or text editor and not submitted, or `null` to clear it |
| `getChoices` | `(pick: EnrichedPickMetadata) => Array<{ value: unknown; display: string; disabled?: string }>` | Choices for a pick (handles `filterBy` and `dependsOn`). `disabled` is the reason a choice cannot be picked, absent when it can |
| `getValidElements` | `(pick: EnrichedPickMetadata) => EnrichedValidElement[]` | Valid elements for an element pick, from the cache. Not reactive; use `validElements` for the current pick |
| `getActionMetadata` | `(actionName: string) => EnrichedActionMetadata \| undefined` | Metadata for an action |
| `getCollectedPick` | `(name: string) => CollectedPick \| undefined` | A pick collected so far: `{ value, display, skipped }` |
| `onBeforeAutoExecute` | `(hook: BeforeAutoExecuteHook) => () => void` | Add a hook that runs just before a pick auto-executes an action. Returns a function that removes it. The DOM still shows the state before the action, so a board captures element positions here to animate from |
| `onAfterAutoExecute` | `(listener: AfterAutoExecuteListener) => () => void` | Add a listener told how each auto-executed action ended. Its `run` argument is the number the before-hooks were given for that action, so a late outcome of a cancelled action is not taken for the next one's. Returns a function that removes it |

**StartOptions:**

| Option | Type | Description |
|--------|------|-------------|
| `args` | `Record<string, unknown>` | Values applied immediately to matching selections |
| `prefill` | `Record<string, unknown>` | Values auto-filled when their selection becomes active. A pick that takes a list (chooseElements, multiSelect, ordered list) takes an array, each entry matched against the choices; a lone value for one is refused |
| `subject` | `SubjectRef` | The thing the verb acts on: it fills the first pick's row that is the thing, opens a first pick whose rows belong to the thing narrowed to those rows, or answers the later pick that takes a thing of its type when that pick lists it. A verb that takes none of these is refused, naming both |

Use `args` for selections that are already available. Use `prefill` for deferred auto-fill of future selections (e.g., when the first selection determines which options appear in the second).

### The shared selection

A game that declares subject types ([Subject types](./actions-and-flow.md#subject-types-the-things-a-games-verbs-are-about)) has one selected thing, held by the controller, which the board and the Action Panel both read (`selection`) and both change (`select`). They cannot drift apart.

- **A board click** on an element that is a declared thing selects it when several verbs can act on it now, and the panel offers them. It never starts the first match. A thing one verb can act on still starts that verb in one click. A drag selects the dragged thing and starts what it starts. A board can still start a specific verb itself with `start(name, { args })` or `start(name, { subject })`.
- **The panel with nothing selected** is the ordinary grouped menu. An action listed under its things is reached through them: the things of an `onBoard` type sit under the type, then their categories. A top level that is one subject type and nothing else is drawn as that type's things.
- **The panel on a selected thing** shows a heading naming it (`Dice / d4 showing 2`), then its verbs in their actions' groups (a group named as its type is drawn as its contents, since the heading names the type), the verbs that take a thing of its type in a later pick, the verbs about the things that belong to it (opened narrowed to them), its related things' verbs (`Paint: red`), and the things that belong to it. A verb it cannot take now is folded with its reason. With none, it says `Nothing can be done with X right now.` Back goes to the thing it belongs to, else clears the selection and stands in the list the thing sat in.
- **The panel follows the board.** A verb started from the board at a level the panel is not showing moves the panel to that level, so cancel lands there. An open action, auto-started or a follow-up, always shows in place of the menu.
- **A selection the game keeps** in its own state (a world's open colony) is bound with `bindSubjectSelection`. If the game will not empty it, Back only makes the panel look away to the thing's list (`actionMenuAway`) while the board keeps its thing.
- **In development**, a `start` that acts on a different thing than the shared selection throws, naming the action and both things. A thing that belongs to the selection, one of its related things, and the game's own selecting actions (`selects`) are not a mismatch.
- **The board marks the thing it shows selected** with `selectedAttrs(thing)`, which puts `data-bs-selected="<type> / <key>"` on it, and the panel's root carries the shared selection the same way as `data-bs-selection`. After each press, `boardsmith smoke` fails a board whose marks are not the panel's selection (#1642). Mark what `actionController.selection` names, and the two agree. A board that marks nothing is not checked.

A game that declares no subject type has no things and no selection, and its board and panel behave as before.

### Controller State

| Property | Type | Description |
|----------|------|-------------|
| `currentAction` | `Ref<string \| null>` | Name of action currently in wizard mode (read `.value`) |
| `currentArgs` | `Readonly<Ref<Readonly<Record<string, unknown>>>>` | Args collected so far for the current action. Read-only; change them with `start`, `fill`, `skip` or `clear` |
| `currentActionMeta` | `ComputedRef<EnrichedActionMetadata \| undefined>` | Metadata of the open action (prompt, help, picks, and `about`: the things its `.about()` names, each a `PickSubject` whose `element` is the board element's id when it is one), including a followUp's that is not in `availableActions`. `undefined` with no action open |
| `currentPick` | `ComputedRef<EnrichedPickMetadata \| null>` | Metadata for the current pick step (read `.value`) |
| `validElements` | `ComputedRef<EnrichedValidElement[]>` | **Reactive** list of valid elements for current selection |
| `currentChoices` | `ComputedRef<ChoiceWithRefs[]>` | **Reactive** choices for the current pick; updates when fetched choices arrive |
| `startCandidates` | `ComputedRef<ReadonlyMap<string, StartCandidates>>` | With no action open, each available action that opens with an element pick, mapped to `{ pick, elements }`. Empty off turn |
| `isReady` | `ComputedRef<boolean>` | Whether an action is open with no pick left to answer (a skipped optional pick counts as answered). A quoted action then still waits for `confirm()` |
| `isExecuting` | `Readonly<Ref<boolean>>` | Whether the current seat has an action out to the server (read `.value`) |
| `executingAction` | `Readonly<Ref<string \| null>>` | Name of the action the current seat has out to the server, or `null` when none is. Use it to give one button its own working label, as in [Loading States During Execution](#loading-states-during-execution) |
| `lastError` | `Ref<string \| null>` | Error message from last failed execution (read `.value`) |
| `errorTick` | `Readonly<Ref<number>>` | Goes up on every failure that sets `lastError`, even a repeat of the same message. Watch it to show each failure once |
| `holdNotice` | `Readonly<Ref<{ reason: string } \| null>>` | Why the open action was just cancelled by a hold on this screen (`useActionHolds`), a new object each time. Not a failure, so the shells show it as a notice, not through `lastError` |
| `isLoadingChoices` | `Ref<boolean>` | Whether choices are being fetched from the server |
| `pendingFollowUp` | `Ref<boolean>` | True between the server handing back a follow-up and it starting. Don't start another action meanwhile |
| `pendingOnServer` | `Readonly<Ref<boolean>>` | True while the current action is a follow-up the server holds. It is never in `availableActions`, so don't cancel the action for being missing from it |
| `stepOutstanding` | `Readonly<Ref<boolean>>` | True while a follow-up's pick step is on its way to the server |
| `heldFollowUp` | `ComputedRef<FollowUpOffer \| undefined>` | The follow-up the server holds for this seat, if any. The seat keeps its turn while it is held; offer `resumeFollowUp` to start it again |
| `actionStartTick` | `Readonly<Ref<number>>` | Goes up each time an action starts, including a restart of the action that just finished. Watch it with `currentAction` |
| `actionCompletedTick` | `Readonly<Ref<number>>` | Goes up each time an action chain fully resolves (once per chain, not per action) |
| `lastActionResult` | `ComputedRef<ResolvedAction \| null>` | The most recently resolved action and its server result — `{ action, seat, result }`. See below. |
| `multiSelectDraft` | `Ref<{ selectionName: string; values: unknown[]; copies: number[] } \| null>` | The in-progress multiSelect or ordered-list values, shared by the Action Panel and custom UIs. `copies[i]` is which copy of its value `values[i]` is: for a multiSelect, which offered entry it holds, and for an ordered list, which repeat of the value it is. A held copy the pick's list stops offering, or offers disabled, is taken out and `lastError` says so; for an ordered list, every entry of a value the list stops offering enabled. Not in `currentArgs` until `confirmMultiSelect()` |
| `currentPickDraft` | `ComputedRef<string \| number \| null>` | What the player has entered into the current number or text editor and not submitted; an untouched number pick reads its `initial`. Write it with `setPickDraft` |
| `actionQuote` | `ComputedRef<readonly string[] \| null>` | What the game says the current draft of a quoted action would cost, or `null` when no price is true right now |
| `quotePending` | `ComputedRef<boolean>` | True while the price of the current draft is still being worked out |
| `quoteError` | `ComputedRef<string \| null>` | Why the current draft could not be priced, or `null` |
| `awaitingConfirmation` | `ComputedRef<boolean>` | True when a quoted action's draft is complete and waiting for `confirm()` |
| `confirmDisabledReason` | `ComputedRef<string \| null>` | For an open quoted action, why `confirm()` is refused right now, or `null` when it is allowed. Also `null` when no quoted action is open. Bind it to the confirm control |
| `actionMenuPath` | `Ref<readonly string[]>` | The action-group path the player has opened in the Action Panel; empty at the top level. With a thing selected, the path within that thing's own menu |
| `actionMenuAway` | `Ref<boolean>` | True while the Action Panel shows its ordinary menu though a thing is selected, because the game would not empty its selection |
| `subjects` | `ComputedRef<SubjectIndex>` | The things the offered actions take, from their first-pick lists: `{ things, listedUnderThings, laterVerbs }` (see `subjectIndex`). Each verb carries its action's disabled reason when the action has one |
| `selection` | `ComputedRef<SubjectEntry \| null>` | The one thing the board and the Action Panel have selected, with its label and verbs, or `null`. A thing no offered pick lists has no verbs |
| `actionSnapshot` | `Ref<ActionStateSnapshot \| null>` | The current action's state: its metadata, frozen at start (so a follow-up not in `availableActions` has it), and the picks collected so far. Read it; don't write it |
| `animationsPending` | `ComputedRef<boolean>` | Whether animations are playing. Always `false` without `animationEvents` |
| `showActionPanel` | `ComputedRef<boolean>` | Whether to show action UI: `isMyTurn && !animationsPending && !pendingFollowUp` |

### Reading an action's return value (`lastActionResult`)

An action's `execute()` can return a computed value to the seat that took it via
`ActionResult.data` (a map recall, a scout report, a peek at the top of a deck).
A board's `start()` resolves when the action opens, not when the server answers,
and an action driven by picks *completes inside `fill()`* or an auto-execute,
usually from an ActionPanel click no board code called at all. There is no caller
to return to, so the controller publishes every resolution here instead:

```typescript
watch(actionController.lastActionResult, (resolved) => {
  if (resolved?.action !== 'viewMap' || !resolved.result.success) return;
  cartography.value = resolved.result.data?.cartography as CartographyView;
});
```

Set at every resolution — single-step, each link of
a `followUp` chain, and failures as well as successes. A fresh object is assigned
each time, so a `watch` fires even when two consecutive results are identical.
`data` reaches the acting seat only: it never rides `flowState`, a player view, or
the spectator view.

### Element Selections with validElements

When building custom UIs for element selections (`chooseElement`, `chooseElements`), use the **reactive `validElements` computed** instead of `getValidElements()`. This computed automatically updates when:
- The current selection changes
- Choices are fetched from the server
- The gameView updates

```typescript
const { validElements, currentPick } = props.actionController;

// Use the reactive computed directly - it updates automatically!
const selectableCards = computed(() => {
  if (currentPick.value?.type !== 'element') return [];

  return validElements.value.map(ve => ({
    id: ve.id,
    name: ve.display,
    // Full element data is included:
    image: ve.element?.attributes?.image,
    description: ve.element?.attributes?.description,
  }));
});
```

Each `EnrichedValidElement` includes:

| Property | Type | Description |
|----------|------|-------------|
| `id` | `number` | Element ID (for submitting selection) |
| `display` | `string?` | Display text for UI |
| `ref` | `{ id: number }?` | Reference for board highlighting |
| `element` | `GameViewElement?` | Full element with all attributes |

**A large candidate set is a board choice, not a long list.** If a custom UI
renders one button per `validElement`, decide what it does past a couple of
dozen. The auto panel's answer — hand the choice to the board and send focus with
it — is described under [AutoUI](#the-actionpanel-offers-hierarchy-never-free-text).
What a custom UI must NOT do is filter the list down: the engine's enumeration is
the whole enumeration, and narrowing belongs in the action definition.

**Why not `getValidElements()`?** Maps aren't reactive in Vue, so `getValidElements()` won't trigger re-renders when choices load. The `validElements` computed has built-in reactivity tracking.

See [Element Enrichment](./element-enrichment.md) for full documentation.

### Usage Patterns

**Every pick known (runs as soon as it opens):**
```typescript
// An action with all args provided
await actionController.start('draw', { args: { count: 3 } });

// An action that requires no selections
await actionController.start('endTurn');
```

**Wizard mode (multi-step actions):**
```typescript
// Start wizard mode - ActionPanel shows selection UI
actionController.start('move');

// Pre-fill the first selection immediately
actionController.start('move', { args: { piece: pieceId } });

// Prefill a future selection (auto-filled when that step becomes active)
actionController.start('move', {
  args: { piece: pieceId },
  prefill: { destination: targetCellId }  // Applied when 'destination' selection activates
});

// Custom boards can fill selections programmatically
actionController.fill('destination', cellId);

// Skip an optional selection (pass the selection's name)
actionController.skip('destination');

// Take a pick back (and every pick after it). Draw the control only where
// canClear() is true, as the Action Panel does: a value the game set, or a pick
// the server already holds (one a follow-up answered, say), cannot be cleared.
if (actionController.canClear('piece')) actionController.clear('piece');

// Cancel and clear
actionController.cancel();
```

**Reading controller state:**
```typescript
// Check if an action is in progress
if (actionController.currentAction.value === 'move') {
  // Show move-specific UI
}

// Show loading state during execution. Disabling always carries a reason —
// see v-disabled-reason in the Custom UI Guide.
<button v-disabled-reason="actionController.isExecuting.value && 'Finishing your last move.'">
  {{ actionController.isExecuting.value ? 'Working...' : 'Execute' }}
</button>

// Display errors
<div v-if="actionController.lastError.value" class="error">
  {{ actionController.lastError.value }}
</div>
```

## Error Handling in UI

The `actionController` provides error state that your UI should handle gracefully.

### Displaying Action Errors

<!-- typecheck: board -->
```vue
<template>
  <div class="game-board">
    <!-- Error toast/banner -->
    <Transition name="fade">
      <div v-if="actionController.lastError.value" class="error-banner" role="alert">
        {{ actionController.lastError.value }}
        <button aria-label="Dismiss" @click="dismissError">×</button>
      </div>
    </Transition>

    <!-- Game content -->
  </div>
</template>

<script setup lang="ts">
import type { TableBoardProps } from 'boardsmith/ui';

const props = defineProps<TableBoardProps>();

// The next action clears the error itself; this lets the player hide it sooner.
function dismissError() {
  props.actionController.lastError.value = null;
}
</script>

<style>
.error-banner {
  position: fixed;
  top: 1rem;
  left: 50%;
  transform: translateX(-50%);
  background: #e74c3c;
  color: white;
  padding: 0.75rem 1.5rem;
  border-radius: 4px;
  z-index: 1000;
}
</style>
```

### Loading States During Execution

Show feedback while actions are processing:

```vue
<template>
  <!-- Disable board interactions while executing -->
  <div
    class="game-board"
    :class="{ 'is-loading': actionController.isExecuting.value }"
  >
    <!-- Loading overlay -->
    <div v-if="actionController.isExecuting.value" class="loading-overlay">
      <span class="spinner" />
    </div>

    <!-- Action buttons -->
    <button
      v-for="action in availableActions"
      :key="action"
      v-disabled-reason="
        disabledActions?.[action] || (actionController.isExecuting.value && 'Finishing your last move.')
      "
      @click="executeAction(action)"
    >
      <!-- Only the button whose action is out says so, not every button. -->
      {{ actionController.executingAction.value === action ? 'Working...' : action }}
    </button>
  </div>
</template>

<style>
.game-board.is-loading {
  pointer-events: none;
  opacity: 0.7;
}

.loading-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.3);
}
</style>
```

### Handling Specific Error Types

Common error messages and how to handle them:

```typescript
async function handleAction(name: string, args: Record<string, unknown>) {
  try {
    await actionController.start(name, { args });
  } catch (e) {
    // actionController.lastError is already set, but you may want custom handling
  }

  // Check error after execution
  const error = actionController.lastError.value;
  if (error) {
    switch (true) {
      case error.includes('Not your turn'):
        // UI should already prevent this, but handle gracefully
        showToast('Please wait for your turn');
        break;

      case error.includes('not available'):
        // Action became unavailable (opponent moved, etc.)
        showToast('This action is no longer available');
        refreshAvailableActions();
        break;

      case error.includes('Invalid selection'):
        // Selection was rejected by the server
        showToast('Invalid selection - please try again');
        actionController.cancel();
        break;

      default:
        // Generic error display
        showToast(error);
    }
  }
}
```

### Preventing Errors with Validation

Check availability before showing interactive elements:

<!-- typecheck: board -->
```vue
<template>
  <!-- Only show clickable cards that are valid selections -->
  <div
    v-for="card in myHand"
    :key="card.id"
    class="card"
    :class="{
      'clickable': isCardPlayable(card),
      'disabled': !isCardPlayable(card),
    }"
    @click="isCardPlayable(card) && playCard(card)"
  >
    {{ card.attributes?.rank }}{{ card.attributes?.suit }}
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { findElements, type BaseElementAttributes, type GameViewElement, type TableBoardProps } from 'boardsmith/ui';

const props = defineProps<TableBoardProps>();

interface CardAttributes extends BaseElementAttributes {
  rank?: string;
  suit?: string;
}

const myHand = computed(() =>
  props.gameView ? (findElements(props.gameView, { className: 'Card' }) as GameViewElement<CardAttributes>[]) : [],
);

// Check if card can be played
function isCardPlayable(card: GameViewElement): boolean {
  // Must be our turn and action available
  if (!props.availableActions.includes('play')) return false;

  // If in wizard mode, check validElements
  const { currentPick, validElements } = props.actionController;
  if (currentPick.value?.name === 'card') {
    return validElements.value.some(ve => ve.id === card.id);
  }

  return true;
}

function playCard(card: GameViewElement) {
  if (props.actionController.currentPick.value?.name === 'card') {
    void props.actionController.fill('card', card.id);
  } else {
    void props.actionController.start('play', { args: { card: card.id } });
  }
}
</script>
```

### Error Recovery Patterns

```typescript
// Retry failed actions
async function executeWithRetry(
  name: string,
  args: Record<string, unknown>,
  maxRetries = 2
) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    await actionController.start(name, { args });

    if (!actionController.lastError.value) return; // Success

    if (attempt < maxRetries) {
      // Wait before retry (connection issues)
      await new Promise(r => setTimeout(r, 1000));
    }
  }

  // All retries failed
  showToast('Action failed - please try again');
}

// Reset UI state on persistent errors
function handlePersistentError() {
  actionController.cancel();
  // Refresh game state from server
  refreshGameState();
}
```

## Building Custom UIs

## Game View Data Structure

The `gameView` prop contains serialized game state. Each element has this structure:

```typescript
interface GameViewElement {
  id: number;              // Unique element ID - use this for action args!
  className: string;       // Element class name (e.g., 'Hero', 'Card')
  name?: string;           // Optional element name
  attributes: {            // Game-specific properties
    rank?: string;
    suit?: string;
    health?: number;
    // ... your custom properties
  };
  children?: GameViewElement[];  // Child elements
}
```

**Key point:** The `id` is at the top level, NOT inside `attributes`.

```typescript
// Correct - ID is at top level
const heroId = hero.id;  // ✓

// Wrong - ID is not in attributes
const heroId = hero.attributes.id;  // ✗ undefined
```

### Finding Elements by ID vs by Attributes

A common pattern is having UI data (like a selected equipment name) and needing to find the element's numeric ID for API calls. The element data you display comes from `attributes`, but the ID you need for actions is at the top level.

**The Problem:**
```typescript
// You have equipment stats displayed in the UI
const selectedEquipment = { name: 'Laser Rifle', damage: 10 };

// But you need the element ID to drop it
// How do you find the ID?
```

**The Solution:** Use `findElement` to search the hero's subtree. Its `name` criterion compares the element's own top-level `name` (the name the game gave the element when it created it), never anything in `attributes`. So this works only when the equipment element's `name` is the same string the UI is showing:

<!-- typecheck: game src/ui/drop-equipment.ts -->
```typescript
import { findElement, getElementId, type GameViewElement, type UseActionControllerReturn } from 'boardsmith/ui';

export async function dropEquipment(
  actionController: UseActionControllerReturn,
  hero: GameViewElement,
  selectedEquipment: { name: string },
): Promise<void> {
  // Only right when the element's own `name` equals the displayed name
  const equipment = findElement(hero, { name: selectedEquipment.name });
  const equipmentId = getElementId(equipment);

  if (equipmentId) {
    await actionController.start('dropEquipment', {
      args: { actingHero: hero.id, equipment: equipmentId },
    });
  }
}
```

### Helper Functions for Finding Elements

The `boardsmith/ui` package provides several helpers for finding elements:

| Function | Description | Use When |
|----------|-------------|----------|
| `findElement(view, { id, type, name, className })` | First element anywhere in the tree matching every criterion given | Finding one container, or the element for a known ID |
| `findElements(view, { id, type, name, className })` | Every element anywhere in the tree matching every criterion given | Finding all cards, squares, etc. |
| `findPlayerHand(view, seat)` | The hand owned by a seat, wherever it sits in the tree | Finding a player's hand |
| `getElementId(element)` | Get numeric ID from element | Extracting ID for action calls |

`findElement` and `findElements` have no attribute criterion: `name` is the element's own `name`, and `type` is the `$type` attribute only. To match on any other attribute, take the candidates with `findElements` and filter on `attributes` yourself.

**Example: Equipment Modal**

```typescript
// User selects equipment from a modal showing equipment data
const selectedEquipmentName = 'Plasma Cannon';

// Find the hero that has this equipment
const hero = findElement(gameView, { className: 'Hero' });

// Find the equipment element by name within the hero.
// This assumes each equipment element's own `name` is its display name.
const equipment = findElement(hero, { name: selectedEquipmentName });

if (equipment) {
  console.log('Found equipment ID:', equipment.id);  // e.g., 42
  await actionController.start('dropEquipment', {
    args: { actingHero: hero.id, equipment: equipment.id },  // Use the numeric ID
  });
}
```

**Example: Finding Any Element by Name**

```typescript
// Find a room anywhere in the game by its unique name.
// The game must have created the room with the name 'alpha-3'.
const room = findElement(gameView, { name: 'alpha-3' });
if (room) {
  await actionController.start('moveTo', { args: { destination: room.id } });
}
```

**Example: Finding an Element by an Attribute**

When the value you have is stored in an attribute rather than in the element's `name` (here a `roomId` attribute), `{ name }` will not find it. Filter on the attribute instead:

```typescript
// Every room, then the one whose roomId attribute matches
const room = findElements(gameView, { className: 'Room' })
  .find(el => el.attributes?.roomId === 'alpha-3');
if (room) {
  await actionController.start('moveTo', { args: { destination: room.id } });
}
```

## Calling Actions from Custom UIs

### Taking an action with `start()`

A board takes every action with `start()`, and a board's controller has no `execute()`: the Action Panel shows what the board started and follows it, so the two never tell different stories. With every pick given, the action runs as soon as it opens.

**Decision Guide:**

```
Do you have ALL required selection values?
├── YES → start('action', { args: { every: value } })   runs at once
│
└── NO → start('action')                                 the panel and the board ask
    │
    ├── Do you have SOME values to pre-fill?
    │   └── YES → start('action', { args: { known: value } })
    │
    └── Should later selections auto-fill when they become active?
        └── YES → start('action', { prefill: { later: value } })
```

**Common Patterns:**

```typescript
// Pattern 1: No selections required (e.g., endTurn, pass)
await actionController.start('endTurn');

// Pattern 2: All selections known (direct board click)
await actionController.start('move', {
  args: { piece: clickedPiece.id, destination: clickedCell.id },
});

// Pattern 3: Let the panel and the board ask for every selection
actionController.start('play');

// Pattern 4: Pre-fill first selection, let user choose rest
actionController.start('move', { args: { piece: clickedPiece.id } });

// Pattern 5: Pre-fill dependent selection (auto-fills when reached)
actionController.start('dropEquipment', {
  args: { actingHero: hero.id },
  prefill: { equipment: equipmentId }  // Applied when 'equipment' step activates
});
```

**args vs prefill:**

- `args`: Applied immediately when `start()` is called. Use for selections that are available now.
- `prefill`: Applied later when that selection step becomes active. Use for dependent selections where the choice isn't visible until a prior selection is made.

When calling `actionController.start()` or `actionController.fill()`, pass **numeric element IDs**:

```typescript
// For chooseElement / chooseElements selections, pass the element ID
await actionController.start('dropEquipment', {
  args: { actingHero: hero.id, equipment: equipment.id },  // numbers (e.g., 42, 17)
});

// For chooseFrom selections, pass the choice value
await actionController.start('selectColor', {
  args: { color: 'red' },  // The actual choice value
});
```

The framework automatically converts element IDs to actual element objects before passing to the action's `execute()` handler.

### Complete Custom UI Flow Example

```typescript
// 1. Find elements in gameView
const myHeroes = computed(() =>
  findElements(props.gameView, { className: 'Hero' })
    .filter(m => m.attributes?.player?.seat === props.playerSeat)
);

// 2. User clicks a hero
async function onHeroClick(hero: GameViewElement) {
  if (!props.availableActions.includes('dropEquipment')) return;

  // 3. Start wizard mode with hero pre-selected
  await props.actionController.start('dropEquipment', {
    args: { actingHero: hero.id }  // Pass numeric ID
  });
}

// 4. User clicks equipment (using validElements from actionController)
async function onEquipmentClick(equipment: GameViewElement) {
  const { currentPick, validElements } = props.actionController;

  // Check if this equipment is selectable
  if (currentPick.value?.name !== 'equipment') return;
  if (!validElements.value.some(ve => ve.id === equipment.id)) return;

  // Fill the selection with the equipment ID
  await props.actionController.fill('equipment', equipment.id);
}
```

### Debugging Action Calls

To debug what's being sent to the server, add logging:

```typescript
async function executeAction(name: string, args: Record<string, unknown>) {
  console.log('[Action]', name, 'args:', JSON.stringify(args, null, 2));
  await props.actionController.start(name, { args });
}
```

Or check the Network tab in browser dev tools - look for WebSocket messages or `/action` API calls.

### Example: Custom Game Board

<!-- typecheck: board -->
```vue
<script setup lang="ts">
import { computed, ref, watch, nextTick } from 'vue';
import {
  useBoardInteraction,
  useFLIP,
  findPlayerHand,
  getCards,
  type GameViewElement,
  type UseActionControllerReturn
} from 'boardsmith/ui';

const props = defineProps<{
  gameView: GameViewElement | null;
  playerSeat: number;
  isMyTurn: boolean;
  availableActions: string[];
  actionController: UseActionControllerReturn;
}>();

const boardInteraction = useBoardInteraction();
const containerRef = ref<HTMLElement | null>(null);
const { capture, animate } = useFLIP({
  containerRef,
  selector: '[data-element-id]',
});

// Extract data from game view
const myHand = computed(() => {
  const hand = findPlayerHand(props.gameView, props.playerSeat);
  return hand ? getCards(hand) : [];
});

// Handle card click
async function onCardClick(card: any) {
  if (!props.isMyTurn) return;
  if (!props.availableActions.includes('play')) return;

  // Check if card is selectable via board interaction (wizard mode active)
  if (boardInteraction.isSelectableElement(card)) {
    boardInteraction.triggerElementSelect(card);
  } else {
    // Direct action execution
    await props.actionController.start('play', { args: { card: card.id } });
  }
}

// Animate state changes
watch(() => props.gameView, (newView, oldView) => {
  if (containerRef.value && oldView) {
    capture();
    nextTick(() => {
      animate();
    });
  }
});
</script>

<template>
  <div ref="containerRef" class="game-board">
    <div class="hand">
      <div
        v-for="card in myHand"
        :key="card.id"
        class="card"
        :class="{
          'highlighted': boardInteraction.isHighlighted(card),
          'selected': boardInteraction.isSelected(card),
          'selectable': boardInteraction.isSelectableElement(card),
        }"
        :data-element-id="card.id"
        @click="onCardClick(card)"
      >
        {{ card.attributes?.rank }}{{ card.attributes?.suit }}
      </div>
    </div>
  </div>
</template>
```

## Related Documentation

- [Core Concepts](./core-concepts.md) - Understanding game state
- [Actions & Flow](./actions-and-flow.md) - How actions work
- [Element Enrichment](./element-enrichment.md) - Using validElements for custom selection UIs
- [Game Examples](./game-examples.md) - Real UI implementations
