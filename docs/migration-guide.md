# Migration Guide

What changed in BoardSmith that a game or a build in progress has to act on, newest first.

## Events from setup reach the board, and other small additions (#2265)

- Events that `after` emits as a game is set up now reach the board in `boardsmith dev`, a tutorial and a solo run, once, with the first view. A board that worked around their absence can play them like any other.
- A move takes `.irreversible(({ picks }) => ...)` after its picks, for one that stands for one pick and not another. Two moves that differed only in that can be one.
- `sidebarStartsCollapsed` works in a table game's or world's `defineUi` too.
- `seat.cancel()` with no move being made leaves `seat.error`, so a press elsewhere no longer wipes a refusal.
- `end({ winners: [] })` now shows "Everyone lost." on the page, so a board that says it need not.
- `provideSeat` lets a board that calls `useMenuCommands` or `useHideChrome` mount in a test. Delete any stand-in for them.

## A table game's or world's board can name its players (#2264)

- `seat.nameOf(2)` from `useSeat` is what the page calls a seat: its player's name, or "Seat 2" where the host names nobody. Use it wherever a board writes `Seat ${number}`.
- Rules and `labels` go on writing `Seat ${seat}`. The page now shows the player's name there, in a table game's log lines, in refusals and reasons, and in a move's label and prompts. A world's log keeps "Seat 2", since its seats change hands. Put a player's own typed words in double quotes and they stay as written. If a game writes "seat 3" for something that is no player, such as a chair, give it another word.

## `boardsmith init` starts all three kinds of game from a release (#2234)

- `boardsmith init <name>` needs no `--rulebook` or `--without-rulebook` any more. `--world` makes a persistent world.
- A game made with a released BoardSmith installs that exact version from boardsmith.dev. To move a game that links to a clone, put the version in `package.json` in place of the `file:` link, write `@boardsmith:registry=https://boardsmith.dev` in `.npmrc`, and run `npm install`.
- `@boardsmith/engine/tsconfig.json` holds the TypeScript options every game shares. To use it, replace `compilerOptions` in the game's `tsconfig.json` with `"extends": "@boardsmith/engine/tsconfig.json"`, and keep `include`. A game that links to a clone keeps its `paths` too.

## Upgrading a game to `@boardsmith/engine`, step by step (#2232)

The steps that took three games, two table games and a real-time one, from `boardsmith` to this version. The sections below this one say why each change was made.

**1. Rename the package.** In `package.json`, then in every import and in `tsconfig.json` comments and `design/` citations you keep up to date:

```diff
-    "boardsmith": "file:../../BoardSmith"
+    "@boardsmith/engine": "file:../../BoardSmith"
```

```diff
-import { rulesFor } from 'boardsmith/stepped';
+import { rulesFor } from '@boardsmith/engine/stepped';
```

Then run `npm install`, delete `dist/`, and run `npx --no-install boardsmith-pipeline doctor --fix`.

**2. Call `end` where the game is over**, in place of `result` (table games). Where the last step of a turn decides it, call it there:

```diff
-  .apply(({ draft, seat, log }) => {
+  .apply(({ draft, seat, log, end }) => {
     draft.moved = false;
     startTurn(draft, nextSeat(seat, 2), log);
+    if (draft.outcome !== null) end(draft.outcome.kind === 'win' ? { winners: [draft.outcome.winner] } : { draw: true });
   });
```

Where many moves can win, call it once, last in `after`:

```diff
-  after: (draft, { random, emit, log }) => {
+  after: (draft, { random, emit, log, end }) => {
     settlePegging(draft, { emit, log });
+    if (draft.winner !== null) end({ winners: [draft.winner] });
   },
-  result: (state) => (state.winner === null ? { winners: [] } : { winners: [state.winner] }),
```

`who` then needs no case for a finished game:

```diff
-const toMove = (state: Board): number[] => (state.outcome === null ? [state.turn] : []);
+const toMove = (state: Board): number => state.turn;
```

**3. Declare the UI in `src/ui/index.ts`.** For a table game it replaces `coverage.ts` and the file names the page used to look for:

