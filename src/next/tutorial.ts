import { begin, key, play, setUp, type GameRules, type Played, type Submission, type Tutorial } from './moves.js';
import { pure } from './pure.js';
import type { Views } from './schema.js';
import type { State } from './state.js';
import type { Told } from './events.js';

// One seed for every tutorial, so its draws come out the same each time it is played.
const TUTORIAL_SEED = 'tutorial';

export function tutorialOf<T>(game: GameRules<T>): Tutorial<T, Record<string, unknown>> {
  if (game.tutorial === undefined) throw new Error(`${game.name} has no tutorial. Give its rules.game a tutorial to play one.`);
  return game.tutorial as Tutorial<T, Record<string, unknown>>;
}

/** Start a game's tutorial: the fewest seats the game takes, from the tutorial's own position when it has one, then `after`. */
export function startTutorial<T, E>(game: GameRules<T, Views, unknown, unknown, E>): { readonly state: State<T> } & Told<E> {
  const tutorial = tutorialOf(game as GameRules<T>);
  return pure('The tutorial setup', () => begin(game, setUp({ ...game, setup: tutorial.setup ?? game.setup }, { seed: TUTORIAL_SEED, seats: game.players.min })));
}

/** Make the learner's move once `done` steps of the tutorial are made: refused, with the step's text, unless it is the move and picks the next step names. */
export function followTutorial<T, E>(game: GameRules<T, Views, unknown, unknown, E>, state: State<T>, done: number, submission: Submission): Played<T, E> {
  const tutorial = tutorialOf(game as GameRules<T>);
  const step = tutorial.steps[done];
  if (step === undefined) return { ok: false, reason: 'The tutorial is over.' };
  if (submission.seat !== tutorial.learner) return { ok: false, reason: `In this tutorial, seat ${tutorial.learner} plays.` };
  const named = Object.entries((step.picks ?? {}) as Record<string, unknown>);
  if (submission.move !== step.move || named.some(([pick, value]) => key(submission.picks[pick]) !== key(value))) return { ok: false, reason: step.text };
  return play(game, state, submission);
}
