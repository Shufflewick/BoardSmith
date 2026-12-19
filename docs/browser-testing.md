# Browser Testing (Agent-Driven, No Vision)

`boardsmith dev` exposes a small dev-only bridge that lets an agent (or a
script) drive a running game **by stable element id** and **confirm outcomes
from an observable signal** — no coordinate-clicking, no screenshots, no
polling. This doc is the practical guide to that bridge.

It has three pieces:

1. **Stable selectors** — `data-bs-el-id` (and its FLIP alias
   `data-element-id`) on every selectable element, in both custom UIs and
   AutoUI, plus `data-bs-candidate` on the ones the open selection will accept.
2. **`window.__BOARDSMITH_DEVTOOLS`** — a synchronous, read-only snapshot of
   game state, available actions, and the current valid selection, exposed on
   the **outer dev-host page**.
3. **`boardsmith:action-resolved`** — a `CustomEvent` dispatched on the
   **game iframe's window** every time an action resolves, so you can confirm
   success/failure without polling.

All three are dev-only, gated by `import.meta.env.DEV`. They are
dead-code-eliminated from production builds — `window.__BOARDSMITH_DEVTOOLS`
is simply `undefined` in a shipped game, and the `action-resolved` event never
dispatches.

## Background: the dev host layout

`npx boardsmith dev` serves an outer "Dev" chrome page
(`src/cli/dev-host/DevHost.vue`) with a seat selector, UI switcher, and
debug tools. Each connected seat renders inside a `GameShell` **iframe** — the exact code that runs in production. This matters for
the bridge:

