# Real-time games

A real-time game declares `"backend": "realtime"` in `boardsmith.json`. It has no
server rules: every player's browser runs the same step function, and a relay
keeps them in step. The relay plays 20 steps a second by default. Each step, it
sends every page the inputs the seats sent for that step and a fresh random
number. The relay never reads an input or a state. It only carries them,
compares the pages' checksums, and checks the states it hands on.

## The project

`boardsmith init <name> --realtime` (with `--rulebook <path>` or `--without-rulebook`)
writes one: the rules entry, the page's UI (`src/ui/index.ts`) with its controls, a
board, the touch D-pad and action button, a test that plays an input log
with `playRealtime`, and the smoke spec below.

- **Rules.** The rules entry (`src/rules/index.ts`, or `paths.rules`) exports
  the game as `realtimeGame`: `{ seats: { min, max }, setup, step, outcome }`
  from `boardsmith/realtime`. `step` takes the state and that step's inputs and
  returns the next state, using whole numbers only.
- **End.** `outcome(state)` returns null while the match plays, and
  `{ winners }` once the state says it has ended: the seats that won, several
  for a tie, none when nobody won (a loss for everyone). A game whose rules
  call an end a draw returns `{ draw: true }` instead, so a host can record it
  apart from a loss. Once it names an outcome, the match takes
  no more steps (in `playRealtime` too), so the result stands. A game that
  never ends returns null. The page stops if it names a seat the match does
  not have, or one seat twice, or a draw with winners.
  The scaffold's game ends once every cell is painted, won by the seats that
  painted the most.
  `boardsmith lint` and `boardsmith validate` enforce this with the
  whole-number rules (`configs.realtime` in `boardsmith/eslint-plugin`).
- **Seats.** `seats` is the range a host seats the game at. `boardsmith build`
  publishes it as the manifest's `playerCount`. `boardsmith dev` seats
  `seats.min` unless `--players` names a count within the range.
- **Bots.** `botInput(state, { seat, random })`, optional, returns the input a
  bot sends for `seat` this step, or null for none. Every page runs it for
  every seat a bot plays, from the state before the step, so no bot sees
  another's input for that step, and the whole-number rules apply to it as to
  `step`. `random` draws from the seed and the step's relay number, apart for
  each seat. A game with `botInput` publishes `capabilities.bots: true`; one
  without has no bots, and a host may give it none. Only the host gives a seat
  to a bot, at a step boundary; a page cannot, and a player who sends nothing
  keeps their seat. `boardsmith dev --bot 2` gives seat 2 to the game's own
  `botInput`, and `--lobby` fills the
  seats no browser checked in for with bots, after seating every browser, so
  one person can play alone.
- **Scenarios.** `scenarios`, optional, maps a name to a function that builds
  a start position from what `setup` gets (`{ seats, publicRandom }`), so a
  developer can open on the position one rule needs. A match that names one
  starts from it in place of `setup`, and `step` carries on as usual. The
  match identity carries the name (`scenario`, left out for setup), so every
  page starts from it, and `playRealtime` starts from the `scenario` an input
  log names. A name the game does not declare is refused, naming the ones it
  does.

  ```typescript
  scenarios: {
    'Almost painted': ({ seats }) => ({ pawns: START.slice(0, seats), cells: oneCellLeft() }),
  },
  ```
- **Page.** BoardSmith builds the page from the rules entry and `src/ui/index.ts`,
  whose default export says what the game draws on it (see the next section).
  A project has no `index.html` of its own, and its `vite.config` does not shape
  the page: `boardsmith dev` and `boardsmith build` use BoardSmith's settings.
  Build bundles the page and the simulation together.

`boardsmith validate` checks the metadata, types, lint, bundle size and
required files (`package.json`, the rules entry and `src/ui/index.ts`). It loads the
game headless, checks its seat range and `botInput`, and plays it twice from
one seed with no input at both ends of the range, and for a game with
`botInput` twice more with a bot at every seat. It fails if the checksums of the state after
setup and after every step differ. This is a smoke check. Empty inputs reach no
input-dependent code, so the lint is the reliable guard against `Math.random`
and fractions.

## The page

