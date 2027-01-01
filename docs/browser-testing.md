# Browser regressions (BoardSmith's own)

How BoardSmith checks its own pages in a real browser. A game does not need any of this.

## The checked-in browser regressions: `scripts/*-browser.mjs`

Each one is a standing regression that drives a real Chromium, and they all
share `scripts/browser-harness.mjs`. A script names its fixture in its
`runBrowserRegression` call:

- `realtime: true`, or `{ devFlags, files }`, scaffolds a real-time game with
  `boardsmith init --realtime` in a temp directory, writes `files` over it,
  links this checkout in the way a real game installs it, and serves it with
  the real `boardsmith dev` on a free port.
- `builtStepped: { <name>: <rules> }` builds each `@boardsmith/engine/stepped` game and
  serves its built pages as the platform does: `<name>/tutorial.html` or
  `<name>/solo.html` under the host's address is a host page that frames that
  page from the game's own address, a different origin, with the platform's
  response headers. The host page answers `ready` with the messages listed as
  JSON in its `#` part, and keeps all it is told in `window.told`.
- `motionGraphics: true` builds the pages of `docs/motion` with
  `node docs/motion/pages.mjs <folder>` and opens them from disk.
- `site: true` builds boardsmith.dev and serves it with its security headers.

The harness stops the host before it removes the project, and only then lets
the process exit (#231). The lifetime is `withFixtureRealtime`,
`withBuiltStepped`, `withMotionGraphics` and `withSite` in `src/cli/commands/fixture-table.test-helper.ts`,
which `src/cli/commands/fixture-table.test.ts` starts and stops in the ordinary
suite with no browser. The scripts run from any checkout, a worktree included:
the fixture links its packages from wherever Node resolves this checkout's
install (#358). `scripts/*-browser.mjs` is the set, with no list here, because
a count in a doc goes stale the next time one is added.

```sh
boardsmith test --browser                       # every one, as a merge runs them
node scripts/realtime-lobby-browser.mjs         # one, with its checks printed as it goes
```

`boardsmith test --browser` (`vitest.browser.config.ts`, #533) runs one case per
`scripts/*-browser.mjs`, found by name, that runs the script and expects it to
exit 0. A merge runs it as its `browser` step when the merge changes
`src/ui/`, `src/stepped/ui/`, `src/cli/dev-host/`, `src/site/`, `docs/motion/`,
a Markdown file in `docs/` (the site's menu lists them all),
`docs/brand/boardsmith.svg`, `package.json`, `package-lock.json`,
`tsconfig.json`, `src/game-tsconfig.json`, `src/cli/new-game/table.md`,
`src/cli/new-game/realtime.md` or a file the browser suite runs:
a browser script, `scripts/browser-harness.mjs`,
`scripts/browser-regressions.browser-test.mjs`, `vitest.browser.config.ts` and
the setup files it loads, and the CLI code and test helpers they load (the
step's `whenChanged` list, #1409). That list is checked, not
trusted: `scripts/browser-harness.test.mjs` walks the imports of those files and
of the commands the suite runs, stopping at the rest of the library, adds every
guide page, and fails naming each file `whenChanged` leaves out (#1425). The checks a branch passes
before its merge do not run it, so run it by hand while working on those areas. A change to browser
scripts alone runs only `scripts/browser-harness.test.mjs` before the merge, which
checks the scripts without running them (#1425), so the merge's `browser` step
is the first thing to run them. They are **not** part of a plain
`boardsmith test`, so the default suite needs no Chromium, and `--browser`
skips the type check a plain run does first, since the merge's `typecheck`
check has done it on the same commit. They use BoardSmith's own Playwright and
the Chromium `boardsmith install-browser` puts on the machine. They never skip:
with that Chromium missing one says to run `boardsmith install-browser` and
exits non-zero, because a browser regression that silently passes when it did
not run is the failure it exists to replace.

### Phones: WebKit and touch (#1604)

A script runs in Chromium unless its `runBrowserRegression` call names its
browsers: `engines: ['chromium', 'webkit']` runs the whole script once in each,
each run with a fixture of its own, and the summary names the browser. WebKit
is where iOS Safari's behaviour shows, and `'firefox'` may be named too. Every script that lays a page out at a
phone size (a width from 300 to 439, a side of 844, or `hasTouch`) must name
them, and `scripts/browser-harness.test.mjs` fails one that does not; a script
that WebKit cannot run names `['chromium']` with a comment saying why. The body
is handed `engine`, the browser's name. WebKit and Firefox are
installed with `npx playwright install webkit firefox` in this checkout; with one
missing a script that names it says so and exits non-zero.

What emulation cannot prove, so each stays a manual check on a real iPhone and
a real Android phone:

- **Safe areas.** No emulated viewport has a notch or a home indicator, so
  `env(safe-area-inset-*)` is always 0.
- **iOS long-press.** The callout, text selection and the magnifier are the
  real Safari's, not WebKit's.
- **Real sticky hover.** Emulated touch shows when `:hover` sticks after a
  tap, but how long it stays, and what clears it, is the device's own.
- **Real phone speed.** A throttled desktop CPU is not a phone's CPU, GPU or
  memory.
