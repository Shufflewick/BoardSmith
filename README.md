# BoardSmith

A TypeScript library for building turn-based board and card games. A game is
plain typed data plus a few pure functions: a schema for its state, moves that
say who may make them and what may be picked, and an `after` hook for anything
automatic. From that one definition BoardSmith gives you an Action Panel to play
it with, typed per-seat views for a board of your own, a test kit, bots and a
host that plays it on your machine or on ShufflewickPub.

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
See [Persistent worlds](./docs/persistent-worlds.md) for what a world is and how one is
written.


## Install and run

Requires Node.js 22.22.2 or newer on 22, 24.15 or newer on 24, or 26 or newer.

```bash
npx --@boardsmith:registry=https://boardsmith.dev -p @boardsmith/engine boardsmith init my-game
cd my-game
npm install
npx boardsmith dev
```

BoardSmith's releases are at boardsmith.dev, not on npmjs.com, which is why the first
command names a registry. The game it makes remembers it. Add `--world` for a
persistent world, or `--realtime` for a real-time game.

`npx boardsmith dev` serves the game on http://localhost:5173 and opens one tab,
which plays whichever seat the game awaits, so one person can play every seat.

## Documentation

[docs/getting-started.md](./docs/getting-started.md) makes a card game and puts it
online with friends in about ten minutes. The full index is [docs/README.md](./docs/README.md).

- [Rules](./docs/rules.md) for the schema, moves, hidden information and undo
- [The standard kit](./docs/kit.md) for cards, decks, turn order and grids
- [UI](./docs/ui.md) for the Action Panel and a board of your own
- [Testing](./docs/testing.md) for the test kit and the checks `boardsmith test` runs

The game-building skills for Claude Code, Codex and Antigravity (`boardsmith skills install`
installs them) run
their checks through a second command, `boardsmith-pipeline`, that an author does
not need.

## Working on BoardSmith itself

Clone this repository, then run `npm install` and `npm run setup` in the clone,
which links the `boardsmith` command to it. A game made with that command links to
the clone instead of installing a release.

## License

[Mozilla Public License 2.0](./LICENSE).