- `window.__BOARDSMITH_DEVTOOLS` lives on the **outer page's `window`**, not
  inside the iframe. Each read calls a reader the game's `GameShell` puts on the
  iframe's window (the iframe is served from the same origin), so it returns the
  game's current state, synchronously, with no `await`. Nothing is built or
  posted when the game updates and nobody reads (#960).
- `boardsmith:action-resolved` is dispatched inside `useActionController`,
  which runs **inside the game iframe** — so you listen for it on
  `iframe.contentWindow`, not on the outer `window`.

The first page to connect to a new `boardsmith dev` run is seated in seat 1.
A tab left open from an earlier run does not count (#416). Vite reloads it
when the server comes back, but the tab remembers the run it joined, and the
new run answers it with "The dev server restarted. Reload to join the new
game." and gives it no seat. So a scripted check that opens a
fresh page after starting the server gets seat 1 even with an old tab still
open. Reloading the old tab joins the new run like any fresh page. Within one
run, a reload keeps its seat for a 10 s reconnect grace (#412).

## 1. Stable selectors: `data-bs-el-id`

Every selectable board element carries `data-bs-el-id="<elementId>"`, emitted
by the single-source `anchorAttrs()` helper
(`src/ui/composables/useBoardInteraction.ts`). This attribute is identical in
custom UIs (via `useSelectable`/`useSelectableGrid`) and in **all eight** AutoUI
renderers — so the same selector works regardless of which UI is currently
rendering the game.

`anchorAttrs()` emits `data-element-id` from the same id — the older attribute
consumed by FLIP animation (`useFLIP`'s default selector is
`[data-element-id]`). Treat `data-bs-el-id` as canonical for selection;
`data-element-id` is its animation alias, not a replacement. Both come from the
one helper, so an element never has one without the other.

```js
// Find element 42 inside the active game iframe, regardless of UI mode:
const el = iframe.contentDocument.querySelector('[data-bs-el-id="42"]');
```

Never select by CSS position, class name churn, or pixel coordinates — those
are cosmetic and change with theme/layout. `data-bs-el-id` is the only
selector contract.

### `data-bs-candidate`: naming a candidate by what a player reads

An element pick belongs to the board, not the panel: when a step is fully
board-anchored the panel is absent from the DOM (#172), and since #185 the panel
hands element candidates to the board and keeps showing the action list. So the
board is the ONLY surface the candidate appears on, and the board writes the
element's internal name (`holding-1`) where the panel would have written its
display text (`Holding 1`).

While a pick is open, every element the pick will accept carries
`data-bs-candidate="<the text the panel would have shown>"` — from
`candidateAttrs()`, alongside the anchor attributes, in all eight AutoUI
renderers and in any custom board using `useSelectable`/`useSelectableGrid`.
The attribute is present only while that element is a live candidate and
disappears with the pick, so `[data-bs-candidate]` is also the answer to "what
can I press right now".

```js
// Answer an open element pick by the wording a player would read:
const doc = iframe.contentDocument;
doc.querySelector('[data-bs-candidate="Holding 1"]').click();

// Or enumerate what the open pick will accept:
[...doc.querySelectorAll('[data-bs-candidate]')].map(el => el.dataset.bsCandidate);
```

A candidate the action refuses is still a candidate: it carries the hook and
`aria-disabled="true"`, matching `data-bs-disabled-reason` on the panel's own
refusals. When a pick supplies no wording, the label falls back to the element
id, so a candidate is never unmarked.

## 2. `window.__BOARDSMITH_DEVTOOLS`

Exposed on the **outer dev-host page** window (not the iframe) when
`import.meta.env.DEV` is true:

```ts
interface BoardsmithDevtools {
  /** Perspective-aware game state for the given seat (current seat if omitted). */
  getState(seat?: number): unknown | null;
  /** Available action names for the given seat. */
  getAvailableActions(seat?: number): string[];
  /** Action metadata (labels, help text, selection config) for the given seat. */
  getActionMetadata(seat?: number): Record<string, unknown> | undefined;
  /** Active action, current selection step, and the currently valid element ids. */
  getBoardInteractionState(): {
    activeAction: string | null;
    currentSelectionStep: number;
    validElements: number[];
  } | null;
}
```

Every method returns a copy of the game iframe's current state, built
when you call it, so changing it changes nothing in the game. There is no round
trip to the server. If
`window.__BOARDSMITH_DEVTOOLS` is `undefined`, you're in a production build or
the dev host page hasn't mounted yet. If the methods return `null` or `[]`, the
game iframe hasn't mounted `GameShell` yet, or has no state yet.

## 3. `boardsmith:action-resolved`

Dispatched on the **game iframe's `window`** at every terminal
action-resolution point inside `useActionController`
(`src/ui/composables/useActionController.ts`) — including each link of a
chained follow-up action, so you get exactly one event per resolved action:

```ts
interface BoardsmithActionResolvedDetail {
  action: string;
  success: boolean;
  seat: number;
  error?: string; // present only when success is false
}
```

```js
iframe.contentWindow.addEventListener('boardsmith:action-resolved', (e) => {
  console.log(e.detail.success ? 'OK' : 'FAIL', e.detail.action, e.detail.error ?? '');
});
```

Attach the listener **before** driving the action — there's no buffering or
polling, so a listener added after the event fires misses it.

### Important: what `success: false` does and does not cover

`success: false` fires **only when a server round-trip rejects an
in-progress action** — i.e., `sendAction()` resolved with `{ success: false }`
or threw, after the action was already dispatched to the server.

Every **client-side guard** — "Not your turn", "Action is not available",
"Invalid selection", "Missing required selection" — is an **early return that
dispatches nothing at all**. No event fires for those cases; the action never
reached the server.

This matters in practice: a pit-of-success game (e.g. go-fish) validates
input client-side before it can ever reach the server — an `ask` action's
`target`/`rank` choices *are* the valid set, so any bad value is rejected
client-side and never dispatched, while any valid value is accepted
(`success: true`). **You should not expect to see `success: false` in the
browser from normal UI-driven input on a well-designed game** — that's the
system working as intended, not a gap in the bridge.

To actually observe `success: false` in the browser, you need a rule the
client genuinely can't pre-check (a server-only invariant), or a
stale/out-of-turn submission that manages to bypass the client's
`isMyTurn` guard. The failure path itself is covered at the unit level by
`src/ui/composables/useActionController.devtools.test.ts`, which mocks
`sendAction` to return `{ success: false, error }` and asserts the event
fires with that shape at the same dispatch site.

## The agent loop: DISCOVER → SELECT → DRIVE → CONFIRM

1. **DISCOVER** — read `getActionMetadata()` and
   `getBoardInteractionState().validElements` on the outer page to learn
   which actions are available for the active seat and which element ids are
   currently selectable.
2. **SELECT** — `iframe.contentDocument.querySelector('[data-bs-el-id="<id>"]')`
   to find the live DOM node for a valid id (same attribute in custom UI and
   AutoUI).
3. **DRIVE** — dispatch a bubbling `click`; GameShell's normal interaction
   pipeline (`useBoardInteraction`) handles it exactly as it would a real
   pointer event.
4. **CONFIRM** — listen for `boardsmith:action-resolved` on
   `iframe.contentWindow`, attached *before* the click. `success: true` means
   committed; `success: false` + `error` means server-rejected. No polling,
   no fixed waits.

### Console harness (paste into the outer dev-host page console)

```js
const iframe = document.querySelector('iframe'); // the active seat's GameShell iframe
const dt = window.__BOARDSMITH_DEVTOOLS;

// 1) DISCOVER
console.log('actions', dt.getAvailableActions());
console.log('valid element ids', dt.getBoardInteractionState()?.validElements);
console.log('metadata', dt.getActionMetadata());

// 4) CONFIRM — attach before driving
iframe.contentWindow.addEventListener('boardsmith:action-resolved', (e) => {
  console.log('[resolved]', e.detail.success ? 'OK' : 'FAIL', e.detail.action, e.detail.error ?? '');
});

// 2) SELECT + 3) DRIVE
const id = dt.getBoardInteractionState().validElements[0];
const el = iframe.contentDocument.querySelector(`[data-bs-el-id="${id}"]`);
el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
// → expect boardsmith:action-resolved with success:true for a legal move
```

### Repro — custom UI (go-fish)

1. `cd ~/BoardSmithGames/go-fish && npx boardsmith dev` (serves on
   `http://localhost:5173/`).
2. Open the page in Chrome; wait to be seated.
3. Open DevTools on the **outer page** (not inside the iframe) and run the
   harness above.
4. Confirm `getAvailableActions()` is non-empty and
   `getBoardInteractionState().validElements` lists ids while it's your turn.
5. `querySelector('[data-bs-el-id="<id>"]')` resolves the element, the click
   drives the action, and you see `success: true`.
6. Kill the dev server (`Ctrl+C`) when done.

### Repro — AutoUI

1. Same setup; after seating, switch the dev-chrome UI dropdown to
   **"Auto UI"**.
2. Confirm `[data-bs-el-id]` still resolves elements rendered by AutoUI —
   the selector contract is identical across both UI modes.
3. Repeat DISCOVER/SELECT/DRIVE/CONFIRM.
4. Kill the dev server (`Ctrl+C`) when done.

## Headless alternatives (no browser needed)

Most of what this bridge is for — asserting hidden-info stays hidden,
proving an animation fired, or driving a game to completion — can be done
without a browser at all. See
[boardsmith/testing](./api/testing.md#asserting-hidden-information-vis) for:

- **VIS** — `isElementVisible`/`assertHidden`/`assertVisible`/`diffPlayerViews`,
  and the DOM-leak-proving `assertNoHiddenInfoLeak` (which mounts the real UI
  in `jsdom`, no browser).
- **ANIM** — `enableAnimationTestMode`/`getAnimationTrace` for headless
  animation assertions (`{kind,element,from,to}` traces).
- **SIM** — `createHeadlessSession` / `boardsmith simulate` for seeded batch
  playthroughs.
- **FLOW** — `testGame.game.getFlowDebugInfo()`/`describeFlowPosition()` for structured
  flow-position introspection instead of manually reading `FlowState`.

Reach for the browser bridge on this page specifically when you need to prove
something about the **real rendered UI/interaction pipeline** (a click
actually resolves through `useBoardInteraction`, an element is genuinely
clickable in both custom UI and AutoUI) — the headless utilities above don't
mount a live page or dispatch DOM events.

If you're driving the dev host itself (not just a single game instance) —
scripting `getState`/`getLobby`/`debugToggle`/`uiSwitch` or the `debug:logs`
ring buffer over WebSocket, including from Node with no browser at all — see
[Agent Control: Scriptable Dev Host (WS)](./agent-control.md#scriptable-dev-host-ws).
The dev-only `debug:flow-state` WS op (alongside `debug:logs`) surfaces the
same `FlowDebugInfo` shape described above, over the wire, for a connected
dev-host client.

## The checked-in browser regressions: `scripts/*-browser.mjs`

Each one is a standing regression that drives a real Chromium through the
**world** dev host, and they all share `scripts/browser-harness.mjs`: it writes a
disposable world project to a temp directory, installs this checkout into it the
way a real game does, starts the real `boardsmith dev` world server on a free
port, stops that host before removing the project, and only then lets the process
exit (#231). A script's own file is therefore nothing but its fixture world and
its checks. They run from any checkout, a worktree included: the fixture links
its packages from wherever Node resolves this checkout's install (#358).

The fixture world's lifetime (write, serve, stop, remove) is
`withFixtureWorld` in `src/cli/commands/fixture-world.test-helper.ts`, not in
the harness. It is TypeScript so `boardsmith typecheck` compiles its call to the
world dev host, and `src/cli/commands/fixture-world.test.ts` starts and stops one
in the ordinary suite with no browser. Before #357 nothing ran the scripts
themselves, so a change to that call broke all of them and nobody noticed. `scripts/*-browser.mjs` is the set, with no list here, because a count in
a doc goes stale the next time one is added.

Two of them read as the worked examples:

- **`world-pick-bridge-browser.mjs`** walks a dependent selection — a crew whose
  size is the chosen ship's cargo hold — from the action panel and from a custom
  UI that prefills the earlier selection. It exists because issue #227 was a
  fully-built, fully-green feature that was dead in the field:
  `WorldDevHost.vue` relayed neither `world_pick` nor `world_pick_result`, so the
  native host's tests, the shell's tests and the controller's tests were all
  green while the browser showed `Selected: 0` where five was the answer. Nothing
  on either side of that bar can see it, so the regression has to cross it —
  including asserting the frames on the WebSocket itself, which is how the defect
  was found.
- **`ordered-list-browser.mjs`** builds an ordered, repeatable list (#249, #252):
  the same building twice, an entry removed from the middle by index, then
  submitted — and the sequence is asserted on the wire AND in what the resolver
  stored, which is the only place a handler's own argument can be observed. It
  drives both surfaces, the panel's Add buttons and a board click through
  `useBoardInteraction`, because they are two views of one draft; and it checks
  the Add and remove controls are tabbable, named, and do not strand the keyboard
  when an entry unmounts.

```sh
boardsmith test --browser                # every one, as a merge runs them
node scripts/ordered-list-browser.mjs    # one, with its checks printed as it goes
```

`boardsmith test --browser` (`vitest.browser.config.ts`, #533) runs one case per
`scripts/*-browser.mjs`, found by name, that runs the script and expects it to
exit 0. A merge runs it as its `browser` step when the merge changes
`src/ui/`, `src/cli/dev-host/`, `src/world/` or a file the browser suite
runs: a browser script, `scripts/browser-harness.mjs`,
`scripts/browser-regressions.browser-test.mjs`, `vitest.browser.config.ts` and
the setup files it loads, and the CLI code and test helpers they load (the
step's `whenChanged` in `.agent-policy.json`, #1409). That list is checked, not
trusted: `scripts/browser-harness.test.mjs` walks the imports of those files and
of the commands the suite runs, stopping at the rest of the library, and fails
naming each file `whenChanged` leaves out (#1425). `agent-policy verify` does not
run it, so run it by hand while working on those areas. A change to browser
scripts alone runs only `scripts/browser-harness.test.mjs` in verify, which
checks the scripts without running them (#1425), so the merge's `browser` step
is the first thing to run them. They are **not** part of a plain `boardsmith test`, so the default
suite needs no Chromium, and
`--browser` skips the type check a plain run does first, since the merge's
`typecheck` check has done it on the same commit. They use
BoardSmith's own Playwright and the Chromium `boardsmith install-browser` puts on
the machine, found the same way as the smoke check below. They never skip: with
that Chromium missing one says to run `boardsmith install-browser` and exits
non-zero, because a browser regression that silently passes when it did not run
is the failure it exists to replace. Each starts and stops its own dev server,
on its own port, inside the one process.

### Phones: WebKit, touch, pointer drag and a slow CPU (#1604)

A script runs in Chromium unless its `runBrowserRegression` call names its
browsers: `engines: ['chromium', 'webkit']` runs the whole script once in each,
each run with a fixture of its own, and the summary names the browser. WebKit
is where iOS Safari's behaviour shows. Every script that lays a page out at a
phone size (a width from 300 to 439, a side of 844, or `hasTouch`) must name them, and
`scripts/browser-harness.test.mjs` fails one that does not; a script that WebKit
cannot run names `['chromium']` with a comment saying why (classic scrollbars,
the DevTools protocol, or an open WebKit defect's issue). The body is handed
`engine`, the browser's name. WebKit is installed with
`npx playwright install webkit` in this checkout; with it missing a script that
names it says so and exits non-zero.

- **`touch-phone-browser.mjs`** plays the auto-UI by touch (`hasTouch`,
  `isMobile`) at 390x844 and 844x390, in both browsers: the shell, action bar,
  hand and square-grid board show without sideways scrolling, and a tap on a
  pawn then a square moves it, and so does dragging it there by touch, which
  marks the drop targets and the square under the finger (#1605); at 1440x900
  the same drag by mouse does too. A tapped card shows no hover style, the
  squares show their coordinates, and a first tap on a pawn's action-bar
  button highlights the pawn while a second chooses it (#1606). No touch or wheel
  listener on the window, document or body can block scrolling, a long press on a card cancels
  its context menu and is not selectable, and in Chromium a long press on one
  zooms it (#1607). Chromium's touch drag is
  real touch, sent through the DevTools protocol; WebKit has no way to move a
  touch, so its drag is `PointerEvent`s dispatched in the page.
- **`safe-area-browser.mjs`** gives the dev host's page an iPhone's insets and
  turns the phone to 390x844 and to 844x390, by touch, in both browsers: the dev
  host sends the frame the part of each that reaches over it, the shell takes
  them, the action bar's measured height includes the bottom one, no control can be
  tapped inside one with the action bar up or put down, the controls menu open,
  a pick made in an open action or the phone strip expanded, and every shell
  control takes a 44px tap (#1611), the actions' help "?" and a made pick's
  clear button among them (#1636).
- **`cpu-throttle-browser.mjs`** renders the table sample at 390x844 with the CPU
  slowed fourfold (`Emulation.setCPUThrottlingRate`, Chromium only), then plays
  a card, and holds the layouts, style recalculations and game-frame elements
  each step does to the figures recorded in the script. It counts work and never
  measures time, so a slow machine cannot fail it.

`knownFailure(name, { issue, because }, body)`, from the harness, is a check that
passes only while `body` fails with `because` in its message. It fails once the
issue's fix makes `body` pass, saying to make it a plain `check`, and fails
when `body` fails for any other reason, so a broken fixture cannot pass as the
known defect.

What emulation cannot prove, so each stays a manual check on a real iPhone and
a real Android phone:

- **Safe areas.** No emulated viewport has a notch or a home indicator, so
  `env(safe-area-inset-*)` is always 0. `safe-area-browser.mjs` pads the probe
  the dev host reads them from instead, which proves what the shell does with
  the insets it is sent, not that a real phone reports them.
- **iOS long-press.** The callout, text selection and the magnifier are the
  real Safari's, not WebKit's.
- **Real sticky hover.** Emulated touch shows when `:hover` sticks after a
  tap, but how long it stays, and what clears it, is the device's own.
- **Real touch drag in WebKit.** Its drag is dispatched events with no live
  pointer behind them: `setPointerCapture` on one throws nothing and captures
  nothing (`hasPointerCapture` stays false).
- **Real phone speed.** A throttled desktop CPU is not a phone's CPU, GPU or
  memory, which is why the CPU run counts work instead of timing it.

## The smoke test every game has: `tests/browser/smoke.spec.ts`

`boardsmith init` writes it, and `boardsmith smoke` runs it on request (#453).
A real-time game's spec is a different call, `defineRealtimeSmokeTest`, which
[realtime-games.md](./realtime-games.md#the-smoke-test) describes; the rest of
this section is about table games and worlds.
It plays seeded games for many steps, a sim rather than a fast check, so
`boardsmith verify` and publish do not run it (#1790). The spec is one call:

```ts
// defineSmokeTest comes from 'boardsmith/testing/browser'

defineSmokeTest({ actions: ['draw', 'play'] });
```

The walk (`src/testing/browser-smoke.ts`) drives the dev host with the same
markers this page documents, so it keeps up with any game without knowing it:

- It opens `/`, takes a seat (a table seats the first browser, a world attaches
  it; a table showing its lobby is asked for the first open seat), and waits for
  the game frame's `[data-testid="bs-actionbar"]`.
- At a table it then turns on the dev host's "Follow active seat"
  (`[data-testid="seat-switcher"]`, then `[data-testid="follow-active-seat"]`),
  so it acts for whichever seat is due and the bots stand down. That is how it
  reaches an action one seat has only after another acts, such as accepting a
  draw the other seat offered (#458). A world's dev host has no seats to follow:
  in a world the walk plays the seats the spec's `seats` names, each in a browser
  of its own, a step each in turn (#471); see
  [Several seats in a world](#several-seats-in-a-world-seats).
- At a table it then deals a game from a seed (#460): it opens Table setup
  (`[data-testid="table-setup-toggle"]`), types the seed into
  `[data-testid="deal-seed"]` and the deal's player count into
  `[data-testid="deal-players"]` (#1602), presses `[data-testid="deal"]`, and waits until
  `[data-testid="game-seed"]` shows that seed, which the dev host shows only once
  the dealt game's state has reached the game frame. Follow-mode carries over a
  new game, so no bot moves in it, and the same seed walked the same way is the
  same game. See [Choosing the deal](#choosing-the-deal-seed).
- Each step first waits for the panel to send the action in flight, if any
  (the panel root carries `data-bs-submitting` while an action or a pick step
  is out to the server, #1595), and for its offers to arrive (`[data-testid="bs-actions-pending"]`), so a
  world, whose offers come after its state in a frame of their own, is never
  read as offering nothing in between, and no step is spent waiting for them
  (#474). It then waits for the board's animations to play (the shell root
  carries `data-bs-animating` while the animation queue plays, and the panel
  offers nothing until it ends), so the walk reads offers and lays the game
  out on a phone only on a board at rest, as a player sees it. A panel found unsettled again by the time it is read (in a world,
  another seat's command pushes every page a new state at any moment) is
  settled and read again. A collapsed action bar holds the panel's buttons out
  of the page, so once no game-over card or modal dialog is up, the walk opens
  it with its toggle (`[data-testid="bs-actionbar-toggle"]`) before it reads
  the panel (#1482).
- A game whose action bar starts closed (`actionBarStartsCollapsed`, #1826)
  promises its board offers every action, phones included, and the walk checks
  that as well as it can (#1827). It learns the bar started closed from the
  shell's `action-bar-minimized` class, read the first time it looks at each
  game page, before it opens the bar. Before it takes again from the panel an
  action it has taken but no board press has started, it closes the bar and
  presses the board controls it has not pressed, until one starts an action,
  then opens the bar again; the action stops getting those presses once none is
  left. An action not taken yet still comes from the panel first, since it may
  be offered only for a moment. A board control pressed with nothing open is
  credited with the action that resolves first after it, else the one open once
  the page settles. The walk plays a step on a phone held upright (390x844,
  touch on) when the panel offers an action it has started at its own size but
  not yet on a phone, never two steps running, so each action is started on
  both. A passing walk then names each action it
  started from the panel without seeing a board start for it (`Smoke used the
  panel to start "play" and saw no board start for it.`, or `On a phone, ...`).
  That is a warning, not a failure: crediting a start to a press is a guess.
- Each step it answers or takes an action it has not taken yet, presses a board
  control it has not pressed, answers the open action (the panel marks it
  `data-bs-open-action="<name>"`), or takes the next `[data-bs-action]` button,
  preferring one whose `inputs` read a value off the page now (#471), then one
  not taken yet, and opening `[data-bs-action-group]` menus to reach the actions
  inside them. An action not taken yet comes first because the game may offer it
  only for a moment, as a vote while a battle plays back is, and a board that
  keeps putting up new controls would otherwise spend that moment (#1659). A
  board control comes before an open action taken already because a player can
  press the board while a pick is open, and because a game that opens each
  turn's action by itself never has a moment with nothing open once the walk
  acts for every seat.
- An open action is answered one choice at a time: a price's confirm button, the
  board's own `[data-bs-candidate]` (so the board is pressed, not only the
  panel), then the panel's choice, add, done and skip buttons. A follow-up
  that re-opens the action the walk just answered, before the walk takes
  another from the panel's buttons, is answered with its skip button when its
  pick has one, so one that re-opens after every choice, as a stash that swaps
  gear back in never empties, does not take the rest of the deal's steps
  (#1596).
- A candidate is clicked the way a player clicks it: the walk moves the mouse
  onto it (checking that it, not something on top, is under the pointer), and
  clicks where it then stands for a choice the game accepts (#468). It does not
  wait for a candidate to stand still, so a board that animates or pans under
  the pointer is pressed all the same; a candidate that moves under the pointer
  is pointed at again where it went.
  One candidate per choice accepts the click at its centre. A placement surface
  whose `data-bs-candidate` names whatever lies under the pointer may be
  refused (`aria-disabled`) at its centre, so the walk aims at other points on
  it until one is accepted: a 5 x 5 grid first, then the points a 9 x 9 and a
  17 x 17 grid add (#1476), 289 points in all, and it reports the surface as
  refused only when every one of them that is not covered is, and no toast
  covers any (one that does is waited out, and the walk aims again, #1478). A refused
  candidate that names two different choices among the 5 x 5 grid's points it
  can be pointed at (a point its board clips says nothing, #1521) is such a
  surface, and is aimed at the same way. Nothing in
  the game needs to change for this: the hook already says which choice the
  surface stands for, and `aria-disabled` already says it is refused. An empty text
  or number field (the panel names its pick in `data-bs-pick`) is filled with the
  value the spec's `inputs` give that field, when they give one; see
  [Values the game checks](#values-the-game-checks-inputs) (#470). Otherwise an
  empty text field is filled with "smoke test" and an empty number field with a
  value its own `min`, `max` and `step` accept: its least value, else 1 (#465).
  A field that opens filled, as a number field with an `initial` does, keeps its
  value unless `inputs` give one, which the walk types over it (#1802).
  When the game refuses a number the walk chose with its own words (a
  `validate` message, or a refusal it throws for the player to read), the walk
  takes the action again with the next number up, three numbers in all, and
  neither the refusal nor the error toast that repeats it is a problem (#466). A
  number from `inputs` is never moved up: the game refusing it fails the walk,
  unless `inputs` gives a list, whose next value the walk then types (#1663).
  A failure the engine words as an error in the game's rules is a crash, and is
  reported at once. Each press is narrated (`smoke step 4: pressing "Done" for
  "kindle"`).
- A press a toast lies over reads the toast (an error toast is a problem like
  any other), waits for it to go, as a player would, then presses again. That
  holds for a toast in the page around the game too, such as the dev host's own
  "Game restarted" after a deal (#478). A
  control or panel button a redraw takes away for a moment is looked for again
  until it comes back; one still gone after 5 seconds is reported. A board
  control or panel action button the game took away by itself, as a real-time
  game's clock does, is not, even when it went just after the pointer reached
  it: the walk says so and presses it the next time it shows. One that goes away
  by itself each of 3 times the walk goes to press it is reported (#1475,
  #1483). A board control taken away by the pointer reaching it, by the game's
  own pointer handlers, is reported at once (#464), also when the handler puts
  the update off to a later task: a `setTimeout`, `requestAnimationFrame`,
  `MessageChannel` message, debounce, `transitionend` or `animationend`
  listener, or `<Transition>` leave started while the pointer's event is
  handled, or by work that started, while the walk is pressing that control
  (#1484). A clock started by an earlier press is the game's own. Not traced:
  work that waits on a Promise, `setInterval`, and a `message` listener added
  with `addEventListener`. A scheduler the pointer and the clock share (React,
  or a GSAP, anime or Pixi ticker) can make the walk blame the pointer for an
  update the clock made (#1489). A control the
  walk can only see by scrolling it out from under a bar fixed along the edge of
  the page (the action panel) is scrolled to the middle, the top or the bottom
  until it shows.
- The walk gives up on an open action, reports it, and presses its Cancel when
  the panel offers nothing to press, when three presses in a row change nothing,
  when a press brings the panel back to a state it showed before (the walk
  answers a state the same way each time, so that is a loop it would never leave),
  or after 50 presses (#463). The report names the step, the deal and the presses.
  An action given up on counts as failed: it is not taken again while the panel
  offers anything else (#467).
- A multi-select pick (#459) is answered one distinct choice at a time: an
  unticked box in the panel, or, when the panel hands the pick to the board, a
  `[data-bs-candidate]` this pick has not chosen. Once it has at least one
  choice and its Done button is ready, it presses Done. The pick's own min and
  max decide through the panel: Done is ready from `min` on, every box left is
  refused at `max`, and a pick whose `min` is its `max` has no Done and
  completes on its last choice, unless both are 0, when Done answers it empty.
- An ordered list (#1582) is answered the same way, with its Add buttons for
  the boxes: one entry at a time until the list has at least one (or `min`) and
  its Done is ready, then Done. Add stays pressable for repeats until `max`, so
  a walk that only added would never finish a long list.
- A board control is a `button` or `[role="button"]` inside
  `[data-testid="bs-board"]` that a keyboard can reach and that is not a pick's
  candidate, nor inside an `inert` subtree, nor inside the game-over card (whose
  Close would hide the end of the game from the walk, #462). It is known by its
  `data-bs-el-id` when it has one, else its label. The walk reads the board's
  controls in one look at the page, so none can go away between being found
  and being read (#464).
  A keyboard-only control, one that takes no pointer (`pointer-events: none`)
  AND cannot be seen (`opacity: 0`, `visibility: hidden` or not rendered, on it
  or an ancestor), such as an invisible keyboard board laid over a 3D canvas for
  keyboard and screen-reader players, is pressed the way its players press it:
  focused, then Enter (#457). Any other control is clicked, including a visible
  one that takes no pointer, so a control a sighted mouse player can see but not
  press fails the walk, as does one something covers, or one that goes away
  before the press lands. On the board the walk points the mouse itself (#468):
  it clicks the first point of the control where the control, not something on
  top of it, is under the pointer (so a card partly under a tray is clicked
  where it shows), follows a control that moves when pointed at until it
  settles, and clicks one that never stands still where it is. Just before a
  press the walk finds the control again by what it stands for and marks that
  element, so a redraw that moved another element into its place is not pressed
  by mistake, and a click that would land on anything else at that instant is
  stopped before the page sees it, as Playwright's own click does, and tried
  again. A click that reaches nothing in the game's frame lands in the page
  around the game, where the walk stops it too: on a toast there it waits the
  toast out, and on anything else there (the page around the game has something
  over the control) it fails the press rather than passing it.
- While a modal dialog is open (`[aria-modal="true"]`, or a `<dialog>` shown
  modally), it is all a player can reach, so it is all the walk presses (#461).
  It presses each control in the dialog once, whatever its place: when one
  closes the dialog with others still unpressed (a Close that comes first), the
  walk opens the dialog again with the board control that opened it, up to
  twice per control. Once every control has been pressed, it closes the dialog
  as a player would, with a control that closed a dialog before, else Escape. A
  dialog that control leaves open fails the walk (a player who presses it stays
  in the dialog), and the walk presses Escape instead; a dialog still open after
  Escape fails it too: a player in it has no way back to the game.
- No press or read of an element waits longer than 5 seconds of the page's
  time (below), and Playwright bounds any other wait for an element at 15
  seconds (#464). A script the walk runs in the page, a count of elements or a
  move of the mouse takes no time limit in Playwright, so the walk gives each the
  same 5 seconds of the page's time (#618). A step that cannot go on is reported with its number and its deal, and ends that
  deal's walk. The whole walk is bounded on the wall clock by a limit that grows
  with what the spec asks for (#1601): 600 seconds, plus, for each deal and each
  world seat, 90 seconds and 10 more for each of its `steps`. That ends a walk a
  machine stretches past it.
- Every wait in the walk (the 5 seconds a press gets, the 30 a deal or a turn
  gets, the 90 the game gets to load) counts only time in which the page and
  `boardsmith dev` were answering (#609). Every tenth of a second the walk asks
  each of the page's frames for nothing and the dev host for
  `/__boardsmith-alive`, and counts that tenth only once all have answered. A
  machine too loaded to run them, as one running several verifies at once is,
  stretches the walk rather than failing it, while a game or a control that is
  stuck on a page that answers fails when it always did, with the same message.
  A page load is waited for only until the dev host starts answering it (90
  seconds of the wall clock at most); the rest of the load is the game's 90
  seconds to show, on the page's time.
- A page or dev host that has not answered at all for 60 seconds has stopped.
  The walk notices that in whatever it is waiting on, a press, a read or a
  script it runs in the page (#618), and fails at that step saying so: look for
  something in the board or the rules that runs without end.
- The walk also opens the dev host's seat menu again when it closes before the
  walk's press lands in it, as it does when the game's frame takes focus late on
  a slow machine (#610). It never opens it again once the choice has taken
  effect, and closes it if it is open then: the walk's own presses stop the
  click outside that would otherwise close it.
- The walk knows a game has ended when GameShell marks itself
  `data-bs-game-over`, which it does once the ending is on screen, whether its
  game-over card draws it or the board does (`providesOwnGameOverUi`, #1463).
- When a game ends with listed actions still to take, it deals a new game from
  the next seed of the deal it is walking (`smoke/2`, `smoke/3`...), the same way,
  and goes on in it (#458, #460). An action whose taking has ended every game it
  was taken in, such as resigning, is taken again only when the panel offers
  nothing else, so it does not cut each game short. A world has no new game.
- It holds the board to the Action Panel's selection (#1642). After each press
  it compares what the board marks selected (`data-bs-selected`, from
  `selectedAttrs`) with the panel's shared selection (`data-bs-selection` on the panel root). It fails a board
  that marks another thing, or marks a thing while the panel has none, once for
  each time the two change. A board that marks nothing is not compared. It
  cannot catch a board that collects picks in state of its own and sends them
  in one call (a two-card plan, a dice draft), since the panel still offers
  that action, nor a board that keeps a selection of its own and never marks it.
- At the start of every step it lays the game out on a phone, held upright
  (390x844) and on its side (844x390), with touch on, so `(pointer: coarse)`
  and `(hover: none)` styles apply, then puts the desktop size back (#1797).
  It first moves the pointer off the game, so a board the resize moves under
  a resting pointer is not hovered by it. It waits for the transitions the resize sets off to end before it measures,
  and again before it goes on. It fails when the game's page scrolls sideways,
  or when any box in the game's frame whose `overflow-x` is `auto` or `scroll`
  holds content wider than itself, the shell's board region
  (`[data-testid="bs-board"]`) included, so a board wider than the phone fails.
  The report names the box (its test id, else its tag and classes after the
  nearest test id), its content and box widths, the phone, and the step it was
  first seen, once for each box and phone. A box clipped on purpose
  (`overflow-x: hidden` or `clip`) is not checked. Content meant to pan
  sideways, such as a large map, is marked `data-bs-scrolls="x"`: a marked box
  is not reported, nor is a box holding a marked element wider than itself,
  as the board region panning a marked map is. A board fits by sizing from the
  board region's width (`100cqw`), as the auto-UI's renderers do.
- Actions it took are read from `boardsmith:action-resolved`, which also reports
  one that failed. An action that failed is reported once and not tried again
  while anything else is offered, so the walk goes on to the rest of the game. It fails on `pageerror`, console errors, responses of 400 and
  up (or failed requests) from the dev host, error toasts, presses that never
  land, an open action that offers nothing or does not change, an offered action
  `actions` does not list, and a listed one it never takes.
- It stops walking a deal when its `steps` (default 60 for each deal, counted
  across that deal's games) run out, a game ends with every listed action
  taken, no seat is offered anything for 30 seconds, or every listed action
  and every offer has been taken and five more steps turned up nothing new. A
  listed action it never saw offered is reported with why the walk stopped: a
  deal that stopped because nothing was offered says so and where, since more
  `steps` would not help it.
- At a table, where the walk acts for every seat, no seat offered anything for
  30 seconds while the game is not over is a game that hangs, and fails the
  walk, naming the step and the deal, whether or not listed actions remain
  (#473): the players at that table could never finish it. A world may rightly
  offer nothing until its clock moves, so a quiet world only stops the walk.
- A listed action the panel only ever showed greyed out is reported as such,
  with the reason the panel gave for it (`data-bs-disabled-reason`), and what to
  do: more `steps`, a `seed` whose deal lets a player take it, a second seat in
  a world, or `unreachable` with the reason (#472). One it saw ready to take and
  never took is reported as offered and not taken.
- An action greyed by the step clock (`game.stepOpenFor(ms)` in `disabled`)
  opens on the host's clock, and the walk acts far quicker than a player waits.
  So when the panel greys an action the walk still has to take and the dev bar
  shows **Skip wait** (the host will offer the actions again before the step
  closes), the walk presses it once it has taken what the panel offers that it
  still has to take, since the skip may end that offer, and the host moves its
  time on to that instant (#1547, #1659). The host does not say which greyed
  action its clock holds, so the walk waits whatever greys the one it needs, as
  a player would; each skip moves to a later instant before the deadline. Whether
  the walk takes such an action does not depend on how fast the machine runs it.
- It prints each step as it goes (`smoke step 4: pressing "6S" for "play"`), so
  `boardsmith smoke` shows exactly what the walk did, and the same seeds print
  the same steps.

### Choosing the deal: `seed`

At a table, the walk deals every game from a seed: `"smoke"` unless the spec's
`seed` names another. The seed is printed in the check's summary, pass or fail,
so a failure is walked again exactly by running `boardsmith smoke` on the same
spec. `seed` takes one seed or a list,
each walked in turn, as its own deal with its own `steps`:

```ts
defineSmokeTest({
  actions: ['draw', 'discard', 'chooseScoring', 'declareScoring', 'ready'],
  seed: ['smoke', '17'],
});
```

The walk requires every listed action across all its deals together, so the
second seed above is there for the action the first deal does not offer. To
find one, deal seeds in `boardsmith dev`: Table setup shows the seed of the game
on screen and deals a new game from any seed typed there, at the player count
typed beside it. `boardsmith smoke
--seed 17` (or `--seed 17 23`) walks those deals instead of the spec's, without
editing it, and `--seed smoke/3` walks again the third game a failing run dealt.

Each deal sits the game's `minPlayers`, as `boardsmith dev` starts, unless it
names how many players sit at it. An action only a fuller table offers (one that
needs a second player on the same side, say) is reached by a deal at that count:

```ts
defineSmokeTest({
  actions: ['move', 'declareMultiPlayerAttack'],
  seed: ['smoke', { seed: 'Kim', players: 3 }],
});
```

The walk deals it from Table setup's Players field, acts for every seat of it,
and deals each new game of that deal (`Kim/2`, ...) at the same count. A count
the game does not seat fails the check, naming the counts it does. The summary
names the count of a deal that names one (`dealt from seed "Kim" at 3 players`).
`boardsmith smoke --seed Kim --players 3` walks that deal again; `--seed`
without `--players` deals at `minPlayers`.

A deal can also name the game options it is dealt with, by their ids in
`boardsmith.json`. An action offered only after a random draw (a tower that
arrives mid-game, say) is reached by a game option that fixes the draw, rather
than by a seed that happens to draw it:

```ts
defineSmokeTest({
  actions: ['buyBlueprint', 'aimTarSlick'],
  seed: ['smoke', { seed: 'tar-works', gameOptions: { firstTower: 'Tar Works' } }],
});
```

The walk sets each option in Table setup's deal form before it presses Deal,
and deals each new game of that deal with the same options. A deal that names
none, or leaves an option out, is dealt with the options `boardsmith dev`
starts with. An option the game does not declare, a value that is not one of a
choice option's choices, or one Table setup's field refuses (a number above its
`max`, say) fails the check, saying why. The summary names the options of a
deal that names them (`dealt from seed "tar-works" with game options
{"firstTower":"Tar Works"}`). `boardsmith smoke --seed tar-works --game-option
firstTower="Tar Works"` walks that deal again, with `--players` too if it names
a count.

The walk takes the spec's `steps` on every deal unless the deal names its own.
A deal added for one action that comes early in the game (the tower's action
above, a few steps in) needs far fewer steps than the main deal, so it names
them, and the walk of every deal does not take as long as the longest:

```ts
defineSmokeTest({
  actions: ['buyBlueprint', 'aimTarSlick'],
  steps: 900,
  seed: ['smoke', { seed: 'tar-works', gameOptions: { firstTower: 'Tar Works' }, steps: 60 }],
});
```

A count that is not a whole number from 1 fails the check. The same deal at two
step counts is the same deal listed twice, since the shorter walk is the start
of the longer. The summary names the steps of a deal that names them (`dealt
from seed "tar-works" with game options {"firstTower":"Tar Works"} for 60
steps`), and `--steps 60` with `--seed` walks a deal again at that count.

A world is dealt by `boardsmith dev` from the one seed it gives that world, so a
world's spec names no `seed`, and the check fails one that does.

### Several seats in a world: `seats`

In a world the walk plays one seat unless the spec says otherwise. An action
that needs another player there (one that names a survivor standing in the same
square, say) can never be taken by one seat alone: the panel greys it out, and
the walk reports the reason it gives. `seats` says how many seats the walk
plays, or which:

```ts
// defineSmokeTest and the SmokeInputView type come from 'boardsmith/testing/browser'

// Another seat the walk plays, as the board's "Who else is here" list shows it.
const anotherSeatHere = async ({ texts, otherSeats }: SmokeInputView) =>
  (await texts('.nearby li')).find((name) => otherSeats.some((seat) => name === `p${seat}`));

defineSmokeTest({
  actions: ['enterWorld', 'look', 'move', 'shoutAtPlayer', 'healPlayer'],
  seats: [12, 138],
  inputs: {
    shoutAtPlayer: { target: anotherSeatHere },
    healPlayer: { target: anotherSeatHere },
  },
});
```

`seats: 2` plays the first two seats the world gives (1 and 2); a list names
them. Each seat plays in a browser of its own, as two players in different
places do: the first page takes the first seat, and each other seat opens a
browser, is attached by the world, and takes its seat with the world dev host's
seat switcher (`[data-testid="world-seat-switcher"]`, then
`[data-testid="world-take-seat"][data-seat="<n>"]`). The seats take a step each
in turn; one with nothing to do passes its step to the next, and the walk waits
for a turn only when none has anything. When it moves to another seat it says
so (`smoke step 5: acting as seat 138`). Every problem found in a seat's
browser, the first seat's included (a page error, a console error, a failed
request, an error toast, an action that failed, a press that did not land), is
reported with the seat it happened in: `In seat 4's browser: ...`.

The first seat walks the world as a walk of one seat does. Each other seat
travels with it: it takes what only it is offered first (arriving, reading mail
the first seat sent it, accepting what the first seat offered it), opening the
panel's action groups it has not opened to find it, and otherwise follows, taking the action the first seat took last whenever its own
panel offers it (`smoke step 8: taking "look", as seat 12 did`). So the seats go
where the other goes and each sees what the other sees, the way players
travelling together do, and an action that needs the other there has them
there. A board control on the first seat's board is left to the first seat.

The world decides where a seat arrives, so choose seats the world brings
together, the way a seed is chosen at a table: seats that arrive in the same
place. A world where everybody arrives in one place needs only `seats: 2`. In
one where each seat arrives somewhere of its own (a spawn drawn from the seat
number), find two seats that arrive together and list them. A seat the world
does not have fails the walk, naming the seats it has.

What the seats do together is found from the page, as a player finds it:
`otherSeats` in what an input reads lists the other seats the walk plays, so an
input can name a player standing with this one, and gives nothing while nobody
is (the action is put off). An action whose input reads a value off the page
now is taken before anything else, while what it reads is there: two seats
that arrive together act on each other as soon as either sees the other. A value
for a field the walk has met as a number field must be a number to count. Once
an action has been taken it is not hurried again.

A table takes no `seats`: the walk already acts for every seat there, and the
check fails a table spec that names them.

### Actions no walk from a fresh game can reach: `unreachable`

`actions` lists every action the game has. A few cannot be reached by any walk
from a fresh game, whatever its `steps` and whatever the deal: a claim offered
only on threefold repetition or after fifty quiet moves, say. Such an action
stays in `actions` and is also named in `unreachable`, with a sentence saying
why:

```ts
defineSmokeTest({
  actions: ['movePiece', 'resign', 'offerDraw', 'acceptDraw', 'claimDraw'],
  unreachable: {
    claimDraw:
      'Offered only when the same position has occurred three times or fifty moves have passed without a capture ' +
      'or pawn move, and a walk from a fresh game plays neither.',
  },
});
```

The walk does not require a declared action it never sees enabled, and its
passing summary quotes each such action's reason. Once it sees a declared action
enabled (offered, not greyed out), the declaration no longer excuses it: the
walk must take it like any other, so a declaration cannot hide an action that is
offered and does nothing when pressed. It fails if taking one fails. When it
takes a declared action, its passing summary names it and says to remove the
declaration, so a declaration that is no longer true does not stay. A
declaration never changes the walk: it goes after a declared action as after
any other, dealing new games and skipping the step clock's wait for it, so an
action it takes with the declaration in place it also takes once the
declaration is removed (#1593). A walk with a declared action it never reaches
therefore walks all its `steps`. The check
fails a declaration whose reason is not a sentence (fewer than four words), one
that names an action `actions` does not list, and a spec that declares every
listed action.

An action that ends the game (resign) or that needs another seat to act first
(accept a draw) does not belong in `unreachable`: the walk starts a new game
when one ends, and acts for every seat at a table. Taking such an action is
reported as taking it, not excused.

Nor does an action that only some deals offer, such as a scoring claim offered
only when a player is dealt cards that score. A fresh game can reach it: choose
a seed whose deal offers it, with `seed`. Declare an action `unreachable` only
when no deal from a fresh game offers it within the walk.

### Values the game checks: `inputs`

The walk types "smoke test" in a text field, which is right for free text (a
note, a message). Some fields take a value the game checks, and refuses
anything else: the name of a survivor standing in the same square, a bid only
the rules accept. A player types that value from what the board shows, and the
spec tells the walk how, in `inputs`, by action and then by the field's pick
name (the name the rules give `enterText` or `enterNumber`):

```ts
// defineSmokeTest and the SmokeInputView type come from 'boardsmith/testing/browser'

// Another survivor in this square, as the board's "Who else is here" list shows them.
const someoneHere = async ({ texts }: SmokeInputView) => (await texts('.nearby li'))[0];

defineSmokeTest({
  actions: ['attackPlayer', 'healPlayer', 'shout', 'bid'],
  inputs: {
    attackPlayer: { target: someoneHere },
    healPlayer: { target: someoneHere },
    bid: { amount: 40 },
  },
});
```

A value is the text or number itself, or a function of the page, for a value
known only once the game is under way. The function is given `texts(selector)`,
the visible text of each element the selector matches in the game's frame, as
a player reads it, blank ones left out, and `otherSeats`, the other world seats
the walk plays (`seats`; empty at a table and in a world walked from one seat);
it can read the page, not press it. At
a table the walk acts for every seat in turn, so "the other player's name" is
whichever seat it is not acting for: the players panel marks the seat the page
is in with `.you-badge`, so
`texts('.player-name-row:not(:has(.you-badge)) .player-name')` reads the other
seats' names. Fields `inputs` do not name keep the walk's own values.

A pick of choices (`chooseFrom`) is answered the same way (#1598): the walk
presses its first choice unless `inputs` names one, by the label the panel
shows on it, and one inside a category by its path, as the panel heads the
category: `'Sheriffs / Hale'`. When the choice decides which actions the game offers (a faction,
a character), deal once for each choice and choose by the deal's seed, which
the function is given as `seed` (null in a world):

```ts
defineSmokeTest({
  actions: ['selectSheriff', 'haleBonusHire', 'ortizBonusGuards' /* ... */],
  seed: ['Hale', 'Ortiz'],
  inputs: { selectSheriff: { sheriffChoice: ({ seed }) => seed ?? undefined } },
});
```

A label the pick does not offer fails the walk, naming the labels it does.

When the value the game accepts depends on the whole position, such as a shift
that must keep every one of a seat's pieces on its own ground, give a list for
a text or number field (#1663). The walk types its first value, and each time
the game refuses the action it takes it again with the next, failing only once
the game has refused every one. In an action with lists in several fields, each
try takes the next value of each list, and a shorter list stays at its last.
Each seat a world walk plays works through the list from its first value, and an
action put off for want of another input starts from the first again once the
game moves on (#1677):

```ts
defineSmokeTest({
  actions: ['movePacks' /* ... */],
  inputs: { movePacks: { columns: [-1, 1, -2, 2, -3, 3], rows: 0 } },
});
```

A function may return a list too (#1682), to read the position and still have
the walk try values in turn. One that gives a list only in the first round, and
nothing after it, so the walk puts the action off there instead of failing it:

```ts
inputs: {
  movePacks: {
    columns: async ({ texts }) => ((await texts('[data-round]')).includes('Round 1') ? [-1, 1] : undefined),
    rows: 0,
  },
},
```

When the function returns a list other than the one whose values the game
refused, as it does once the position has changed, the walk starts that list
from its first value.

The walk fails on everything it would fail on without them:

- The game refusing a value from `inputs` fails the walk, as any failed action
  does, and the report names the value and the input it came from. A number
  from `inputs` is not moved up and tried again, as the walk's own is: it is the
  spec's answer. A list fails the walk once the game refused all its values.
- A list for a pick of choices, an empty list, or one with a blank value fails
  the walk, naming the input.
- When the game refuses a value the walk chose itself, the report says what it
  typed and that a value the game needs goes in `inputs`.
- A function that returns nothing (or blank text) says the page gives no value
  yet: the board shows nobody in the square, say. The walk cancels the action,
  narrates that it did, and takes it again as soon as the function gives a
  value, else in turn with the actions it has taken before, once another action
  has been taken. The walk asks a function before it opens the action as well
  as when it types (#471), so a function only reads the page.
  The action stays required, so an input that never gives a value fails the
  walk, naming the input.
- A function that throws fails the walk, naming the input. So does an input for
  an action `actions` does not list, a blank text value, and a value for a
  number field that is not a number.
- An input naming a field the walk never met in its action fails the walk once
  the walk has met any of that action's fields or taken it, naming the fields
  it met: a misspelt pick name would otherwise leave the walk typing its own
  value there. A field the selected thing answers, when the walk takes a verb
  from that thing's menu, counts as met: the panel marks the verb's button
  with the pick it answers (`data-bs-answers`) and never draws the field (#1802).

It walks the UI players get: the `defaultUI` entry in `src/ui/uis.ts`, not a
`devUI`. Board tests stand in for the shell with `renderAsSeat`,
`tableShellContext` or `worldShellContext` from `boardsmith/testing`, which give
exactly the keys the real shell gives; `boardsmith-pipeline test-step-check` reports a
test that provides a key only one of the two shells provides.

---

**Always kill the dev server before you finish.** Never leave `boardsmith dev`
running in the background — this is a hard project rule, not just tidiness.
