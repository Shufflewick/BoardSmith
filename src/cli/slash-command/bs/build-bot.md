---
name: bs-build-bot
description: Give a BoardSmith game its bot opponent by writing and testing the `fill` and `score` functions BoardSmith's own search plays with. Use as a late sketch chunk, after game end and scoring are built, since `score` must rate real finished games.
---

# BoardSmith Bot Instructions

A game's bot is the `bot: { fill, score }` field of `rules.game` in `src/rules/index.ts`, with
an optional `candidates` when the search needs pointing at the moves worth trying, an optional
`moveKey` when a seat's moves name pieces `fill` made up, and an optional `levels` when the search
is too slow. You do not write the bot's play. BoardSmith searches the
game's own moves (a Monte Carlo tree search at three levels, `easy`, `medium` and `hard`), so a bot never makes an illegal move and a rule change
needs no bot change. Your job is two functions and the tests that prove them:

- **`fill(view, tools)`** turns what the bot's seat can see into a whole game state, guessing only
  what it cannot see.
- **`score(state, seat)`** rates a position for a seat, from 0 (lost) to 1 (won).

Read `node_modules/@boardsmith/engine/docs/bots.md` in full before writing anything, and
`node_modules/@boardsmith/engine/docs/rules.md` and `node_modules/@boardsmith/engine/docs/testing.md` for the rules
and the test kit. `node_modules/@boardsmith/engine/docs/project.md` says how a project is laid out.

## How to Talk to the Designer

Everything the designer reads follows `${CLAUDE_SKILL_DIR}/../bs-shared/reporting.md`. In short:
lead with what they need to do, or say plainly that there's nothing; describe the opponent in terms
of how it plays ("it now prefers holding the centre and won't trade pieces when behind"), not in
terms of `fill`, `score`, search, or levels; keep internal ids, file paths, and step names out
of the body; never narrate bookkeeping. A test's result is worth reporting only as what it tells
the designer about the opponent ("it beat a player making random moves in 9 games of 10").

## Model Routing

Which role does each piece of work, when review may start, and what happens when a step fails:
`${CLAUDE_SKILL_DIR}/../bs-shared/routing.md`, the one authority.
When the designer's session writes directly and when it delegates: `${CLAUDE_SKILL_DIR}/../bs-shared/routing.md`
"When to Delegate and When to Write Directly".
On entry, run `npx --no-install boardsmith-pipeline agents-check` before this skill dispatches anything,
and stop if it refuses (`${CLAUDE_SKILL_DIR}/../bs-shared/routing.md` "Before the First Dispatch").

Under `bs-build-game` this skill is dispatched as the `judgement` role's agent for the
bot-opponent chunk, whose slug is the work package, and it ends with the same verify and review
gates as any chunk.

## When to Run This (Late Sketch Chunk)

Never for a real-time game (`boardsmith.json` `backend` is `"realtime"`): it has no moves for a
bot to choose between, and `realtime.md` "Bot" says it gets no bot-opponent chunk. Never for a persistent world: a
world cannot have a bot. A solo game needs none: its one seat is the player's. In each case stop
and say so.

`bs-build-bot` runs as a **late** sketch chunk in a `bs-ingest-rules` + `bs-build-chunk`
project: after the game-end and scoring chunk is built and verified, because `score` must say who
won a finished game, and the search plays toward those finished games. A bot written before the
game can end has nothing to play toward.

Under a `bs-build-game` run this skill is not typed by the designer at all: the run dispatches it
as the bot-opponent chunk's pipeline (`${CLAUDE_SKILL_DIR}/../bs-shared/orchestrate/chunk-dispatch.md`).

## Typed by the Designer

Building and testing the bot is a whole-chunk job dispatched to a fresh subagent
(`${CLAUDE_SKILL_DIR}/../bs-shared/routing.md` "When to Delegate and When to Write Directly"). So
when the designer typed `bs-build-bot`, this session runs Phase 1's checks and asks the designer
what this file asks them
(Phase 1's existing-bot question, Phase 3, and Phase 7's positions), and dispatches the writing to
the `judgement` role's agent in orchestrated mode: Phases 4 to 6, and each fix Phase 7's answers
call for. Its brief is `orchestrate/chunk-dispatch.md`'s, with the resolved absolute path of this
file and the designer's answers quoted verbatim; the work package is the sketch's bot-opponent
chunk's slug, or `build-bot` when the sketch has none. Relay each return's `designerSummary`.