`src/ui/index.ts` default-exports what `defineUi` from `boardsmith/ui` returns, as
a table game's does. The scaffold's:

```ts
export default defineUi<typeof realtimeGame>({
  board: PaintBoard,
  controls: CONTROLS,
  input: paintInput,
  touchControls: TouchControls,
});
```

BoardSmith's page joins the match once, so it plays the same served directly and
inside a host's frame (see "Running under a host" below). It draws the same shell
as a table game's page: a row for each seat, named as the host names its player
(`Seat 1` and so on for a seat it does not name, see "Running under a host"),
with the viewer's marked, the connection dot, the controls menu, toasts, the
shared theme and the Action Panel. Presence, turn status and a log are not part
of it, since the relay sends none: the drawer and the phone toggle name only the
players. A board reads the same names from its view's `names`, one per seat,
seat 1 first.

A real-time game must give `board`, `controls` and `input`; the rest is optional:

- `controls` lists every control a player has, as `{ name, label, keys }`,
  `keys` being `KeyboardEvent.code` names (`'ArrowUp'`, `'KeyW'`, `'Space'`).
  The Action Panel shows each as a press-and-hold button, with its keys on it
  at desktop width. A button is held while a mouse button, a touch, or Space or
  Enter on the focused button holds it, and a tap shorter than a step still
  counts once. Its keys hold it anywhere on the page, except Space and Enter
  while a button has focus, which press that button only. A key pressed with
  Ctrl, Alt or Cmd down is left to the browser as a shortcut, so `keys` may
  not name a Ctrl, Alt or Cmd key itself.
- `input(active)` turns the controls held now, or pressed since the last step,
  the most recently pressed first, into the step's input, or null for none.
- `board` is the game's component, given `RealtimeBoardProps<State>`: `view`
  (the `RealtimeView` to draw, every frame), `held` (the controls held now) and
  `hold(holder, control)`, where `control` may be a list held together, such
  as a diagonal D-pad's `['up', 'right']`. Keys, panel buttons and the game's own controls
  all hold through this one input state, so the panel, the board and the input
  sent never disagree.

### Options

- `seatColors`: each seat's colour, seat 1 first, on its row, its token and the
  action bar's token. Default: BoardSmith's seat palette. A game that draws
  seats in its own colours passes the same list its board uses, so the board
  and the panel agree. It needs a colour for every seat up to the game's
  `seats.max`, or the page says so and does not join the match.
- `playerColorMarks`: `'stripe'` and `'name'` mark each seat card in its colour.
- `playerOrder`: `'seat'` (the default) or an explicit seat list, seats left
  out following in seat order. There is no `'turn'`, since a real-time game
  has no turns.
- `sidebarStartsCollapsed`: start the sidebar on its rail; the player can still
  open it.
