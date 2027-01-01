This app is BoardSmith, a library for designing digital board games.

Read the relevant docs in the docs folder to get started (docs/README.md lists them).

## Motto: The Pit of Success

### What This Means in Practice

**API Design**
- Secure defaults, not opt-in security
- Required parameters for dangerous operations
- Impossible to represent invalid states in types

**UI Design**
- The action panel is a simple, accessible, text-based representation of available player actions. 
- The custom UI is a visual representation of available player actions. 
- Every action a player can take is in the Action Panel. The custom UI may show only state, or offer some of those actions, because a game starts on the automatic UI and gains its own board in stages.
- Whatever the custom UI offers must also be in the Action Panel, and the two never show different states. They are two different representations of the same state in the game.

**Architecture**
- Single source of truth for each piece of data
- Idempotent operations where possible
- Explicit state machines over implicit transitions

**Error Handling**
- Fail fast and loud, not silently
- Error messages should be as descriptive as possible for users
- Never leak implementation details (line numbers, stack traces, internal paths)
- Graceful degradation that's visible, not hidden

**Testing**
- If it's hard to test, the design is probably wrong
- Integration tests for the happy path
- Property-based tests for invariants

---

# Modules

- **stepped** - The engine every new game is written with (`@boardsmith/engine/stepped`): a schema of plain data, moves declared once (who, picks, check, apply) that give the Action Panel, a board and bots what may be chosen, an `after` hook, hidden fields declared in the schema with typed per-seat views, undo by reversing recorded changes, worlds as games with many partitions, the test kit (`@boardsmith/engine/stepped/testing`) and the UI (`@boardsmith/engine/stepped/ui`: the table page, the Action Panel and `useSeat`). The author docs teach this module for table games and worlds.
- **realtime** - Real-time games (`@boardsmith/engine/realtime`): a deterministic simulation every player's browser runs over the same input log, its wire (`@boardsmith/engine/realtime/protocol`) and the relay a host runs.
- **ui** - A game's page (`@boardsmith/engine/ui`): `defineUi`, the Vue 3 shell for real-time games (RealtimeShell), the shared chrome in PlayShell, PlayerToken, ControlsMenu, and theming. `@boardsmith/engine/host` (`src/ui/host/`) is the one message format every game's page and the page that frames it exchange, whatever kind of game it is (`docs/ui.md`, The host frame).
- **client** - Browser helpers a game's page uses (`@boardsmith/engine/client`): audio, touch controls and handedness.
- **testing** - The real-time browser smoke test (`@boardsmith/engine/testing/browser`) and this repo's test helpers. A table game's test kit is `@boardsmith/engine/stepped/testing`.
- **contract** - The records a bundle and the platform agree on: the rules wire, the page format, the real-time protocol and the engine revision (`docs/engine-contract.md`).
- **eslint-plugin** - ESLint rules enforcing game design constraints (no-network, no-timers, no-nondeterministic, etc).
- **cli** - Two command-line interfaces: `boardsmith` (`src/cli/cli.ts`) for authors and this repo (init, dev, test, build, publish, verify...), and `boardsmith-pipeline` (`src/cli/pipeline-cli.ts`) for the checks and ledgers the bs- skills run while they build a game.

# Related Repositories

This library is developed alongside the example games. When a BoardSmith change affects games, verify against them.

