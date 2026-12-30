# Scaffold + Verify

Referenced by `ingest-rules.md` Step 1 ("Scaffold + Verify"). This step runs BEFORE
transcription/interview — the `rulebook/` slices and every ledger the later steps write live
inside the project directory this step creates. This file owns the entire
scaffold-and-verify sequence: deriving the game's names, running `boardsmith init`, verifying the
empty skeleton compiles and serves, and killing any server this skill starts before returning.
Chunk 1 must start from a known-good, verified-compiling baseline — never begin rules work against
an unscaffolded or uncompiling project.

A real-time game, as `ingest-rules.md` Step 1 chose before this step, adds `--realtime` to every
`init` line below; `realtime.md` "Choosing the Backend" has the line and what
else changes.

## Name Derivation

Ask for the game name first:

> "What would you like to call your game?"

From their answer, generate:

- **Display Name:** The name as they wrote it (e.g., "Robot Arena 3000")
- **Project Name:** A filesystem-safe kebab-case version (e.g., "robot-arena-3000")

Rules for generating safe names:

- Convert to lowercase
- Replace spaces and special characters with hyphens
- Remove consecutive hyphens
- Remove leading/trailing hyphens

**Derive the kebab-case Project Name yourself using the rules above**: `boardsmith init`
refuses a name that is not kebab-case (`src/cli/lib/user-name.ts`). The CLI derives the Display
Name from the kebab-case name (`src/cli/lib/project-scaffold.ts`), and that derivation is
**lossy** (punctuation and casing are destroyed by the kebab-case round trip), so it must be
reconciled after `init`: see "The Display Name and the Listing" below. Use the derived Project
Name (kebab-case) as `<name>` in every command below.

## Directory Framing — A New Subdirectory, or the Repository You Are In

`npx --@boardsmith:registry=https://boardsmith.dev -p @boardsmith/engine boardsmith init <name> --rulebook <path>` **creates `<cwd>/<name>`** and
**errors** if that path already exists (`Directory "<name>" already exists` —
`src/cli/commands/init.ts`).

It runs outside any game, so the command names the package and boardsmith.dev, where its releases are.
Bare `npx boardsmith` there fetches a different package from npmjs.com. When `command -v boardsmith`
prints a path, this machine has a linked clone of BoardSmith: write `boardsmith init` in place of
everything up to `init`, and the game links to that clone.

`<name>` is a NAME and never a path. It is simultaneously the new directory, the package name in
package.json and the game's identifier in boardsmith.json, so it must be kebab-case: lowercase letters, digits and single hyphens, starting with a letter. A
path-shaped `<name>` (`../thing`, `/tmp/thing`, `@me/thing`) is refused outright — `cd` to the
parent directory first, as the command line below already does. `--rulebook` is written into every
occurrence of this command line in this file on purpose: the first occurrence is the one that gets copied,
and without it `init` archives nothing and does not say so.
There is no "use the current directory if it's empty" mode. Scaffolding in place happens only
when you pass `--into-existing`, described below; without it `init` never touches an existing
directory.

**A new game** — run `init` from the **parent** directory of where the game project should live,
using the derived kebab-case Project Name:

```bash
cd <parent-of-where-the-project-should-live>
npx --@boardsmith:registry=https://boardsmith.dev -p @boardsmith/engine boardsmith init <name> --rulebook <absolute-rulebookPath>   # creates ./<name>/ ; errors if it already exists
```

**A game that already lives in a git repository** (design research, notes, a requirements
document, with its own history and remote) — run `init` from that repository's **top folder**
with `--into-existing`:

```bash
cd <the-repository's-top-folder>
npx --@boardsmith:registry=https://boardsmith.dev -p @boardsmith/engine boardsmith init <name> --rulebook <absolute-rulebookPath> --into-existing
```

It writes the same files, rulebook archive and `pre-commit` hook a fresh `init` does, into the
current folder, and it leaves out `git init`, the scaffold commit on `main` and the
`.agent-policy.json` a fresh `init` writes, because the repository, its history and its merge
already exist. Commit the scaffold on the `ingest-rules` branch (`ingest-rules.md` Step 1) once it
is verified. A repository with no `.agent-policy.json` needs one before that branch can land
(`state-machine.md` "Branches and Landing"): ask the designer, and only with their yes write
`{ "preset": "boardsmith-game" }` on the branch and commit. Never scaffold
elsewhere and copy the tree in: that drops the `pre-commit` hook, and nothing reports it missing.
It refuses, with nothing changed, in two cases:

