# Publishing a game

A finished game goes online with `boardsmith publish`. This page covers what the platform lists about it, its pictures, sharing work in progress, and publishing a version for players.

## The game's listing: boardsmith.json

`boardsmith.json` holds what the platform lists about the game.
[Getting started](./getting-started.md#share-it-with-friends) shows a whole one.

- Required: `name`, `backend`, `description`, `audience`, `tags`, `playtime`,
  `cooperative`. `complexity` (1 to 5) is optional.
- `name` is the game's slug.
- `"backend"` is `"table"` for `rules.game`, `"world"` for `rules.world` and `"realtime"` for a
  [real-time game](./realtime-games.md). A mismatch is refused with the fix.
- The name players see is the rules' `name` in a table game or a world, and build refuses a
  `displayName` here. A real-time game must give its name here, as `displayName`.
- Do not write `playerCount`: the rules state it.
- `firstTurnTip` is an optional one-sentence tip for a player's first turn. The
  table page shows it above the board in a player's first game of yours, until
  they dismiss it or make a move, and never to a spectator or in the tutorial.
- `colorPalette` is an optional list of colours a player may choose for their
  seat in a table game's lobby. See [Seat colours](./ui.md#seat-colours).
- `thumbnail` is an optional path to a thumbnail image. Add it only once the
  file exists: `boardsmith validate` fails on a declared asset path that names
  no file.

## Cover art

Three optional fields give the platform the game's cover art. Each is a path
relative to the project root. `boardsmith build` copies the file into the
bundle at the same path, and the platform stores it at publish and makes every
smaller size itself, so supply one file per field at full size:

```json
  "backdrop": "art/backdrop.jpg",
  "logo": "art/logo.png",
  "box": "art/box.png"
```

| Field | Size | Format | Max bytes |
|---|---|---|---|
| `backdrop` | exactly 1500 x 500 | JPEG or WebP | 400 KB (409,600 bytes) |
| `logo` | exactly 1500 x 1500 | PNG with transparency | 1 MB (1,048,576 bytes) |
| `box` | exactly 280 x 280 | PNG with transparency | 1 MB (1,048,576 bytes) |

`boardsmith validate` reads each file's format and size from its header, not
its extension, and fails on art outside this table or on a declared file that
does not exist. A path under `ui/`, `rules/` or `dist/`, or outside the
project, is refused, because the build would replace or move it. A game with
no art still builds and publishes, and the platform shows a placeholder.

## Artwork that lives outside the bundle

A published bundle may load images only from its own files and `data:` URIs. A
game whose artwork lives somewhere else shows no pictures unless it declares
where they come from, with `imageSources`:

```json
  "imageSources": ["https://raw.githubusercontent.com/owner/art/abc123/"]
```

Each entry is an `https://` origin, or an origin and a path prefix ending in a
slash. Prefer the prefix: it opens one folder at one commit, not a whole host.
It covers images only. `boardsmith validate` scans the built bundle for remote
image URLs and fails on any that no entry covers, so a picture that shows on
your machine cannot be blocked once the game is published.

## Sign in

```bash
npx boardsmith login
```

`login` saves a key for one publisher on this computer, so do it once per computer
([Getting started](./getting-started.md#share-it-with-friends) walks through it).
It needs a browser on the same computer. On one with no browser, such as over SSH, make a key at
<https://shufflewick.pub/account/api-keys> and add `--api-key` and the key to one
publish, which saves it.

Each platform has a key of its own. `npx boardsmith login --dev` signs in to a local
ShufflewickPub at http://localhost:3006.

## Share work in progress

```bash
npx boardsmith publish --prod --preview --publisher your-publisher
```

`--preview` builds and validates the game as it is now, committed or not, and
prints a link. Anyone with the link can open the game's page, and nobody
finds it without the link. A preview never replaces the version of a game that is
already public.

What someone can do there without an account depends on the game:

- With a [bot](./bots.md), or if one player can play it, they can play it alone.
- With a [tutorial](./tutorials.md), they can play the tutorial.
- Otherwise they are asked to log in before they can play. For a table or real-time game, start a
  table yourself and send its invite link: anyone who opens that joins with a name and no account.
  A world always needs an account.

`--publisher` names the publisher that owns the game on the platform.
It is saved as `publisher` in `boardsmith.json`, so later publishes leave it out.

## Publish a version

A version for players must first pass `boardsmith verify`, which needs everything committed:

```bash
git add .
git commit -m "Ready to publish"
npx boardsmith verify
```

`verify` runs the tests, the type check, the build and `boardsmith validate`, and checks that a test
plays each of the game's moves ([Testing](./testing.md#boardsmith-verify)). Then publish. Every
publish names its platform, and there is no default:

```bash
npx boardsmith publish --prod --publisher your-publisher
```

- Publish refuses unless `boardsmith verify` passed for the exact commit on a
  clean tree, and it uploads the bundle verify built in `dist/`: the rules the host runs
  (`rules.js`), the page (`index.html`, with your board), the files in `public/`, and
  `boardsmith.json`, which is derived from the rules and your own `boardsmith.json`.
  A [real-time game's](./realtime-games.md#what-a-real-time-upload-contains) has no `rules.js`.
- The platform finds a table game or world by publisher and by the slug of `name` in
  `boardsmith.json`, and numbers each version it publishes (1, 2, 3, ...), so its `package.json`
  needs no version. A real-time game needs a higher `version` in `package.json` for every publish,
  previews included.
- Publish prints the version, the game's address and who can open it. A new game
  is private until you share it, on its page or with `--preview`.
- `--dry-run` shows what would be published without uploading.
- `--dev` in place of `--prod` publishes to a local ShufflewickPub.
