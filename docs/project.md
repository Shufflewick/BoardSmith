# Your game's project

This page says what is in the folder `boardsmith init` makes, and what `boardsmith dev` can do while you write the game. [Getting started](./getting-started.md) makes one.

It describes a table game. A real-time game has [other files](./realtime-games.md#the-project) and [another dev host](./realtime-games.md#the-dev-host), and a world runs in dev as [Persistent worlds](./persistent-worlds.md#dev) says.

## The files

`boardsmith init` makes a table game. Add `--world` for a [persistent world](./persistent-worlds.md) or
`--realtime` for a [real-time game](./realtime-games.md). `--rulebook <path>` archives a
rulebook into the project for the `bs-` skills.

The first command in Getting started fetches BoardSmith from boardsmith.dev, where its releases are. The project keeps the
version that made it: `package.json` names that exact version, and `.npmrc` says where to get it.
Once `npm install` has put it there, every command in the project's folder starts with
`npx boardsmith`, which runs that version.

`init` writes these files, commits them as the first commit, and makes the empty
`public/` and `design/` folders:

```
my-game/
  boardsmith.json     the game's listing: name, description, audience, tags, play time
  package.json        the version of BoardSmith, and vue, vite, vitest, vue-tsc
  .npmrc              where to get BoardSmith
  tsconfig.json       extends @boardsmith/engine/tsconfig.json, the options every game shares
  vite.config.ts
  .gitignore          includes .boardsmith/, where commands keep their working files
  AGENTS.md           for coding agents: the commands, the API on one page, and your hard rules
  CLAUDE.md           @AGENTS.md, so Claude Code reads the same file
  src/rules/index.ts  the whole game: a small take-the-last-stone game to start from
  tests/game.test.ts  its tests
  public/             files served with the page, named by a relative path: public/x.png is x.png
  design/             notes for the bs- skills
```

There is no `index.html`, `main.ts` or `App.vue`. BoardSmith builds the page
around your rules, so the game is playable before you write any interface. A board of your own
goes in `src/ui/` (see [The game page](./ui.md#the-games-own-ui-srcuiindexts)). `init`
also installs a git `pre-commit` hook used by the `bs-` skills.

## Playing it: `boardsmith dev`

```bash
npx boardsmith dev
```

`boardsmith dev` serves the game at the address it prints and opens one tab, at
the fewest seats the game takes. The page is the one a player gets on ShufflewickPub. `--players 4`
seats four, `--no-open` opens no tab, and `--port <number>` picks the port.

### Whose seat a tab plays

The tab follows whose turn it is: it plays whichever seat the game awaits, never a
bot's, so you can play every seat in it. Your board stays on the page as the seat changes (see
[Animations](./ui.md#animations)). An address with `?seat=2` stops it on one seat, so two tabs at `?seat=1`
and `?seat=2` play each other, and the seat menu's "Follow whose turn it is"
starts following again. Choosing a seat in the seat menu at the left of the bar,
or switching "Follow whose turn it is" off, keeps the tab on that seat. In a game with a
bot, the bot then takes the seats no tab has open (see [Bots](./bots.md#playing-against-the-bot)).

### Changing the rules mid-game

Saving a file under `src/rules/` reloads the rules and replays the moves so
far. The first move that no longer plays, and every move after it, is dropped
with a notice.

### The bar above the page

- **Moves** lists the moves made. Click one to go back to it, or "Before the
  first move". A move made from there replaces the moves after it.
- **New game** starts a new game, with a new deal. Click it twice: the first
  click asks you to confirm.
- **Table setup** shows the players, the bot seats, the seed the game was dealt
  from, its options and each seat's
  [seat options](./rules.md#seat-options), and deals again from a seed, player
  count, options and seat options you choose, one row per seat. Picking a value
  of an exclusive seat option that another seat holds hands that seat yours.
  New game, a save under `src/rules/` and Save as test keep each seat's values.
  The same seed deals the same game. A game that declares
  `scenarios` (see [Rules](./rules.md#scenarios)) also shows the scenario it
  was dealt from and lets you pick one to deal from, or none for the game's own
  setup. New game, a save under `src/rules/`, and Save as test keep the
  scenario (once the state is edited in Debug, Save as test saves from the
  edit instead); when reloaded rules no longer declare it, dev deals from the game's
  own setup and says so. In a campaign, a sitting dealt from a scenario carries
  nothing forward: New game deals the scenario again and leaves the campaign's
  store as it was. A game with a `colorPalette`
  gives each seat a colour from it there, never two the same, as the lobby
  does, and the board shows a change at once.
- **Show state, not board** shows the seat's view as fields in place of the
  table or your board, with the Action Panel open on every move, to check the rules alone or
  tell a board bug from a rules bug. It stays on through a reload and a seat
  change; press it again for the board.
- **Debug** shows the whole state, every hidden field included and marked with
  who sees it, and, for the seats you tick, each seat's view, log and moves
  (with the reason for each greyed one) side by side. In a table game, "Edit
  the state" lets you change the state's JSON at the move the table stands at
  and start the table again from it. The move list starts over from there, the
  edit is kept when the rules reload, and New game deals again from setup, or
  from the scenario the table was dealt from. An
  edit that leaves out a field the schema declares is refused, naming it.
- **Save as test** saves the moves so far for `boardsmith test` to replay (see
  [Recordings](./testing.md#saving-a-game-from-boardsmith-dev)).