- the folder is not the top folder of a git repository (`not the top folder of a git repository`).
  Run it from the top folder, or ask the designer before running `git init` there;
- any file it would write is already there (`already exist here, so nothing was changed`, followed
  by every conflicting path, commonly `.gitignore` or `README.md`). Stop and show the designer the
  list; do not move or delete their files yourself.

**`--rulebook` is part of this command line whenever a rulebook path is known** — i.e. whenever
the designer passed one to `bs-ingest-rules` (see its "Invocation" section). It is not a separate
step and not optional-when-convenient. With it, `init` archives the source to
`rulebook/source/<filename>`, computes its SHA-256, and writes `rulebook/INDEX.md` with the four
provenance header lines, empty `## Slices` and `## Term → Slice` tables for Step 3 to fill, and a
**machine-owned** `## Open Rules Gaps` section which Step 3 must NOT fill — it is fenced between
`<!-- boardsmith:gaps:begin -->` and `<!-- boardsmith:gaps:end -->` and is written only by
`npx --no-install boardsmith-pipeline ingest-gaps` / `npx --no-install boardsmith-pipeline ingest-check`. Add `--edition "<edition>"` too if the edition is already known;
without it the header records an explicit `not stated in the rulebook` value rather than a blank.

**When the rules live in more than one document, pass each other one with
`--additional-source <path>`** on the same line (it takes several paths). That covers a
companion document the rulebook incorporates by reference ("battles follow MECHCORE_REFERENCE.md")
and a separate component document such as a card list:

```bash
npx --@boardsmith:registry=https://boardsmith.dev -p @boardsmith/engine boardsmith init <name> --rulebook <absolute-rulebookPath> --additional-source <absolute-companionPath>
```

Each one is archived to `rulebook/source/<filename>` and recorded with its own SHA-256 in
`rulebook/INDEX.md`'s machine-owned `## Additional Sources` table. That table is part of the
provenance record: a later verify pass reduces its scope when any recorded document is missing
or has changed, and a chunk records the version of each one it was verified against. Never copy a
second document into `rulebook/source/` by hand or note its hash in prose — nothing reads either.
Transcription then dispatches each document separately, and every slice records the document it
came from on its `Source:` line (`ingest/transcription.md`), so a changed companion reduces only
the chunks built on it.
If the second document only turns up after `init`, run
`npx --no-install boardsmith-pipeline ingest-archive <rulebookPath> --additional-source <path>` from inside the project;
the primary is left as it is.

When no rulebook path exists, run `npx --@boardsmith:registry=https://boardsmith.dev -p @boardsmith/engine boardsmith init <name>` with no flag. Drop `--rulebook` only when no
path exists at this point: the designer has no rulebook (the
interview path writes the header values itself, per `ingest/interview-fallback.md`), or they will
supply a path later at Step 2 — in which case run `npx --no-install boardsmith-pipeline ingest-archive <path>` from
inside the project as soon as it is bound.

**Archiving is a flag on `init`, never a separate step.** A separate archive step gets skipped;
`init` itself never is, because it creates the directory. Do not split this back out into its own
step.

If the directory already exists, stop and ask the designer how to proceed (a different name, or
`--into-existing` from inside it when it is the git repository the game should live in) rather
than guessing.

**`init` also installs a `pre-commit` hook** in the new project that runs
`npx --no-install boardsmith-pipeline ingest-gaps` (`ingest-rules.md` Step 3). You do not need to invoke it; it runs on the
first commit after transcription. Mentioned here so its effects are not a surprise, not as a
step to perform.

## Verification Sequence

Run the following as ONE numbered sequence immediately after `init` succeeds. Do not skip steps,
do not reorder them, and do not treat "it compiled" as sufficient without also confirming it
serves. Failures at any step STOP the sequence with an actionable message (what failed, the exact
error, and what to fix) — never proceed past a failing step assuming it will "work once deployed."