## Orchestrated Mode (dispatched, not typed)

A brief that says **"You are running in orchestrated mode"** means there is no designer on the other
end of this context, and the rules of that mode are absolute: **never ask a question, never wait for
approval, and never assume approval was given.** Anything that would be put to the designer —
a question about how the opponent should play, a position where they expect a particular move, an
approval of the finished opponent — stops the work and comes back in the report's
`gate`/`questions` fields instead (`orchestrate/chunk-dispatch.md` "The Return Shape"). Build what
the brief's answered-questions digest already settles, then return; the orchestrator asks, records
the answer in the game's question ledger, and re-dispatches with it. Final message = the report,
nothing else.

## The Bot: `fill` and `score`

Both live in `bot` on `rules.game`, so the view `fill` is handed and the state `score` reads are
typed from the schema. When either grows long, move its working parts into plain functions in a
module beside `src/rules/index.ts` (such as `src/rules/bot.ts`) that take the state type
(`StateOf<typeof schema>`) or the plain parts of the view they need, and call them from the `bot`
field. There is nothing else to register.

**`fill(view, { seat, seats, random, newId })`** is handed exactly what the bot's seat is sent:

- Keep everything in the view as it is and guess only what the seat cannot see. The search
  checks this and throws "...'s bot filled in seat N's view as a state the seat would see
  differently." when the filled state would show the seat anything else.
- A hidden zone arrives as `{ hidden: true, count }`; another seat's part of a
  `perSeat(..., { see: 'owner' })` field arrives under `others`, and the seat's own under `mine`.
  Put that many plausible pieces there, with ids from `newId`. A move that names such a piece
  (playing a card from another seat's hand) then needs `moveKey`: `(state, seat, move)` returning
  what makes it the same move on every pass, such as the card's rank, or the search never looks
  past it. Read bots.md "Revisit moves that name hidden pieces".
- Guess what could be true: a card the seat has seen is never dealt again. `fill` runs again on
  every pass of the search with fresh random numbers, so the bot plays against many guesses.
- Draw only from the `random` it is handed, never `Math.random`, so the same request always gives
  the same move.
- When the game hides nothing, `fill: (view) => view`.

**`score(state, seat)`** returns a number from 0 to 1; anything outside throws.

- At a finished game, return the result: 1 won, 0 lost, 0.5 a draw. Read it from the field the
  rules record the outcome in.
- Before the end, return your best estimate of how the seat stands. Playouts stop after a fixed
  number of moves with a choice (6, 10 or 16 by level, unless `levels` sets them), so most positions `score` sees are unfinished, and the
  closer its estimate, the stronger the bot.
- Rate every seat the same way: the search scores every seat with it and lets each play for
  itself. In a cooperative game (`"cooperative": true`) every seat's score is the party's, the same
  number for each.
- Keep it cheap: it runs at the end of every playout, up to 1500 times a move at `hard` (or as many passes as `levels` sets).

**What the search tries**: every option of a `choose`, up to 30 combinations of a `chooseMany` spread across its sizes and options,
up to 30 values of a `number` counting up from `min`, and one string for a `text`. A `number`
range wider than 30 is searched only at its low end, and a bot cannot write meaningful text. It
leaves out `optional` moves, for every seat, unless a seat can make no other move. Never reshape
the game's moves to suit the bot.

**`candidates(state, seat)`** is for a move the search cannot cover that way: a `chooseMany` or
`number` past 30, more options than the level's passes can try several times each (150 at `easy`, unless `levels`
sets fewer; a wide board), or an `optional` move worth making, minus repeats that change nothing. It returns
the moves worth searching for the seat, pruned and most promising first, each
`{ move: 'name' as const, picks: { ... } }` with every pick. The search then tries only those, in
that order, for every seat with a move, in playouts too, and checks each against the move's rules
when it plays it. Keep the list to a few dozen, and order it by a cheap judgement of the position,
not by running the search yourself. Read bots.md "Point the search at the moves worth trying".
Leave it out when the search already tries every move; a bot meant to write text is a BoardSmith
gap to report.