```ts
// defineUi is from '@boardsmith/engine/ui'
export default defineUi<typeof game>({
  board: Board,
  handles: ['move', 'endTurn'], // the list coverage.ts exported
  stats: PlayerStats,
});
```

**4. Fix the tests.**

- A test that hands a board its view gives it `choices(game, state)[seat]` in place of `offers(game, state)[seat]`.
- A test that shows a finished game must reach it by playing the move that calls `end`. A state written by hand with a winner in it has not ended, so its board still offers moves.

**5. A real-time game** moves what `src/ui/main.ts` gave `RealtimeShell` into `src/ui/index.ts`:

```diff
-createApp(() =>
-  h(RealtimeShell, {
-    game: realtimeGame,
-    displayName: 'My game',
-    controls: CONTROLS,
-    input: pawnInput,
-    board: PawnBoard,
-    seatColors: ['#e4572e', '#2e86ab'],
-  }, {
-    'action-panel': (slot) => h(ActionPanel, slot),
-    'touch-controls': (slot) => h(TouchControls, slot),
-    'player-strip-extra': ({ player, current }) => stripScore(player.seat, current),
-    'player-stats': ({ player, current }) => cardStats(player.seat, current),
-  }),
-).mount('#app');
+export default defineUi<typeof realtimeGame>({
+  controls: CONTROLS,
+  input: pawnInput,
+  board: PawnBoard,
+  actionPanel: ActionPanel,
+  touchControls: TouchControls,
+  stats: ({ seat, compact, current }) => (compact ? stripScore(seat, current) : cardStats(seat, current)),
+});
```

- Delete `index.html` and `src/ui/main.ts`. Styles in `index.html` go with it: move the ones the game needs, often a reset such as `* { margin: 0; box-sizing: border-box; }`, into a CSS file `src/ui/index.ts` imports. Without them a board can draw a few pixels off with no error.
- `seatColors` is gone. The page draws each seat in the theme's `--bsg-seat-N`, as a table game's does, and follows a change of theme. Set those tokens in the game's stylesheet, for every seat past the sixth too, and draw the board in them:

  ```css
  :root { --bsg-seat-1: #e4572e; --bsg-seat-2: #2e86ab; }
  ```

