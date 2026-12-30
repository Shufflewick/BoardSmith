## The API

Every player's browser runs the same rules on the same inputs, so they must always work out the same state.

- **`src/rules/index.ts`** exports `realtimeGame`, a `RealtimeGame<State, Input>` from `@boardsmith/engine/realtime`.
- **`seats: { min, max }`** says how many can play. Seats are numbered from 1.
- **`setup({ seats, publicRandom })`** returns the first state, which is plain data.
- **`step(state, { inputs })`** returns the next state, 20 times a second. `inputs.get(seat)` is what that seat sent for the step, if anything. It comes from a player's browser, so ignore anything you do not know.
- **`outcome(state)`** returns null while the game goes on, then `{ winners: [seat] }` or `{ draw: true }`.
- **Whole numbers only** in the state, and no `Math.random`, `Date.now` or timers. `npx boardsmith lint` checks this.
- **`src/ui/index.ts`** gives the page its parts with `defineUi` from `@boardsmith/engine/ui`: `board` draws the state, `controls` lists every control with its label and keys, `input` turns the held controls into a step's input, and `touchControls` draws the controls for a phone. The page puts every control in the Action Panel too.
- **Tests** play a list of steps with `playRealtime(realtimeGame, { seed, seats, steps })` from `@boardsmith/engine/realtime`, and read the state it returns.
- **`tests/browser/smoke.spec.ts`** lists every control. `npx boardsmith smoke` presses each one in two browser pages and checks that both hold the same result.

## A small example

A race: hold Run to move, and the first over the line wins.

<!-- typecheck: game src/rules/index.ts -->
```ts
import type { RealtimeGame } from '@boardsmith/engine/realtime';

const FINISH = 100;

interface Race {
  /** How far each seat has run, seat 1 first. */
  readonly run: readonly number[];
}

export const realtimeGame: RealtimeGame<Race, true> = {
  seats: { min: 2, max: 4 },
  setup: ({ seats }) => ({ run: Array.from({ length: seats }, () => 0) }),
  step: (state, { inputs }) => ({ run: state.run.map((far, index) => (inputs.get(index + 1) === true ? far + 1 : far)) }),
  outcome: (state) => {
    const over = state.run.flatMap((far, index) => (far >= FINISH ? [index + 1] : []));
    return over.length === 0 ? null : { winners: over };
  },
};
```
