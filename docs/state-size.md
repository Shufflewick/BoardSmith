# State size: the tree, and what each action changes

**Who this is for:** anyone designing a game that will run for more than a few
dozen actions, and anyone wondering why a game that plays fine locally is
refused by its host.

---

## The sentence that matters

> **A saved game is the tree once, plus what every retained action changed.**

A saved game is not just the board. It also holds the per-action undo
checkpoints that let undo and time travel restore any point authoritatively
instead of replaying history (replay cannot reproduce selection-step
mutations, so it is not an option; see [agent-control.md](./agent-control.md)).

Only the newest checkpoint holds the whole element tree, and it is the board
itself (#804); its flow state is likewise the game's, stored nowhere else
(#2033). Each older checkpoint holds the elements that differ from the
tree after it, each as its own JSON with its children's ids in place of its
children (#1939), plus its flow position, sequence and RNG state. A move
stores the moved element and the two containers it left and joined; a shuffle
stores every element it reissued. A restore rebuilds the older tree from the
newest and checks it against a fingerprint of the tree it was stored from, so
a saved game that no longer rebuilds is refused rather than restored wrong.

So:

```
saved size  ≈  tree size  +  retained actions  ×  (what one action changes  +  flow and RNG state)  +  history  +  log
```

Before #1939 every checkpoint held a whole tree, and the middle term was
`retained actions × tree size`. Measured on MERC at 7 seats with every
action of its first day and a full fight retained (103 checkpoints of a
60 KB tree), the save went from about 6.5 MB to 561 KB.

What an action changes is what costs now. Every action rewrites the game's
own record, so state kept in game attributes (`this.round`, a big map on the
game object) is stored again after every action that changes any of it, and
an element's whole list of children is stored again when one child moves. A
container of hundreds of elements that loses one each action costs its id
list each time.

A hosted table does not keep every checkpoint. **By default a game keeps
checkpoints only back to the start of the current turn** — the oldest point
any seat's undo can restore, which is later when an action that cannot be
undone happened since — and drops everything older. So the retained actions
are at most the undoable actions in the longest turn plus one, and the saved
size is flat in the length of the game.

`boardsmith dev` keeps every checkpoint (it passes the `fullHistory` host
option), because time travel and rewind read them. Turning debugging on does
not do that by itself: a debug read behind the turn start is refused with the
reason. A game played there grows by what each action changed; that is a
development convenience, not what players' saved games weigh.

Saves written before #1939 hold a whole tree in each checkpoint. This version
refuses to load them, naming why; a table keeps running on the bundle it
was saved with until it is republished.

Hosts cap how large a saved game may be. **The number is the host's to publish,
not this page's to restate** — ShufflewickPub's is
[`docs/GAME-STATE-BUDGET.md`](https://github.com/Shufflewick/ShufflewickPub/blob/main/docs/GAME-STATE-BUDGET.md).
A second copy of a limit is how this page, and nine games' tests, once came to
state a ceiling that had moved by a factor of four.

## Three costs that are invisible until measured

- **The message log grows for the life of the game.** `game.messages` is stored
  once per snapshot (`GameStateSnapshot.messageLog`), so it is not stored
  again by each checkpoint — but nothing caps it, and at roughly 90
  bytes per entry a game that narrates every action accumulates that text
  forever. Measured on an 8-seat game with a 6.5 KB model and three narration
  lines per action: 75 KB of log at 325 actions. The same game before the log
  moved out of the tree was 1671 KB, of which the model was under 8% — the log
  was the snapshot. Those figures predate #1165, which also stores each line's
  finished text with the seats that read it (`readings`): a line every seat
  reads alike grows by its text's length plus about 55 bytes, and each seat
  group that reads a hidden element differently adds one more copy. Measured
  at 8 seats: a plain line with no data went from 63 to 168 bytes, and a
  hidden draw from 146 to 267.

  Read `measureSnapshotSize().messageLogBytes` rather than inferring the log's
  share from the remainder, and note that `projectSnapshotSize` infers the log's
  growth rate from the actions the measured game actually played — a fixture
  that constructs an end-state must pass `messageLogBytes` explicitly instead.

  **Capping it is `game.pruneMessages()`, not a splice.** Each per-action
  checkpoint records the log's ABSOLUTE length at its boundary — entries ever
  written — and the engine counts how many have been evicted, so a restore
  subtracts the one from the other to find that boundary in the log as it now
  stands. One number for the whole game, which matters here of all places: a
  per-entry identity would have made the fix for a size ceiling cost bytes per
  line. Splicing `game.messages` directly is not equivalent — it moves entries
  past a boundary the checkpoint no longer describes.

  `keepLast` counts **per audience** (#1067): each seat, and spectators,
  keeps its own last N lines and is shown no older ones, so what a seat sees
  after the cut is the same whatever private lines other seats got. The log
  then evicts from the front up to the earliest line any audience still keeps,
  so it may hold more than N lines.

  ```typescript
  // At a round boundary, in the game's own upkeep:
  game.pruneMessages({ keepLast: 400 });

  // Or by age, which is still a front eviction:
  game.pruneMessages({ dropWhile: (entry) => (entry.data?.round as number) < currentRound - 2 });
  ```

  Eviction is **front-only**, deliberately. A checkpoint's watermark is a
  position in a chronological log, so removing an entry from the middle moves
  later lines across boundaries recorded before the removal — which is exactly
  the corruption this design exists to prevent. "The most recent N" and
  "everything before round K" are front evictions; "only the interesting lines"
  is not, and there is no way to ask for it.

  **Each seat is told its own offset, never the game's (#903).** A seat
  receives only the lines it may see, so `messagesEvicted` is not its offset:
  it also counts other seats' `messageTo()` lines, and sending it would tell a
  seat how many private lines the others got. Eviction therefore also counts
  by audience, in two more root fields: `messagesEvictedPublic` (lines with no
  audience) and `messagesEvictedTo` (each seat's evicted private lines, a set
  per line so a seat named twice counts once). A seat's offset is the public
  count plus its own entry, plus the lines it may see that the log still holds
  but `keepLast` cut it from (#1067), which is the same rule `messageTo()`
  filtering uses; it reaches the client as `messageOffset` beside `messages`, absent
  while zero, so `messages[i]` is that seat's line `messageOffset + i`. The
  shell's log and its unread badge count by that line number, so a log at its
  cap still shows and counts new lines (the badge never counts more lines than
  the log still holds). Storage is one number plus one per seat
  ever addressed privately, never one per line. Each audience's cut, while it
  is past the log's front, is one more root field, `messagesShownFrom` (an
  absolute position by seat, `0` the spectator). All four are restore only: no
  seat's view carries them. A checkpoint restore (undo, a failed action's
  rollback) takes the live values, as it takes `messagesEvicted` (#803),
  because the restored log is a slice of the live one; a cut past the restored
  log's end is moved back to it, so lines written after the undo are shown. An undo can
  therefore reuse line numbers it took back, which the log treats as a
  different log and the badge as unread.
- **A removed element is still in the saved state.** `remove()` moves an element to
  `game.pile`, and the pile is saved with the game (#655) so a reference to a
  captured piece or a discarded card survives undo and reload. So every
  removed element stays in the tree, like any element on the board. A game
  that creates elements as it goes (a token per action, a card drawn from an
  endless supply) and removes them later still pays for them for the rest of
  the game, and the pile's id list grows by one each time; reuse a fixed set
  of elements instead, putting them back into a supply space when they leave
  play.
- **Named-key objects cost about 6× positional arrays.** `{beastLore: 3, …}` is
  137 bytes where `[3, …]` is 23, in the tree and again in every checkpoint
  whose action changed that element.

One smaller cost is fixed by the engine: **a shuffled or hidden element carries
one more number.** `shuffle()` gives every element in the shuffled space a
fresh `placeholderToken` (about 30 bytes of JSON each), and so does a move of
a card into, out of or within a place some seat cannot see into, for every
element in each such pile the move touches, what the cards hold included, so
the placeholder ids seats know those cards by are reissued (#715). A 52-card deck shuffled once adds about
1.5 KB to the tree. Reissuing again replaces the numbers rather than adding to
them, so the bytes are bounded by the number of cards, not by moves.

Each reissued card also spends one value of the creation counter, the budget
element ids come from (2^32 for a table, 2^48 for a world, #482). A move
spends at most the number of elements in the piles it touches, counting what
the cards hold: a draw from a 52-card deck into a hidden hand of 7 spends 58,
or twice that when every card carries one marker. A long game of 10,000 such
moves between piles of at most 100 elements spends under 2 million, a
twentieth of a percent of a table's budget, and a table would need some 40
million moves between 52-element piles to spend it all. A world's budget is
65,000 times larger.

## Packed bulk data: use a typed array

For genuinely bulk data — a terrain map, a fog-of-war mask, a visited-sector
bitmap — store a **typed array** (`Uint8Array` and friends). The engine encodes
it as base64, which is 4 characters per 3 bytes, and restores it as its exact
type:

```ts
class MyGame extends Game {
  terrain = new Uint8Array(4096);   // ~5.5 KB serialized
}
```

The same 4096 values as a `number[]` cost 2–4× that, and as a named-key object
far more again. A 256-sector visited bitmap is 32 bytes of `Uint8Array`, or 44
base64 characters in the snapshot.

Two things the engine will not let you do silently:

- A **bare `ArrayBuffer` or `DataView`** in state throws at serialization time.
  Neither has a serializable form; store a typed array over the buffer instead.
- A typed array is encoded **little-endian regardless of host**, so a snapshot
  written by the executor, the dev host and the browser is byte-identical.

## Retention: what is kept, and `checkpoints`

Most games declare nothing. The default keeps the current turn's checkpoints,
which is exactly what undo needs: undo restores the checkpoint at the start of
the acting seat's turn, and nothing older is ever restored by a player. In a
simultaneous step undo restores the start of the asking seat's last run of
actions, which is never before the step's start, and the window keeps from the
step's start.

Undo never crosses an action marked `.notUndoable()`, or an
`execute({ irreversible: true })` step, so once one happens part way through a
turn or step, the window starts just after it: the checkpoints before it are
ones no seat can restore. A step made only of not-undoable actions (a
deployment of hundreds of placements, say) therefore keeps one checkpoint, not
one per action. A `fullHistory` host keeps them all as before.

The remaining growth is the action history, which is bytes per action rather
than a tree per action, and the message log. A game can bound the history too:
see [Bounding the action history](#bounding-the-action-history).

Two settings on the game definition change how many checkpoints are kept:

```ts
export const gameDefinition = {
  gameClass: MyGame,
  gameType: 'my-game',
  minPlayers: 2,
  maxPlayers: 8,
  checkpoints: { max: 20 },
};
```

`max` is a hard cap: never more than 20 checkpoints, whatever the turn. To turn
checkpointing off entirely — no undo, no debug time-travel:

```ts
checkpoints: { enabled: false }
```

### Choosing `max`

**You usually do not need it.** Do not derive one from your game's turn length
to bound the saved size: the default already keeps exactly the current turn.
Reach for `max` only when a single turn can run long enough that the turn alone
threatens the host's budget — a turn of hundreds of actions that each change
much of the tree — and you would rather give up undo to the start of such a
turn than make each action change less. An undo that reaches past the retained window is refused with
a message naming the policy:

```
Cannot undo to the start of this turn: action 4 is older than this game's
retained undo window (it keeps 3 checkpoint(s), back to action 6). Raise or
remove `checkpoints: { max }` on the game definition to reach further back.
```

Refused, not approximated. A bounded window trades undo depth for size, and the
trade is stated rather than silently taken.

The player is never offered an undo the window (or `enabled: false`) will
refuse. A seat's `canUndo` comes from the same decision the undo itself takes
(`decideUndo` in `src/session/utils.ts`), so the Undo button and the "Undo last
action" menu item are off whenever the checkpoint the undo needs is missing.
Every state a seat is sent is built after the checkpoint for the op that
produced it is recorded, including the state returned to the seat that just
made a pick, so `canUndo` reads the window as the op left it, not as it was one
step earlier (#385).

### Bounding the action history

By default the snapshot keeps every action in `actionHistory`, so a step in
which a seat may repeat a move without limit (move or turn a piece until it
checks in, say) grows the saved game by one entry per move, with no bound. To
keep only the history undo reads, set:

```ts
checkpoints: { actionHistory: 'undo' }
```

On a hosted table the history then starts at the entry just before the
oldest point any seat's undo may restore, the same point the checkpoint window
starts at, and the earlier entries are dropped. That entry is kept because it
is what blocks undo there, and an undo it refuses names it. A step made only
of `.notUndoable()` moves keeps one entry, however many moves are made, so the
saved game stays a fixed size.

- **Restore.** The latest state restores exactly. A snapshot is restored
  whole, and the history is never replayed to rebuild it.
- **Undo.** Unchanged. Every entry undo reads is kept, so the same undo is
  offered and refused, with the same words, as with the whole history: a
  refusal names what set the limit, the not-undoable action just below it or
  else the irreversible step, and that entry is always kept.
- **Action indices.** Unchanged. `snapshot.actionHistoryBase` says how many
  entries were dropped, so entry `i` is action `actionHistoryBase + i`.
  `runner.actionCount` counts the dropped ones too. The checkpoint window,
  `executeBarrierIndex`, the debug ops and the session host's arrival times
  all number actions this way.
- **Session host.** It keeps arrival times only for the kept entries, so its
  memory is bounded as well.
- **Debug History tab.** It lists only the kept actions, numbered by their
  place in the game, and its header says how many earlier ones were not kept.
- **Replay.** `GameRunner.replay` refuses a history that does not start at
  action 0, and names this setting. It needs every action from the start.
- **`boardsmith dev`** keeps full history, so it keeps every action anyway,
  and time travel and replay work there as usual.

`projectSnapshotSize` holds the history term flat for a snapshot that has
dropped entries, at the size it measured. That assumes the measurement is
typical: measure where the kept history is longest (late in the longest turn
or step) for an upper bound.

## Measuring your own game

Do not infer. Assert it in CI, against the budget your host publishes:

```ts
// createTestGame, measureSnapshotSize and assertStateBudget come from 'boardsmith/testing'

it('fits the host state budget for a full game', () => {
  const game = createTestGame(MyGame, { playerCount: 8 });

  // Play a representative game to its end: full board, hands dealt, log
  // populated. Check after every action, as a host snapshots: the largest
  // saved state is usually mid-turn, not at the end.
  while (!game.isComplete()) {
    game.doAction(seat, 'play', args);
    assertStateBudget(measureSnapshotSize(game.runner.getSnapshot()), hostBudgetBytes);
  }
});
```

`hostBudgetBytes` is read from where your host publishes it, never typed into
the test. `assertStateBudget` takes it as a required argument for that reason,
and its failure names the measured size, the budget, and where the bytes went.

`measureSnapshotSize` splits a snapshot into the tree, what the checkpoints add
beyond it, action history and message log, and reports `bytesPerCheckpoint`,
what one retained action adds.
`projectSnapshotSize` extrapolates to a longer game from a measurement taken at
any point. With no options it projects full history (what `boardsmith dev`
keeps); pass `{ maxCheckpoints }` with your longest turn plus one, or your
`max`, to project what a hosted table keeps.

## What happens if you ignore all this

On ShufflewickPub, the move that would cross the budget is refused before it is
saved, with a message naming the size breakdown and the checkpoint count, and
the game stays exactly where it was. Undo still works above the limit, so a
session can be brought back under.

That guardrail exists because the alternative — which is what happened — was a
session saved into a state too large to act on and too large to shrink, where
every subsequent action failed.