- A test that replaced `RealtimeShell` with a stand-in uses `realtimePage` from `@boardsmith/engine/realtime/testing`, which draws the real page. See [Testing the page](./realtime-games.md#testing-the-page).
- Run `npm install -D @playwright/test`, for `boardsmith smoke`.

**6. A table game or a world takes `displayName` out of `boardsmith.json`.** Players see the `name` its rules give, and the build refuses both. Give the rules the name players should read, such as `name: 'Card Race'`. A real-time game keeps `displayName`.

**7. A campaign** says in `carry` what one sitting leaves the next, in place of any store of its own:

- `of` picks it from the data as the move that calls `end` leaves it. `after` does not run once a move has called `end`, so write everything to carry into the state in that move.
- Give `carry` a parser for each part, `shared` for the table and `perSeat` for each player. When a game carries a new shape, its parser also reads the old one, or players lose their campaign.
- `setup` reads it as `carried`, which is `null` on the first sitting. After that, `carried.seats[seat]` is `null` for a seat with nothing kept, such as a guest.
- Test two sittings in a row: `table(...).carry()`, then `table(game, { seats, carried })`.

See [Campaigns](./rules.md#campaigns-state-carried-between-sittings).

**8. A persistent world** says `"backend": "world"` in `boardsmith.json`, and declares its rules with `worldRulesFor(schema)` and `rules.world`, not `rulesFor` and `rules.game`:

- `seats` takes the place of `players`, and there are no game options, scenarios, tutorial or bot.
- Each top-level field of the schema is stored on its own, a zone by the piece and a `perSeat` field by the seat, and a move loads only what it reads. Keep in one field only what is always read together. See [Partitions](./persistent-worlds.md#partitions).
- Time is the world's clock, not `timer`: name the wakes in `worldRulesFor(schema, { wakes: wakes<{ remind: number }>() })`, have a move call `wake` with a time, and the wake move `rules.world` declares in `wakes` runs then, with nobody's page open. See [The clock](./persistent-worlds.md#the-clock).
- `presence` holds what happens as a player arrives, departs or gives up their seat. A seat given up goes to somebody else, so `leave` clears what was theirs.
- `end()` takes nothing, as a world has no winners.

**9. Check and publish.** Run `npx boardsmith verify`, then `npx boardsmith test --sims`, and for a real-time game `npx boardsmith smoke`. Publish to dev and play one whole game there, at desktop and phone width, before you publish to production.

## The package is `@boardsmith/engine` (#2231)

- In `package.json`, rename the `boardsmith` dependency to `@boardsmith/engine` and keep its value, such as `"@boardsmith/engine": "file:../BoardSmith"`, then run `npm install`. A pack is now named `boardsmith-engine-<version>.tgz`.
- Put `@boardsmith/engine/` wherever an import says `boardsmith/`: `boardsmith/stepped/testing` is `@boardsmith/engine/stepped/testing`. Change `vite.config.ts` and the tests too. The installed copy is in `node_modules/@boardsmith/engine`, so change citations of it in `design/`.
- The lint rules have the same name: `boardsmith/no-network` is `@boardsmith/engine/no-network`, and an ESLint config that lists the plugin itself does so as `plugins: { '@boardsmith/engine': plugin }`.
- If you linked the commands with `npm run setup`, run `npm uninstall -g boardsmith` and then `npm run setup` again.
- Run `npx --no-install boardsmith-pipeline doctor --fix` to rewrite the ingest pre-commit hook, which runs BoardSmith from its installed folder, and `boardsmith skills install` to update the bs- skills.
- The `boardsmith` and `boardsmith-pipeline` commands, `boardsmith.json` and `.boardsmith/` keep their names, and a game that is already built needs no rebuild for this.

## One player can play a table game alone in the browser again (#2230)

- `boardsmith build` writes `solo.html` for every table game that takes one player or has a bot, and the platform offers such a game solo. Rebuild and republish to get it; there is nothing to write. See [Playing solo](./ui.md#playing-solo).
- Delete a `solo.html` of your own in the project root or in `public/` of such a game: build refuses it.

## Every game's page and its host speak one message format (#2229)

- Rebuild and republish every game, real-time ones too: a page built before this and a host built after it cannot hear each other. Rules, boards and `defineUi` need no change.
- A page of your own that frames a game uses `framePage` from `@boardsmith/engine/host`, and every message has a new form: see [The host frame](./ui.md#the-host-frame). `FrameHostMessage` and `FramePageMessage` are now `FromHost` and `FromPage` there. `HostChrome`, `HostAction` and `SeatNames` moved there from `@boardsmith/engine/realtime/protocol`, and `Answer`, `Roster`, `RosterPlayer` and `Viewer` from `@boardsmith/engine/stepped/ui`, whose `Ending` is now `GameEnding` in `@boardsmith/engine/stepped`. A real-time page's address needs no `boardsmith-host` parameter any more.
- Code that calls `startRealtime` itself gives it `host`: `joinRealtimeHost(hear)`, or `null` for a page no host frames.

## The rules interface has one method per operation, and `dist/` is the upload (#2228)

- Rebuild and republish every table game and world: a host runs only bundles built for rules version 16 or later. Rules and boards need no change; a test that mounts a board does. The platform side is in [Engine contract](./engine-contract.md#the-rules-wire-version).
- `boardsmith build` writes `dist/` just as publish uploads it: `boardsmith.json`, `rules.js` and `index.html` (or `world.html`) at the root, in place of `manifest.json`, `rules/` and `ui/`. Delete a `dist/` that an older BoardSmith built, which build will not empty for you. A file in `public/` may not have the name of one the build writes, such as `index.html`.
- A page is sent each move's first pick with the moves. In a world, a first pick that reads a partition the seat does not see is not: its options are not highlighted on the board until the player starts the move. Put what a first pick reads where the seat sees it to have it highlighted.
- In tests, `awaited(offers)` takes a seat's offers alone, an optional move's offer has `optional: true`, `worldPlay` is gone (`worldMove` takes the time as `now`), and `worldChoices` replaces `worldOffers`. `choices(game, state)` gives every seat's moves with their first picks: a test that hands a board its view uses `choices(game, state)[seat]` for `offers` in place of `offers(game, state)[seat]`, or the board highlights nothing. See [Testing](./testing.md).
- `boardsmith/persistence` is gone.

## A real-time game installs its own Playwright (#2225)

- BoardSmith no longer brings Playwright, so games that never open a browser from the command line do not download it. In a real-time game made before this change, run `npm install -D @playwright/test`, then `npx boardsmith install-browser` if `boardsmith smoke` says its Chromium is missing. If `boardsmith typecheck` then cannot find `@playwright/test`, add `"@playwright/test": ["./node_modules/@playwright/test"]` to `paths` in `tsconfig.json`. A new `boardsmith init --realtime` project has both already.
- `boardsmith audit` is gone. It checked only BoardSmith's own repository.

## Every game's UI goes through `defineUi` in `src/ui/index.ts` (#2227)

- A table game or world with a board adds `src/ui/index.ts`: `export default defineUi<typeof game>({ board: Board, handles: ['play'] });`, with `defineUi` from `@boardsmith/engine/ui`. The page no longer looks for `Board.vue`, `coverage.ts`, `labels.ts`, `preferences.ts`, `PlayerStats.vue` or `PlayerDetails.vue`: give each to `defineUi` as `board`, `handles` (the list `coverage.ts` exported), `labels`, `preferences`, `stats` and `details`. Delete `coverage.ts`; the type `BoardCoverage` is gone. See [The game's own UI](./ui.md#the-games-own-ui-srcuiindexts).
- A real-time game deletes its `index.html` and `src/ui/main.ts` and moves the props it gave `RealtimeShell` into `defineUi<typeof realtimeGame>({ board, controls, input, ... })`. `RealtimeShell` is no longer exported. Its slots are components: `#touch-controls` is `touchControls`, `#action-panel` is `actionPanel`, `#sidebar-extra` is `sidebar`, and `#player-strip-extra` and `#player-stats` are one `stats`, told apart by `compact`. `#player-token-extra` is gone. A seat component is given `seat`, not `player` and `playerSeat`. See [The page](./realtime-games.md#the-page).
- `boardsmith.json` no longer takes `paths.ui`, and a real-time game's own `vite.config` no longer shapes its page.
- **Actions** is always reachable: while a board hides the chrome with `useHideChrome`, it floats over the board's top-left corner from 640px up, and `--bsg-rail-toggle-overhang` covers it. `useHideChrome`, `useMenuCommands` and `useToast` now work in a table game's board too.

## A table game ends only when its rules call `end` (#2226)

- `rules.game` no longer takes `result`, and a game no longer ends because no seat is offered a move. Call `end({ winners: [seat] })`, `end({ winners: [] })` when everyone lost, or `end({ draw: true })` where the game is over: in `apply`, `after` or work's `apply`. Each may give `scores`, one number per seat. See [How a game ends](./rules.md#how-a-game-ends).
- A position where no seat has a move it can make, no work is waiting and `end` has not been called now throws, in play and in `boardsmith test`. `who` needs no "the game is over" case any more: after `end` no seat is offered a move.
- A persistent world declares its rules with `worldRulesFor(schema, options)` in place of `rulesFor`; `rulesFor` is for table games, and its `rules.world` is gone. A world's `end()` still takes nothing.
- A game already in play that finished under the old rules has no `ending` in its saved state: play it again.

## The Action Panel can draw a move as destructive (#2213)

- A game's labels may name its destructive moves, such as one that ends a player's game: `const labels: Labels<typeof game> = { destructive: ['endSurvivor'] };`. The panel draws each with a ring, a warning sign and words for a screen reader, on the theme's `--bsg-destructive-surface` and `--bsg-destructive-ink`. The element-tree engine had `.destructive()` on an action.

## A choose pick can list an option that may not be picked now, with the reason (#2212)

- `.choose` takes `{ prompt, when }` in place of its prompt: `when` is handed the pick's context and each `option`, and returns `true`, or the reason it may not be picked now, such as `{ prompt: 'Which way?', when: ({ state, option }) => (state.walls.includes(option) ? 'You remember a wall that way.' : true) }`. The Action Panel greys it in its place with the reason; the rules refuse it with that reason, and it is never a board target or a bot's pick. A game that lists such an option and refuses it in a `.check` can move the rule into `when`. The element-tree engine had `disabled` on a choice.

## A number pick can open on a starting value (#2211)

- `.number`'s range may give `initial`, the value the Action Panel's field opens on, such as `{ min: 16, max: 65, initial: 35 }`. The element-tree engine's `enterNumber` had it; nothing else needs changing.

## Each seat chooses its own options, and a table option can name a seat (#2190)

- A table game declares `seatOptions` in `rules.game`, such as a faction or a handicap each seat picks, and `setup` reads them as `seatOptions`, by seat. A `select` seat option may be `exclusive`, so no two seats share a value. A table option `{ type: 'seat', label, default: 'first' | 'last' }` names the seat that holds a role. A game that hard-codes which seat holds a role can declare it now. See [Seat options](./rules.md#seat-options).

## `boardsmith claude` is now `boardsmith skills install` (#2094)

- Run `boardsmith skills install` (add `--local` for one project) in place of `boardsmith claude`, and `boardsmith skills uninstall` in place of `boardsmith claude uninstall`. It installs the bs- skills and role agents for Claude Code, Codex and Antigravity.
- Each chunk verified before this change records its skills tree hash in the old form, so `chunk-check` reports once that the skills were reinstalled since it was verified. Nothing needs doing.

## `boardsmith.json` takes `colorPalette` again, for a table game (#2115)

- A table game that let players choose their colour before #2060 can declare its `colorPalette` again; `boardsmith build` checks it and carries it into the manifest. Each seat's choice reaches the board as `--bsg-seat-N` (see [Seat colours](./ui.md#seat-colours)). A world or a real-time game still refuses it.

## `boardsmith/next` is renamed `@boardsmith/engine/stepped` (#2117)

- Import `@boardsmith/engine/stepped`, `@boardsmith/engine/stepped/ui` and `@boardsmith/engine/stepped/testing` in place of `boardsmith/next`, `boardsmith/next/ui` and `boardsmith/next/testing`. The old paths no longer resolve.
- `parseNextManifest` is now `parseSteppedManifest`, and the type `NextManifest` is now `SteppedManifest`.
- The table page's CSS classes `bs-next-panel`, `bs-next-table` and `bs-next-page` are now `bs-stepped-panel`, `bs-stepped-table` and `bs-stepped-page`.

## The element-tree engine is deleted (#2060)

- A game is written with `boardsmith/next` (a table game or a world) or `@boardsmith/engine/realtime`. The exports `boardsmith`, `boardsmith/session`, `boardsmith/runtime`, `boardsmith/world`, `boardsmith/view-patch`, `boardsmith/testing`, `boardsmith/sim`, `boardsmith/bot`, `boardsmith/ui/auto-ui`, `boardsmith/ui/dice`, `boardsmith/ui/debug` and `boardsmith/asset-scan` are gone, with GameShell, AutoUI, the dice and the drag-and-drop helpers. `@boardsmith/engine/testing/browser` now holds only the real-time smoke test.
- `boardsmith init` makes a `boardsmith/next` table game; `--next`, `--world` and `--sim` are gone. Drop `--next` and keep the rulebook arguments (`--rulebook <path>` or `--without-rulebook`); add `--realtime` for a real-time game.
- The commands `add-ui`, `run-op`, `simulate`, `bot-strength` and `evolve-bot-weights` are gone, and `boardsmith dev` lost `--bot-level`, `--seed`, `--preset`, `--game-option`, `--debug` and `--lock-teaching`. `--bot` seats the game's bots.
- `boardsmith smoke` runs only a real-time game's `defineRealtimeSmokeTest`.
- A manifest no longer carries `platformProtocol` or `world.formatHash`, and `boardsmith contract` lost `--bump-protocol` and `--regenerate-format`. A host gates a bundle on `rulesWire` or `realtimeProtocol`.
- `boardsmith.json` no longer takes `gameOptions`, `playerOptions`, `colorPalette`, `defaultTimePerTurn`, `maxWatchSeconds`, `idleAction` or `roundDeadline`; a `boardsmith/next` game states its options in its rules, and the options each seat chooses as `seatOptions` there (#2190).
- The theme no longer defines the drag-and-drop tokens.

## The docs and the bs- skills teach only `boardsmith/next` (#2059)

- The author docs are rewritten for `boardsmith/next`: start at `docs/getting-started.md`, and see `docs/README.md` for the rest. The docs of the element-tree engine (core concepts, actions and flow, the UI components and custom UI guides, common pitfalls, the API pages and the others) are deleted.
- The bs- skills build every new game with `boardsmith/next` (`boardsmith init <name>` since #2060), and their required reading is `getting-started.md`, `rules.md`, `kit.md`, `ui.md` and `testing.md`. Run `boardsmith claude` again to install them.
- The 48 commands the bs- skills run (the `ingest-*`, `chunk-*`, `verify-*` ledger commands, `review-gate`, `agent`, `doctor`, `trace-check`, `ledger-check`, `drift-check`, `parallel-check`, `next-chunk`, `claim-quote-check`, `constraint-check`, `test-step-check`, `fix-signoff` and `harness-ingest`) moved to a second command, `boardsmith-pipeline`. Write `boardsmith-pipeline chunk-signoff <slug>` where you wrote `boardsmith chunk-signoff <slug>`. Run `npm install` in a game so npm links the new command, and `boardsmith-pipeline doctor --fix` to rewrite the ingest pre-commit hook, which runs `boardsmith-pipeline ingest-gaps`.
- `boardsmith verify`'s verbs check and `boardsmith-pipeline test-step-check` read a `boardsmith/next` game's moves (the keys of `moves` in `rules.game` or `rules.world`) and count `table.play(seat, 'move')` as playing one.

## The platform numbers a `boardsmith/next` game's versions (#2071)

- `boardsmith build` no longer reads `package.json`'s `version` for a `boardsmith/next` game, and its manifest has no `version`. `boardsmith publish` sends none and prints the number the platform assigns.
- `boardsmith publish` finds a `boardsmith/next` game by publisher and slug: it reads `--publisher` or `publisher` in `boardsmith.json`, and removes a `platforms` block instead of saving ids there.
- `boardsmith/next` exports `parseNextManifest` and `NextManifest`, the manifest fields BoardSmith writes for such a game, for a host to check an uploaded manifest with.

## Historical run logs keep their unrecorded routing facts (#710)

The run-log template before #454 requested `Pipeline`, dispatch and finish times,
`Outcome`, and `Detail`. It did not request `Work`, `Role`, or `Agent`.
Leave those original entries unchanged. `boardsmith-pipeline ledger-check` recognizes an
old-template dispatch when it has a nonempty `Pipeline`, none of `Work`, `Role`,
`Agent`, `Retry of`, or `Designer answer`, and git blame dates its heading,
`Pipeline`, and `Dispatched at` lines before #454 reached main:
`2026-10-01T02:32:39Z` (commit `8387a9a1`). Keep that git history available.

Missing routing metadata means **unrecorded**, not that an agent was launched.
An original `Detail: never launched: ...` records that no launch occurred; retain
it. Never fill in a role or agent from old dispatch instructions, a current agent
mapping, or commit coauthors. This check does not infer those facts or rewrite
the log. Its timestamp, ordering, duplicate-number, and citation checks still run.

Every new dispatch, including one appended to an old log, requires the current
`Work`, `Role`, and actual `Agent`. A backdated `Dispatched at` does not qualify:
the check uses git commit times, not the timestamp's value. Untracked entries
and entries with any current routing fields are checked under the current rules.
Historical entries supply no role or retry count to the current routing ladder.
A new retry or review cannot name one as its routing source; record the current
work in a new dispatch under the current rules before retrying or reviewing it.
