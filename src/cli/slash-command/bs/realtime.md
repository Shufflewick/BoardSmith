# The Real-Time Route

A real-time game has no turns: every player's browser runs the same step function 20 times a
second, and a relay keeps the pages in step (`node_modules/boardsmith/docs/realtime-games.md`).
It has no actions, no flow, no GameShell, no seat views and no undo; its Action Panel holds its
controls. This file says what each pipeline step does instead. Where a step's own file says "Real-time game", follow
the section of this file it names; everything that file says and this one does not replace
still applies.

## Which Route a Game Takes

`boardsmith.json` `backend` is the one record: `"realtime"` takes this route, anything else
(`"table"`, `"world"`, or no `backend`) does not. Every step reads it from there, never from
memory or the sketch, so a resumed build or a fresh subagent takes the same route as the run
that scaffolded it.

## Choosing the Backend

Chosen once, in `/bs-ingest-rules` before Step 1 scaffolds, since `init` writes it and nothing
changes it later. Before transcription or the interview starts:

- If the designer said how the game is played, or the source plainly states it (players act at
  the same time, continuously, against a clock rather than in turns), use that.
- Otherwise ask the designer one question: "Do players take turns, or does everyone act at once,
  all the time, like an arcade game?" Turns, or phases where players choose and then reveal, are a
  table game. Everyone acting at once all the time is real-time.
- An answer that does not settle it goes back to the designer. Never pick a backend on your own
  guess.

Real-time adds `--realtime` to the `init` command line `ingest/scaffold.md` gives, and nothing
else changes on it (`--rulebook`, `--without-rulebook`, `--additional-source` and
`--into-existing` work the same):

```bash
npx boardsmith init <name> --realtime --rulebook <absolute-rulebookPath>
```

`init` refuses `--realtime` with `--world` or `--sim`. It writes `"backend": "realtime"`, a rules
entry (`src/rules/index.ts`) exporting `realtimeGame` typed with `RealtimeGame`, the page
(`index.html` and `src/ui/main.ts`, which mounts `RealtimeShell` with the controls in
`src/ui/controls.ts`, the board `src/ui/PaintBoard.vue`, and `src/ui/TouchControls.vue` with the
touch D-pad and touch action button), starter tests (`tests/game.test.ts` plays input logs with
`playRealtime`, `tests/controls.test.ts` checks the input the controls send, and
`tests/board.test.ts` is the board's and the touch controls' component test), and the smoke spec (`tests/browser/smoke.spec.ts`). The scaffold's
Verification Sequence runs unchanged: `boardsmith typecheck`, then `npx boardsmith dev --no-open`
until it prints `Ready! Press Ctrl+C to stop.`, then kill it. Real-time dev does not print the
"Skipping auto-open" line; the ready line is the one to wait for.

Required reading for every real-time step that touches code, in place of the table docs
(`core-concepts.md`, `actions-and-flow.md`, `custom-ui-guide.md`, `ui-components.md`):
`node_modules/boardsmith/docs/realtime-games.md` and the touch controls in
`node_modules/boardsmith/docs/api/client.md`. Keep out of the table rules the Action Panel stands
on (`useBoardInteraction`, actions, picks): a real-time game reaches its panel through
`RealtimeShell` alone.

## The Page and Its Controls

A real-time game's UI is its page: `index.html` mounts `RealtimeShell` from `boardsmith/ui`,
which draws the shared chrome (seat rows, connection status, toasts, theme) and the Action Panel
around the game's board component. There is no `src/ui/uis.ts` and no GameShell, so rules about
them do not apply. The Action Panel rule does, in this form:

- **Every control is in the Action Panel.** Each control a player has is one entry in
  `RealtimeShell`'s `controls` (`{ name, label, keys }`). The panel shows it as a press-and-hold
  button that works by mouse, touch, and Space or Enter on the focused button, and its keys hold
  it anywhere on the page. A control the panel does not list is unfinished.
- **One input state, so the panel and board never disagree.** Keys, panel buttons and the game's
  own touch controls all hold controls through it: the board gets `held` and `hold(holder,
  control)` (`RealtimeBoardProps`), so does `RealtimeShell`'s `#touch-controls` slot, and a touch
  control reports through `hold` and draws what `held` says with its `show()`. `RealtimeShell`'s `input(active)` turns the held controls into the
  step's input. The board never keeps a held state or a key handler of its own.
- **Touch.** On a touch screen the game may add the touch D-pad and touch action button
  (`createTouchDpad`, `createTouchActionButton`, placed by `useHandedness`), wired as above, in
  `RealtimeShell`'s `#touch-controls` slot, never inside the board: there they stay usable while
  the phone player list is open. The slot shows only while the viewer may act (seated, playing, not
  stopped or ended), so put no display of game state in it. Place controls that swap sides by `useHandedness()` from
  `boardsmith/ui`, not by `handedness` directly, so the controls menu offers the player the choice
  of hand. The panel buttons work by touch too.
- **Design-session mocks** show the board with the Action Panel's control buttons beside it, at
  phone width with any touch controls and at desktop width with the keys on the buttons. Tokens
  and directions work as `ingest/design-session.md` says.

## Tests

- **Rules tests** play input logs: `playRealtime(realtimeGame, { seed, seats, steps })`, where
  each step is `{ inputs: { <seat>: <input> }, reveal }`. A test of a rule builds the log that
  reaches it and asserts on the state it returns. There are no verbs, so the verb-dispatch rules
  (`doAction`, every verb dispatched through the engine) find nothing and do not apply.
