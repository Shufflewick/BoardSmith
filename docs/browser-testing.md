# Browser regressions (BoardSmith's own)

How BoardSmith checks its own pages in a real browser. A game does not need any of this.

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