1. **Compile gate** — from inside the project:

   ```bash
   cd <name>   # skip this line after --into-existing: you are already in the project
   npm install
   boardsmith typecheck
   ```

   Never use plain `tsc`: it cannot type a `.vue` import, so once the game has a board
   (`src/ui/Board.vue`) it reports TS2307.

   If errors occur, fix a one-line issue directly and commit, or for a larger compile error
   dispatch the `judgement` role's agent, `Work: scaffold fix`, handed the typecheck output
   verbatim, to fix the specific issue and commit, then run `boardsmith typecheck` again here. A
   second failure follows `routing.md` "When a Step Fails".

   Do not proceed to step 2 until this is clean.

2. **Serve-check** — start the dev server in non-interactive mode and confirm it actually serves:

   ```bash
   npx boardsmith dev --no-open
   ```

   `--no-open` stops `boardsmith dev` opening a browser tab, so this step never depends
   on a browser being available. Wait for the exact ready-state line before considering the server
   up:

   ```
   Ready! Press Ctrl+C to stop.
   ```

   As an additional confirmation, curl the address on its `Dev host running on <url>` line and
   confirm a non-error response. If the ready-state line never appears (or the curl fails),
   treat this as a scaffold failure — stop and report the actual server output, don't assume it's
   "probably fine."

3. **Kill the process** — this is an explicit, numbered step in the SAME sequence as steps 1-2,
   never a footnote or an afterthought left for later. Kill the dev server process you started in
   step 2 (e.g. the captured PID, or `kill %1` if started as a background job) before this skill
   proceeds to any further step. Any server this skill starts must be killed before it returns.

Only once all three steps have completed (compile clean, serve confirmed, process killed) is the
scaffold considered verified and chunk 1 work may begin against it. The session stays inside the
project (`<name>/`, or the repository's top folder after `--into-existing`) from here on — every subsequent ingest step (transcription/interview, synthesis,
sketch writing) writes its artifacts into this directory, never the parent.

## The Display Name and the Listing

Once the verification sequence has passed and the `ingest-rules` branch exists (`ingest-rules.md`
says when it is made), make these small edits directly on that branch and commit (`routing.md`
"When to Delegate and When to Write Directly"):

- **The display name.** `init` writes it by round-tripping the kebab-case argument through
  `toDisplayName`, which is lossy for any name with punctuation or nonstandard casing: "The Duke's
  Gambit" kebab-cases to `the-duke-s-gambit` and round-trips to "The Duke S Gambit". For a table
  game it is the `name` given to `rules.game({ name })` in `src/rules/index.ts`, and never
  `displayName` in `boardsmith.json`: the rules state it, and `boardsmith build` refuses a name
  stated twice. For a real-time game (`--realtime`) it is `displayName` in `boardsmith.json`, where
  that scaffold puts it. Set it to the designer's original when it differs. This applies ONLY to
  the display name, which is user-facing verbatim text.
- **The listing.** `init` writes a small take-the-last-stone game, with a matching `description`
  and `tags` in `boardsmith.json`. Always set `description` and `tags` from the rulebook, so a
  listing never ships describing stones. The first chunk's build replaces the placeholder rules
  and tests with the game's own.

## Required Reading Pointer

A fresh session about to touch the scaffolded project's output should still read the base
BoardSmith docs before generating any code: `node_modules/@boardsmith/engine/docs/getting-started.md`,
`node_modules/@boardsmith/engine/docs/rules.md`, `node_modules/@boardsmith/engine/docs/kit.md`,
`node_modules/@boardsmith/engine/docs/ui.md` and `node_modules/@boardsmith/engine/docs/testing.md`. The game is
written with `@boardsmith/engine/stepped`: its rules are `src/rules/index.ts` (and any modules it imports),
exporting `game`; its board, when it has one, is `src/ui/Board.vue`, given to `defineUi` in `src/ui/index.ts`; its tests use `table` from
`@boardsmith/engine/stepped/testing`. This file does not restate the docs' content;
`bs-build-chunk`'s own `investigate` step owns the full required-reading discipline for chunk
work. This scaffold step's concern is limited to: names derived correctly, `init` run from the
right place, and the empty skeleton proven to compile and serve before any rules are written.
