# BoardSmith documentation

New to BoardSmith? [Getting started](./getting-started.md) takes about ten minutes.

## The path from an idea to players

One command, `boardsmith init`, makes a game you can play: a project with the
whole game in one rules file. `npm install` in it pulls in the engine.
`npx boardsmith dev` hosts real multiplayer on your own machine with no server,
database or service to provision, `npx boardsmith test` drives the same rules
headlessly and checks them for leaked hidden information, and when the game is
ready, `npx boardsmith publish` sends the bundle to ShufflewickPub, where a single
account supplies the networking, the hosting and the social platform around it.
A persistent world is written the same way, with `worldRulesFor` and `rules.world`
in place of `rulesFor` and `rules.game`, and `npx boardsmith dev` runs it on your
laptop with no network at all.
See [Persistent worlds](./persistent-worlds.md) for what a world is and how one is
written.

## The docs

| Page | What it covers |
|---|---|
| [Getting started](./getting-started.md) | Make a card game and play it online with friends. |
| [Your game's project](./project.md) | The files `boardsmith init` writes, and everything `boardsmith dev` can do while you write the game. |
| [Rules](./rules.md) | Writing rules: schema and state, moves and picks, the after hook, game end, seats, options, randomness, the message log, hidden information, undo, reactions, timers and platform-run work. |
| [The standard kit](./kit.md) | Cards and decks, hands, moving pieces, turn order, square and hex grids. |
| [The game page](./ui.md) | The page BoardSmith builds, the Action Panel, `src/ui/index.ts`, the board and `useSeat`, playing on a phone. |
| [Testing](./testing.md) | The test kit, what `boardsmith test` checks by itself, recordings from `boardsmith dev`, `boardsmith verify` and `boardsmith validate`. |
| [Bots](./bots.md) | An opponent that searches for its move from what its seat can see. |
| [Tutorials](./tutorials.md) | Lessons that teach the rules, scripted or played against the bot, in the browser. |
| [Publishing a game](./publishing.md) | The game's listing, cover art, sharing work in progress, and publishing a version. |
| [Persistent worlds](./persistent-worlds.md) | One long-running world with many seats, stored in parts so each move loads only what it needs. |
| [Real-time games](./realtime-games.md) | Games that run on a clock instead of turns, a separate model. |
| [Type checking](./typecheck.md) | How BoardSmith type-checks its own repository with `boardsmith typecheck`, for contributors to BoardSmith. |

For the BoardSmith logo, colors and typography, open `docs/brand/style-guide.html` in a browser from the source checkout.

## For LLM agents

Read [Your game's project](./project.md) first for the project's files and
`boardsmith dev`. Then read only what the task needs:

- Writing or changing rules: [Rules](./rules.md) and [The standard kit](./kit.md).
- Writing a board (`src/ui/index.ts` and its components): [The game page](./ui.md).
- Writing tests: [Testing](./testing.md).
- The listing, cover art or a publish: [Publishing a game](./publishing.md).

A game's own `AGENTS.md`, which `boardsmith init` writes, has the commands and a
one-page summary of the API for its kind of game. Run `npx boardsmith test`,
`npx boardsmith typecheck` and, before calling a change done, `npx boardsmith verify`.