**`levels`** is for a game where a move at a level takes too long. It sets, for any of `easy`,
`medium` and `hard`, the search's passes and the most moves with a choice a playout makes, as whole numbers of at
least 1: `levels: { medium: { iterations: 200, depth: 6 } }`. A level it leaves out keeps
BoardSmith's numbers. Leave it out unless the designer finds the bot too slow, and lower it only
as far as that needs: passes well under a few per move leave each move barely tried. Read bots.md "Levels".

---

## Phase 1: Project Validation

1. **Check for `boardsmith.json` and `src/rules/index.ts`**:
   - If either is missing: "This doesn't appear to be a BoardSmith game project. Run from a
     directory containing boardsmith.json."
2. **Check the backend** against "When to Run This" above.
3. **Check for an existing bot**: look for `bot:` in the `rules.game` call in
   `src/rules/index.ts`.
   - If there is one: "This game already has a bot. Should I improve it, or start fresh?"

---

## Phase 2: Read the Rules

Read `src/rules/index.ts` and every module it imports:

- **The schema.** Each field's `see` says who sees it. A field some seat cannot see is what `fill`
  must guess; list them all.
- **How the game ends.** Find where the rules call `end`, and the fields that say who won there:
  `score` reads the state, not what `end` was given. If no field says who won, stop and return a
  question: the game-end chunk must record it, and the bot cannot invent it.
- **The moves and their picks**, against "What the search tries" above.
- **The tests under `tests/`**, for the positions they already build and the type the rules export
  for the state.

---

## Phase 3: What "Ahead" Means

`score`'s estimate is the designer's sense of who is winning. Identify the game type, then ask the
designer how they judge a game in progress, in their terms.

| Game Type | Examples | What `score` usually measures |
|-----------|----------|-------------------------------|
| **Connection** | Hex, TwixT, Y | How much shorter the seat's path to its goal is than the others' |
| **Capture** | Chess, Checkers, Go | Material, weighted by piece value |
| **Racing** | Backgammon, Parcheesi | Progress toward the goal, relative to the others |
| **Collection** | Go Fish, Rummy | Sets completed and cards still needed |
| **Territory** | Go, Othello | Area held and influence |
| **Points** | Most card and tile games | The points lead, and points still reachable |

Ask, by type:

- **Every game:** "Looking at a game halfway through, how do you tell who is winning?"
- **Connection:** "How do you measure how close a player is to connecting?"
- **Capture:** "Which pieces are worth most, and roughly how much more?"
- **Racing:** "How do you measure progress, and can a player be sent back?"
- **Collection:** "How close to a set is worth something, and can others block it?"
- **Territory:** "How do you count territory before the game ends?"

When the game hides information, also ask: "What can a player reasonably work out about what they
can't see?" (cards already played are not in any hand; a player who passed on red holds no red).
The answer is what `fill` keeps its guesses consistent with.