- **`~/BoardSmithGames/`** — example games. Reference games: Hex (simplest), Go Fish (cards), Checkers (grid + multi-step), Cribbage (complex multi-phase); plus demo-* apps. Each game depends on BoardSmith via `"@boardsmith/engine": "file:../../BoardSmith"`, and `node_modules/@boardsmith/engine` is a **symlink to this repo** — so `npx boardsmith dev` in a game picks up local BoardSmith source changes live (Vite HMR). A game that still names the package `boardsmith` is not ported yet and does not run on this checkout (`docs/migration-guide.md`). Quickest way to browser-test a UI change: `cd ~/BoardSmithGames/go-fish && npx boardsmith dev` (serves on :5173). **Each game is its own private repository** under the `Shufflewick` org (issue #193); a machine without them runs ShufflewickPub's `bash ~/ShufflewickPub/scripts/clone-game-catalogue.sh`, and work in a game is not safe until it is pushed. `boardsmith catalogue` validates each game's committed `main`, and loads its test files without running one (`vitest list`, #1498), against the BoardSmith checkout it is run in, in temporary clones that never touch the games' checkouts, and caches passes (`src/cli/lib/catalogue-check.ts`, #591). It is not a step of `agent-policy verify` or `agent-policy merge` (#1662); run it by hand when a change could break a game, and leave a game out with a `--skip '<game>=<reason>'` that names its issue.

# `boardsmith dev` host (CLI)

`npx boardsmith dev` serves a game in the browser: for a table game or world, the stepped host (`src/cli/commands/stepped-dev-host.ts`, page `src/cli/dev-host/stepped-host-main.ts`), whose rules run in a worker thread; for a real-time game, a relay (`src/cli/commands/dev-realtime.ts`, page `src/cli/dev-host/realtime-host-main.ts`, `--lobby` to check browsers in first). Both frame the game's own page and talk to it through `@boardsmith/engine/host`, as a platform does. Each browser page is a player.

# Shared Agent Rules

The rules every Shufflewick repo shares, and which model and reasoning level each kind of work uses, live in the `Shufflewick/agent-policy` repo, installed as `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md`. `.agent-policy.json` here lists the checks `agent-policy verify` runs before any agent may report done, cheapest first since verify stops at the first failure (#1320): `boardsmith contract --since {changeBase}` (the rules wire and the real-time protocol match their records, #1949), `boardsmith lint`, `boardsmith typecheck`, then the vitest tests related to the change. `agent-policy merge` runs the same checks on the merged tree and one slice of the full suite, plus `boardsmith test --browser` (the browser regression scripts in `scripts/*-browser.mjs`, kept out of the default test run so it needs no Chromium) when the merge changes `src/ui/`, `src/stepped/ui/`, `src/cli/dev-host/`, `src/site/`, `docs/motion/`, a Markdown file in `docs/`, `docs/brand/boardsmith.svg`, `package.json`, `package-lock.json`, `tsconfig.json`, `src/game-tsconfig.json`, `src/cli/new-game/table.md`, `src/cli/new-game/realtime.md` or a file the browser suite runs (its config and setup files, the harness, the scripts, and the CLI code and test helpers they load; the step's `whenChanged` lists them, and `scripts/browser-harness.test.mjs` walks their imports and fails naming any file it leaves out, #1425). Run `boardsmith test --browser` by hand while working on those areas.

# Hard Rules
- **No Backward Compatibility**: Always pursue the cleanest implementation. No deprecation cycles—remove the bad thing and add the good thing. We're a library in active development, not a legacy system.
- **Prove Before Fix**: When fixing a bug, never guess at the cause. Always prove the root cause through investigation before attempting a fix.
- Every UI interaction must work in the Action Panel. One the Custom UI also offers must share its state with the panel through the seat (`useSeat` from `@boardsmith/engine/stepped/ui`; in a real-time game, through RealtimeShell's one input state of held controls), so the two never show different states
- **Stop only the processes you started, by their pid. Never by name** (`pkill -f vitest`, `killall node`): every agent on this machine runs vitest, and a kill by name ends all of their runs and any merge in progress. That is what cut `boardsmith test` short in #429.

# Testing
- Verify behavior by running the application, not just reviewing code structure. Confirm features work end-to-end in the browser before marking work complete.
- Enumerate all code paths a change affects (e.g. lobby mode, `--bot` mode) and verify each one — not just the primary happy path.
- Trace at least one real value through the full stack (config → rules → host → UI) to confirm data survives every layer boundary.
- Write at least one integration test per cross-layer boundary the change touches.
- A fixture program that writes to a path it is handed (an argument, an environment variable) runs in `fixtureSandbox` (`src/testing/fixture-sandbox.test-helper.ts`), where it can write only inside its own temp tree. A merge-script stub handed the wrong path once overwrote the machine's `node` (#430); `scripts/fixture-writes-sandboxed.test.mjs` refuses such a fixture outside a sandbox.
- Never assert how long something took. `boardsmith test` runs on a busy machine during merges, so a wall-clock budget fails with nothing wrong. Assert the work done (calls, reads, timers scheduled) or the path taken; `scripts/no-wall-clock-budgets.test.mjs` refuses a budget (#360). Do slow one-time setup (a heavy module import, a bundle) at the top of the test file, where no test timeout applies, not inside the first test (#354, #355, #363). A module load inside a function in a test file (a test body, a hook, a helper) needs a `// Dynamic import: <why>` comment directly above it, for the loads that belong there (after `vi.resetModules()` or `vi.doMock`, a file the test wrote, the import under test); `scripts/no-in-test-dynamic-imports.test.mjs` refuses one without it (#365).
- Never sleep a fixed time in a test (`await new Promise((r) => setTimeout(r, 300))`) to let something happen; await the event the sleep stands in for. On a busy machine the sleep runs out first, and the test then fails or, worse, passes without testing what it names (#2045).
- A test imports the tracked Markdown it reads, never reads it from disk: `import text from './x.md?raw'`, `import.meta.glob` with `query: '?raw'` for a folder, or `skillMarkdown()` (`src/cli/slash-command/skill-markdown.test-helper.ts`) for a skill file. `agent-policy verify` runs the tests `vitest run --changed` picks, and vitest links a test only to what it imports, so a change to Markdown read from disk runs none of its tests (#1370). Markdown no test reads is listed in `untested` in `.agent-policy.json`, so a change to only that runs no tests. `scripts/markdown-linked-to-tests.test.mjs` refuses a tracked Markdown file that is neither imported nor `untested`, or is both.

# Typechecking and Merging
- **`boardsmith typecheck` is the one type check.** It runs `vue-tsc` over the whole package (every `.ts` and `.vue` file under `src/` and `docs/`), and `main` is at zero errors. `docs/typecheck.md` says exactly what it covers. Plain `tsc` cannot read `.vue` files, so it is not a substitute.
- **`boardsmith test` type-checks first** and runs no test if that fails. A bare `npx vitest run` does not type-check.
- **Every task is done on its own branch in the main checkout**, with a plain name such as `i1312-claude-md`. Agents do not use worktrees (Shufflewick/agent-policy#119).
- **A branch reaches `main` only through `agent-policy merge --summary "<what it does (#issue)>"`**, run on the branch. `--summary` is required, and the merge commit reads `Merge branch '<branch>': <summary>`, the format BoardSmith's merge commits have always had. It refuses a branch that lacks main's commits (merge `main` in first), validates the merged tree with the checks above and refuses the merge otherwise, leaving `main` as it was. When it lands, it deletes the branch and pushes `main` to origin. A risky merge (a policy file, for one) is refused with a code to run again with `--approve <code>` once the human agrees. One coding agent works in this checkout at a time, so merges never overlap. Throwing a branch's work away is the human's call; delete it only when they ask.