- **The playthrough** replaces the random-sim playthrough (`simulateRandomGames` takes a table
  `Game` class and cannot play a real-time game). Write a bounded input-log playthrough: a log of
  a fixed number of steps, at the chunk's lowest and highest seat counts, that reaches the chunk's
  new behavior and asserts it happened. Claim tracing and the mutation checks stay as `build/test.md`
  says.
- **The smoke spec** is one call, `defineRealtimeSmokeTest({ game: realtimeGame, controls })`
  from `boardsmith/testing/browser`. A chunk that adds or changes a control adds each way to press
  it to `controls`: its key, its Action Panel button (`{ touch: '[data-bs-control="<name>"]' }`)
  and any touch control, in an order where each press changes the state. `npx boardsmith smoke`
  serves the game, opens seat 1 on a phone-sized touch screen and a second page on a desktop
  inside a host's frame, as a platform frames it, presses each control on seat 1's page, and fails unless the page sent an input, both pages played it, both hold the
  state the steps give headless, and that state differs from the one the same steps give without
  the press. It runs on request, as the table smoke test does.
- **The accessibility floor**: every control is in the Action Panel and has a key, and the smoke
  spec presses it both ways; a component test of the touch controls, if the game has any, shows each
  one holds through `hold` and draws `held`; text the player needs (the score, anything the board
  shows) is in the board as text, and `RealtimeShell` already says the seat, the connection and why
  the game stopped; text that names a player (a result, the board's description, an announcement)
  takes the name from the view's `names`, never `Seat N`; colour never carries information alone; motion respects
  `prefers-reduced-motion`. The touch D-pad and action button are left out of the accessibility
  tree on purpose: the panel's buttons and the keys reach the same controls.
- **Hidden information** is tested as `## Visibility` below says.

## Game End

`realtimeGame.outcome(state)` is how the game ends: null while the match plays, `{ winners }`
once the rules end it (several seats for a tie, none when nobody wins), or `{ draw: true }` for an end
the rules call a draw. The chunk that builds the
game's end and scoring replaces the scaffold's paint-board end with the rulebook's, and its rules
tests call `outcome` on the states that end the match, a tie and any draw included, and on one just before.
`RealtimeShell` says who won, and a host that frames the page hears it to offer another match. A
game whose rules never end it returns null.

## Visibility

Every page holds the whole state, so there is no per-seat view, and `diffPlayerViews`,
`assertNoHiddenInfoLeak` and the seat-renderer helpers do not apply. What can leak is **when**
information becomes knowable. Anything the rules keep secret until a moment (the next piece, a
drawn card, where a bonus appears) must be drawn from `revealRandom` on the step that reveals it.
`publicRandom` and `setup` draw from the shared seed every browser holds, so anything drawn from
them is knowable from the first step. A secret that must stay hidden from some players while
others see it (a hand of cards) cannot live in a real-time state at all: raise it to the designer
as an open question.

The visibility lens asks, for each secret this chunk adds: is it drawn from `revealRandom` on
the step that reveals it, and does a test show it? The test plays the log up to the step before
the reveal and asserts the secret is not in that state yet, then plays the revealing step twice
with a different `reveal` and asserts the revealed value differs.

## Undo

Real-time play has no undo: the published capabilities declare `undo: false`. The undo lens
returns no findings for a real-time game and says so.

## Bot

A real-time game has no bot-opponent chunk: `/bs-build-bot` builds table bots only, and
`boardsmith validate` asks no bot of it, so never insert one. Its bot, if it has one, is the
optional `botInput` on `realtimeGame` (`node_modules/boardsmith/docs/realtime-games.md`), which
`boardsmith dev --bot <seat>` plays; `dev` refuses `--bot` for a game without it.

## Running the Game: Playtest, Design Review, Final Acceptance

Real-time `boardsmith dev` refuses `--bot-level`, `--seed`, `--preset`, `--game-option`,
`--tutorial`, `--debug`, `--reset` and `--lock-teaching`, and `--bot` unless the game defines
`botInput` ("Bot"). It seats `seats.min` unless `--players <count>` names a
count in the game's range. There is no seat selector, Follow-active-seat, UI switcher or Debug
panel: each browser page that opens the address takes the lowest free seat, and a page past the
last seat watches. The bar above the game offers New game, from Normal start or one of the
game's `scenarios`: to playtest one rule, declare a scenario that opens on it and pick it there.

- **Playtest.** Tell the designer to open the address once per seat (a window each, or a phone
  on the same network with `--lan`), then script the moments per window: "In the first window
  (seat 1), hold the right arrow until your pawn reaches the edge." No step plays a seat for them;
  a seat nobody holds sends no input. The second-seat leak check becomes the `## Visibility` check
  above.
- **Design review and final acceptance** open the page itself, one page per seat, with no iframe:
  light and dark come from the browser's colour scheme (Playwright `colorScheme`, or the theme on
  the page's own `document.documentElement`), and phone layout comes from the viewport size
  (390 wide with touch on), never from shrinking an iframe. Check the widths those steps name and
  a phone viewport, in both themes, that the Action Panel lists every control at both, that the
  touch controls show on the phone, that a held control shows held on the panel and the board
  alike, and that both pages show the same moment of play. The real-time shell shows no Turn 1
  tip, so a real-time game authors no `firstTurnTip` and every step skips its checks of one.