- `preferences`: the game's own player preferences, from `definePlayerPreferences`,
  listed in the controls menu (see [Game preferences](./ui.md#game-preferences)).
- `seatOut(seat, current)`: marks a seat the game has put out, such as a pawn
  that fell. Return a short label, such as `'Fell'`, or null while the seat is
  in. BoardSmith crosses that seat's token in the open cards, the rail and the
  phone strip, outlines its card with a dashed line and strikes its name, and
  screen readers hear the name and the label together. It runs on every step's
  `current`, so the mark clears as soon as the game brings the seat back.
- `phoneStripExtra: 'below'`: puts `stats` under the token in the phone strip
  instead of beside it, so six seats with a small score fit at 390px.

The Action Panel starts OFF, as on a table's custom board, and the player turns
it ON from Actions, which is always there, by keyboard too and over a board that
hides the chrome.

A board can call `useHideChrome`, `useMenuCommands` and `useToast`, as a table
board can (see [Asking the page for more](./ui.md#asking-the-page-for-more)).

### Components beside the board

Each is a Vue component given to `defineUi`. `current` is the typed state the
last step left. It changes once a step, not every frame, so a score in the panel
redraws only when a step changes it.

- `stats`, given `seat`, `compact` and `current`: on each open card with
  `compact` false, and under each token in the rail and beside it in the phone
  strip with `compact` true.
- `details`, given `seat` and `current`: across each open card, under its stats.
- `sidebar`, given `current` and `players`: under the seat list.
- `actionPanel`, given `controls`, `held` and `hold`: replaces the control
  buttons. Hold through `hold`, so keys, this panel and the board share one
  input state; it must still offer every control.
- `touchControls`, given `held` and `hold`: the game's touch controls, along
  the bottom of the board area above the action bar. A touch D-pad or action
  button from `boardsmith/client` reports through `hold` from its `onChange`
  and draws `held` with its `show()` (see
  [boardsmith/client](./api/client.md#touch-d-pad)). Taps pass through the row
  except on BoardSmith's touch controls; a control of the game's own sets
  `pointer-events: auto`. The board gets room to scroll
  clear of the row, and a board that should fit above it instead sizes itself
  to `--bsg-board-visible-height`. Put touch controls here, not in the board: the match keeps
  running while a phone's player list is open, so the list ends above the
  controls and the action bar, its backdrop leaves them usable, and a tap on
  the backdrop closes it. On a screen too short for a seat card above the
  controls, the list covers their top.
  The row is hidden, but stays mounted, while the viewer may not act: for a
  watcher, while the match is paused or reconnecting, and once it has stopped
  or ended. Put nothing there that must stay on screen, such as a display of
  the game's state.

  Place controls that swap sides for a left-handed player by
  `useHandedness()` from `boardsmith/ui`, a ref of `'right'` or `'left'`. While
  a control that calls it is mounted, the controls menu offers Right-handed or
  Left-handed under Preferences. The choice swaps the controls at once and is
  kept across reloads for every BoardSmith game. The scaffold's
  `TouchControls.vue` does this:

  ```ts
  const hand = useHandedness();
  // <div class="touch" :class="{ 'left-handed': hand === 'left' }">
  ```

### While nobody can play

A seat a bot plays is marked `(bot)` in the player list, as `Seat 2 (bot)`.
While a bot plays the viewer's own seat, the page sends no input, the panel is
empty and the status line says `A bot plays your seat.` A board reads the bot
seats from its view's `bots`.

The panel shows the controls only while the viewer holds a seat and the match
is playing. While it is paused or reconnecting, once it has ended, and for a
watcher, the panel is empty, every hold lets go, and a status line over the
board says why. Once the match has ended, the line names the winners:
`Game over. Ada wins.`, `Game over. Ada and Seat 3 win.`,
`Game over. Nobody wins.` or `Game over. It is a draw.` A board reads the same result from its view's
`outcome`. A hold
also lets go when its touch is cancelled, its button loses focus, or the page
loses focus. When the game stops, the page says why in text and in a toast.

## The dev host

`boardsmith dev` serves the dev host at `/`: a bar above the game page, which
it frames as a platform does. The bar names the game and its seat count and,
once a match plays, offers New game, which starts a fresh match for every open
browser on the same seats and bots, each browser keeping its seat. A game with
`scenarios` gets a picker beside it, Normal start or one scenario, and the bar
says which one the match started from; the dev host keeps it, so a reload or a
browser that opens later shows it too. Under `--lobby`, New game appears once
the lobby has started the first match. `/index.html` serves the game page on
its own, without the bar.

## The smoke test

`tests/browser/smoke.spec.ts` is one call, `defineRealtimeSmokeTest({ game:
realtimeGame, controls })` from `boardsmith/testing/browser`. Each control is a
key as Playwright names it (`{ key: 'Space' }`) or a touch control's selector,
held at a share of its size (`{ touch: '.bs-touch-dpad', at: { x: 0.5, y: 0.9 } }`).
An Action Panel button is a touch control too: `{ touch: '[data-bs-control="up"]' }`.
`boardsmith smoke` serves the game with `boardsmith dev` and opens two pages,
seat 1 on a phone-sized touch screen and the next on a desktop inside a host's
frame, which answers its relay requests as a platform does. It presses each
control on seat 1's page in order and fails unless the page sent an input, both
pages played it, both hold the state `playRealtime` gives for the steps the
relay sent, and that state differs from the one the same steps give without
the press. Any page error fails it too. It runs in the game's own
`@playwright/test`, which `boardsmith init --realtime` lists in `devDependencies`,
and the Chromium `boardsmith install-browser` downloads for it. List every
control a player has, each way it can be pressed, in an order where each press
changes the state.

## What a real-time upload contains

`boardsmith build` writes `dist/ui/` (the page and its assets), the `public/`
files and cover art, and `dist/manifest.json`. It writes no `rules/`.
`boardsmith publish` uploads these files:

| Path in the upload | From |
|---|---|
| `boardsmith.json` | `dist/manifest.json`: `backend: "realtime"`, `playerCount` from `realtimeGame.seats`, `engineRevision`, `realtimeProtocol` (the `REALTIME_PROTOCOL_VERSION` its page speaks, where a table or world manifest has `rulesWire`), and capabilities with every member false except `spectators`, and `bots` when `realtimeGame.botInput` exists |
| `index.html` and its assets | `dist/ui/`, at the root |
| everything else | the rest of `dist/` (public files, cover art), where build wrote it |

There is no `rules.js`. A table or world upload has one at the root.
`readDistDir` in `src/cli/lib/zip.ts` is the one place this layout is built,
and `boardsmith verify` hashes exactly these files.

## The message format

`boardsmith/realtime/protocol` defines the messages the client runtime and
every relay exchange. It has no browser code, so a platform relay can import
it. `REALTIME_PROTOCOL_VERSION` names the format. A page sends it in its
`hello`, a relay in its `snapshot`, and each side refuses a version it does
not speak. `boardsmith contract` fails when a message, a parser or a shared
constant changes while `REALTIME_PROTOCOL_VERSION` stays the same (see
[engine-contract.md](./engine-contract.md#the-real-time-protocol-version)).

`parsePageMessage` and `parseRelayMessage` read a message and check its
envelope and counters. They check whole step numbers, checksums and relay
numbers in range, and seats within the match. The game checks its own input.
The receiving relay checks what a page may do (its seat, its message rate) and
whether a step or state fits the match.

What a page sends:

- `hello`: the first message on every connection. It holds the page's match,
  seat and the state it holds (`{ step, checksum }`), or nulls for a page that
  holds none.
- `input`: a seated page's input for a step. An input for a step the relay has
  already played applies at its next step.
- `checksums`: the checksum of the page's state after each step it ran. Its
  `snapshot` counts the snapshots the page has installed on this connection,
  so the relay drops checksums sent from a state it has since replaced.
- `state`: the page's state after a step, answering a `capture`.
- `control`: `pause`, `resume`, or `speed` with `stepsPerSecond` from 1 to
  `MAX_STEPS_PER_SECOND`.

What the relay sends:

- `snapshot`: the one way a page takes a state. The relay sends one on joining,
  late joining, reconnecting and desync repair. It carries the match identity
  (id, seed, seat count, and the scenario it starts from, left out for setup),
  the page's seat, a `base` and the steps after it, and
  the relay's status. The base is one of three:
  - `{ from: "setup" }`: the match's setup.
  - `{ from: "state", step, checksum, state }`: a state the relay checked with
    `snapshotStateProblem` before sending it. The page checks it again before
    installing it.
  - `{ from: "held", step, checksum }`: the page keeps the state it named in
    its hello.

  After a snapshot, the page plays the steps from the one after the base. Its
  next checksum is for that step, and its inputs are for steps after the ones
  it was given.
- `step`: the next step, with each seat's input and the relay's number. Its
  `bots` lists every seat a bot plays that step, in seat order, each once, and
  is left out when no bot plays. A seat in it has no input of its own. Since
  every step carries the whole list, a page that starts from any snapshot
  plays the bots alike without hearing when a seat changed hands.
- `capture`: asks for the page's state after a step. It carries a `base`, as a
  snapshot does, and every step from the one after the base through the step
  it asks about. The page plays them again from the base, in batches of
  `CAPTURE_BATCH_STEPS` that let the browser draw between them, and answers
  with a `state`. A page keeps no step once it has played it, so a capture
  is the only way it can reach an earlier state.
- `status`: `{ paused, stepsPerSecond }`. While paused, a page stops smoothing
  between steps.
- `refused`: the relay will not play with this page. The page shows the reason
  and does not reconnect.

### How a relay uses it

The dev host's relay (`src/cli/dev-host/realtime-relay.ts`) follows this
format, and a platform relay must too:

- **Desync.** When two pages send different checksums for a step, the relay
  pauses and captures each page's state after it. The state most pages agree
  on wins, and the host breaks a tie (the dev relay counts the page that joined
  first as the host). It must be a state whose own checksum matches. Each other
  page gets a `snapshot` from that state, and play resumes. The capture
  carries the relay's own base (the match's setup, or the state it recovered
  the match from) and the steps after it, so a page that is not deterministic
  reaches a different state than the one it held. The relay never asks a
  repaired page about a step before its new base, since its checksums from
  before it came from a state it no longer plays on. The relay keeps one
  agreed checksum a step, so a late joiner or a page that lags far behind is
  still compared on every step. Checksums that arrived while the relay was
  paused are compared once play resumes. When no page's state checks out, the
  relay resumes, stops comparing and keeps no more checksums.
- **Bots.** Only the host gives a seat to a bot or takes it back (the dev
  relay's `setBots(seats)`); no page message can. A relay for a game whose
  manifest has `bots: false` refuses any bot seat. A change applies from the
  next step the relay plays, and the inputs the seat's page had waiting are
  dropped, as is any input it sends while its bot plays. The page keeps the
  seat. A new page never takes a seat a bot plays, and a page that names it in
  its hello watches instead. Silence never gives a seat to a bot: only the
  host does.
- **Reconnect.** `startRealtime` takes `connect`, a function that opens a
  freshly authorised socket for each try. Without it, a page under a host asks
  its host for the relay's address on each try (see the next section), and any
  other page opens `REALTIME_RELAY_PATH` on its own host, as `boardsmith dev`
  serves it. After losing the relay, the page keeps
  its state, reconnects with growing delays (`RECONNECT_DELAYS_MS`), then
  keeps trying at the longest one and never gives up, and says hello with the
  state it holds. A page that becomes visible again, comes back online or is
  restored from the back-forward cache tries at once and starts its delays
  afresh, so a player who switched apps on a phone rejoins without a reload. A relay that agrees with that state answers
  with a `held` snapshot. Otherwise it answers with the match from its own
  base. A page that comes back naming its seat gets it even when the relay
  has not yet seen its old connection close; the old connection is refused.
- **Relay restart.** A relay that has not started playing, whose first pages
  come back holding a match, recovers that match from them. It waits for every
  connected page's hello, then picks the held state most pages share, with the
  host breaking ties. It captures that state from one page, with a `held`
  base and no steps, and checks it,
  passing over a page whose state does not match its checksum. Then it plays
  on from it, seating the pages that held a seat before fresh ones.

## Running under a host

The game's page asks for no address of its own, so it knows
nothing about the platform it is published on. A platform that frames the page
gives it each relay address through `postMessage`, the way a table game's frame
talks to its table. The page holds no credential, and no cookie can reach the
relay on its behalf.

1. The host loads the page in a frame whose address has the query parameter
   `REALTIME_HOST_PARAM` (`boardsmith-host`, any value). Only then does the
   page ask its host. A page whose address has it but that no window frames
   stops and says so.
2. On every try to reach the relay, the page posts the window that frames it a
   `relay-request`, and opens a socket to the address the host answers with.
3. The page takes an answer only from the window that frames it
   (`event.source === window.parent`) and only for its current request's
   `requestId`. It does not check the host's origin, so a game never needs to
   know which platform runs it.
4. A request the host leaves unanswered for `RELAY_ADDRESS_TIMEOUT_MS` (10
   seconds) counts as a failed try, so the reconnect delays
   (`RECONNECT_DELAYS_MS`) apply and a page never waits forever.

Every bridge message has `source: "boardsmith-realtime"`
(`REALTIME_BRIDGE_SOURCE`). `boardsmith/realtime/protocol` defines them, and
`REALTIME_PROTOCOL_VERSION` names their format with the relay messages.

- `relay-request`: from the page, `{ version, requestId }`. A host reads it,
  and every other message from the page, with `parsePageBridgeMessage`, which returns null for a
  message that is not part of the bridge and refuses one from another protocol
  version.
- `game-over`: from the page, `{ version, winners }` or `{ version, draw: true }`,
  when the game's `outcome` first names how it ended. The winners are seat
  numbers, several for a tie, none when nobody won; `draw: true`, with no
  winners, is a draw. A host can then show the result and offer
  another match. A page posts it again after each snapshot that leaves the
  match ended (a reload, a reconnect, a desync repair), so a host should take
  a repeat as the same result; a page given the next match posts that match's
  end afresh. The page posts it from the
  frame that draws the end, so a hidden page posts once it is shown again.
  The relay hears nothing of it.
- `relay-address`: from the host, `{ requestId, url, names }`. The `url` is a
  `ws:` or `wss:` address with no `#fragment`, freshly authorised for this one
  try (on a platform, a new one-time code, say). The page reads it with
  `parseHostBridgeMessage`, as it reads every message from the host. `names` is each seat's player name, seat 1 first,
  one for every seat of the match, by the seat numbers the relay plays them
  under; null names no one, and a name may not be blank. Leave it out to name
  no seat. The page shows `Seat N` for a seat with no name, takes the names
  afresh with every answer, and stops, saying why, when they do not cover the
  match's seats exactly.
- `relay-refused`: from the host, `{ requestId, reason }`. The page shows the
  reason and does not ask again.
- `realtime_ready`: from the page, `{ version, hostBar }`, once it is mounted.
  `hostBar: true` says the page draws the host's utility bar itself, so the
  host can drop its own; a page that leaves it out draws none.
- `host_action`: from the page, `{ version, action }`, when the player picks
  one of the host's bar items. `action` is one of `home`, `help`, `chat`,
  `messages`, `report_bug`, `leave`, `copy_lesson_link` and `reload_update`
  (`HOST_ACTIONS`). A page names an action and never a URL; the host decides
  what it does, and confirms anything that cannot be undone, such as leaving.
- `safe_area`: from the host, `{ top, right, bottom, left }`, the frame's safe
  areas in CSS pixels, each 0 or more.
- `realtime_theme`: from the host, `{ theme, scheme }`: `--bsg-*` token
  overrides and a pinned colour scheme (`light`, `dark` or `auto`), each left
  out to keep what the page has.
- `host_chrome`: from the host, the bar it offers: `items`, the actions above
  it offers now, each once (`[]` for none); `unread`, `{ chat, messages }`
  counts; `connection`, `good`, `slow` or `lost`; `helpUrl`, where Help opens
  (an `http:` or `https:` address, only with `help` among the items; without
  it, Help sends `host_action`); `notice`, a line about pacing or bots at work;
  and `theme`, `--bsg-*` tokens for the bar alone. All but `items` may be left
  out. The host offers `reload_update` only while an update is waiting, and
  sends a new `host_chrome` whenever any of it changes. A page that hears none
  offers no host items. A `boardsmith/stepped` table, world or tutorial page
  takes the same `host_chrome` and `safe_area` on its own frame messages
  (`source: 'shufflewick'`), says it draws the bar with `hostBar: true` on its
  `game_ready`, and posts `{ source: 'shufflewick-game', type: 'host_action',
  action }`, with no `version`. A tutorial page draws the bar over its steps,
  and the table page it frames draws none.

The page does its side of the last five on its own: it posts
`realtime_ready` with `hostBar: true` once mounted, draws the host's items in
its phone menu and sidebar footer, posts `host_action` for the one picked,
applies `safe_area` as the `--bsg-safe-*` insets and `realtime_theme` as the
page's look, and shows a `slow` or `lost` connection on its connection dot and
in a line over the board, beside the status line, that a screen reader also
hears.

A host answers every request, posting the answer to that frame's window with
the frame's origin as the target, since the address is a credential. An answer
the page cannot read stops it with what it takes.

`stateChecksum` and the `InputValue` and `StepRecord` types are exported only
from `boardsmith/realtime/protocol`, which has no browser code, so a relay on a
runtime without the DOM, such as a Cloudflare worker, imports everything it
needs from it. It typechecks under a consumer's `strict` and
`noUncheckedIndexedAccess`, so a Nuxt play page can import it too (#1918).