Ask, too, for one or two positions where the designer expects a particular move ("with two in a row
and the third square open, it takes the third square"). Each becomes a test in Phase 4.

---

## Phase 4: Write the Tests First

Write `tests/bot.test.ts` before the bot. Every test asks for moves with `searchMove` and builds the
view it is handed with `viewOf`, exactly as the platform does. Until `bot` exists, `searchMove`
answers `{ ok: false, reason }` naming the missing bot: that is each test's first failure, and the
reason to see before writing Phase 5.

Use these helpers, filling in the game's own state type and seat count. They play through the
host calls from `@boardsmith/engine/stepped`, so any seat order, including seats moving at once, works.

```ts
import { describe, expect, it } from 'vitest';
import { awaited, nextPick, offers, play, searchMove, start, viewOf, type BotLevel, type Json, type State } from '@boardsmith/engine/stepped';
import { table } from '@boardsmith/engine/stepped/testing';
import { game, type GameData } from '../src/rules/index.js';

const SEATS = 2;

// The first seat the table waits on, as the platform asks its bot (a seat with only optional moves open is not), or null when there is none.
function due(state: State<GameData>): number | null {
  const open = Object.entries(offers(game, state)).find(([, offer]) => awaited(offer));
  return open ? Number(open[0]) : null;
}

function botMove(state: State<GameData>, seat: number, seed: string, level: BotLevel) {
  const answer = searchMove(game, { view: viewOf(game.schema, state, seat), seats: SEATS, seat, seed, level });
  if (!answer.ok) throw new Error(answer.reason);
  return answer;
}

// A seeded draw in [0, 1), so a random player plays the same game for the same seed.
function draws(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomMove(state: State<GameData>, seat: number, draw: () => number) {
  const open = offers(game, state)[seat]!.moves.filter((offer) => offer.available);
  const move = open[Math.floor(draw() * open.length)]!.move;
  const picks: Record<string, Json> = {};
  for (;;) {
    const asked = nextPick(game, state, { seat, move, picks });
    if (!asked.ok) throw new Error(asked.reason);
    if (asked.next === null) return { move, picks };
    if (asked.next.kind !== 'choose') throw new Error(`randomMove picks choose options only, not ${asked.next.kind}.`);
    picks[asked.next.name] = asked.next.options[Math.floor(draw() * asked.next.options.length)]!;
  }
}

function playOut(state: State<GameData>, seat: number, chosen: { move: string; picks: Readonly<Record<string, Json>> }): State<GameData> {
  const played = play(game, state, { seat, move: chosen.move, picks: chosen.picks, step: state.steps[seat]! });
  if (!played.ok) throw new Error(played.reason);
  return played.state;
}
```

`GameData` is the state type `src/rules/index.ts` exports (`export type GameData = StateOf<typeof
schema>`, under the game's own name); export it if the rules do not yet. Then write these tests:

1. **The bot plays a whole game against itself.** From `start(game, { seed, seats })`, ask
   `botMove` for whichever seat is `due` until none is, at `easy`, a fresh seed per move; expect
   the game's own end (its outcome field is set).
2. **`fill` agrees with every seat's view.** Play a seeded game, with `randomMove` when every pick
   is a `choose` and with `botMove` at `easy` (a fresh seed per move) when any is not, and at every
   position call `searchMove` for every seat, not only the one to move; when it answers
   `{ ok: false }`, expect the reason `Seat N has no move to make now.` and nothing else. The
   search checks the filled state against the view before anything else, so a `fill` that changes
   what a seat sees throws here. Skip this test only when `fill` is `(view) => view`.
3. **The bot finds the clearly best move.** Start `table(game, { seats, data })` at a position,
   written as a literal typed against the state, where one move is plainly best: a winning move,
   a block, a capture. Expect `botMove(played.state, seat, seed, 'easy')` to have that move's
   `move` and `picks` together (`toMatchObject({ move, picks })`): two moves with no picks share
   `{}`. Add one test per position the designer named in Phase 3.
4. **The bot beats a random player.** Over 10 seeded games (seed `match ${n}`, draws `draws(n)`),
   seat 1 plays `botMove` at `easy` and every other seat plays `randomMove`; expect the bot to win
   more than half, judged from the game's own outcome field. Write it only when every pick is a
   `choose` and the whole test runs in a few seconds; otherwise leave it out and say why in the
   report.

The tests are deterministic: every move comes from a seed, so a failure repeats. Never loosen an
expectation to make a test pass; fix `fill` or `score`.

---

## Phase 5: Write `fill` and `score`

Add `bot: { fill, score }` to `rules.game`, following "The Bot: `fill` and `score`" above and the
example game in `node_modules/@boardsmith/engine/docs/bots.md`.

**Gradients, not verdicts.** Before the end, `score` returns a gradient, never only 0 or 1. Here
`points`, `outcome`, `others` and `MAX_LEAD` stand for the game's own fields and helpers:

```ts
score: (state, seat) => {
  const lead = state.points[seat]! - Math.max(...others(state, seat).map((other) => state.points[other]!));
  if (state.outcome !== null) return state.outcome.winners.includes(seat) ? 1 : state.outcome.winners.length === 0 ? 0.5 : 0;
  return Math.max(0, Math.min(1, 0.5 + lead / (2 * MAX_LEAD)));
},
```

- Clamp the estimate into 0..1, scaled by the largest lead the game can reach.
- A distance can be `Infinity` (a path that is blocked): both blocked is 0.5, only the seat's is
  near 0, only the other's is near 1.
- Weigh a threat steeply as it nears: a rival one step from winning matters far more than one ten
  steps away, so square the closeness rather than counting it straight.

Run the tests after each change; they turn green one by one.

---

## Phase 6: Validation

1. `npx boardsmith typecheck`: fix every error. Never plain `tsc`: it cannot read `.vue` files.
2. `npx boardsmith test` with no file patterns, so the engine's own checks run too: random games,
   hidden information and recordings, after the bot tests.
3. Commit, then `npx boardsmith verify --chunk <slug>`, which runs the chunk's tests and the type check.

Put the bot tests' results in the report: which positions the bot solved, and its record against
the random player.

---

## Phase 7: The Designer's Playtest and Positions

The designer judges the bot by playing it:

1. Report how the bot plays, in the designer's terms: what it did in each position test and its
   record against a random player.
2. Have the designer play the bot. In a two-seat game, give the command
   `npx boardsmith dev --bot 2`: seat 1's tab is theirs, and the bot plays seat 2 at `medium` as
   soon as it has a move, which shows in the bar's move list. For more seats, name every seat but
   theirs (`--bot 2,3`). Ask them to try the simple, obvious plans a person tries against a
   computer (straight lines, direct attacks, racing to an early lead), and to press **Save as
   test** at any position where the bot did something a good player would not.
3. Ask the designer for the moves a good player would make where the bot did not, in those saved
   positions or any other. Each answer becomes a Phase 4 position test.
4. When the bot misses one at `easy`: improve `score` (a closer estimate of who is ahead) or `fill`
   (better guesses about what is hidden). Never special-case the position or the move.

---

## Game-Type Guidance

### Connection Games (Hex, TwixT, Y)

- Shortest path to the goal (Dijkstra over empty and own cells), for the seat and its rival.
- `score`: the difference of the two path lengths, scaled by the board size; near 1 when the rival
  is blocked, near 0 when the seat is.

### Capture Games (Chess, Checkers)

- Material by piece value, then mobility (moves available) as a smaller term.
- `score`: the material balance scaled by the starting material.

### Racing Games (Backgammon, Parcheesi)

- Distance left to the goal for each seat, plus pieces at risk of being sent back.
- `score`: the lead in distance left, scaled by the track length.

### Collection Games (Go Fish, Rummy)

- Sets completed, then cards still needed for the nearest set.
- `fill` matters most here: deal unseen cards only into places the seat cannot see, never cards it
  has seen played.

### Territory Games (Go, Othello)

- Area held, then cells each seat could still claim.
- `score`: the area lead scaled by the board's size.

---

## Critical Rules

1. **Tests first**: each bot test fails on the missing bot before `bot` is written.
2. **`fill` keeps the view**: guess only what the seat cannot see; `searchMove` throws otherwise.
3. **The handed `random` and `newId`**: never `Math.random`, in `fill` or anywhere in the rules.
4. **`score` in 0..1**: the result at a finished game, a gradient before it, clamped.
5. **Seats are numbered from 1**: in a two-seat game, 1 and 2.
6. **The search is BoardSmith's**: `candidates` may prune and order what it tries, but write no
   move choice of your own and reshape no move for it.
7. **`npx boardsmith typecheck`**, never plain `tsc`.
8. **The designer plays the bot** with `npx boardsmith dev --bot <seats>`, and what they find becomes
   position tests.
