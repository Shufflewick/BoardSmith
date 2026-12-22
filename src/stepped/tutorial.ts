import { begin, definitionOf, ended, key, nextPick, offers, play, setUp, type GameRules, type Lesson, type LessonOutcome, type Move, type PickOffer, type Played, type SeatOffers, type Submission, type Tutorial, type TutorialStep } from './moves.js';
import { searchMove } from './bot.js';
import { addressedTo, type Addressed } from './events.js';
import { due, runWork } from './platform.js';
import { pure } from './pure.js';
import type { Views } from './schema.js';
import type { Json, State } from './state.js';
import { view, viewOf } from './views.js';

// One seed for every lesson, so its draws come out the same each time it is played.
const TUTORIAL_SEED = 'tutorial';

// Bot moves in a row with no learner move between, after which a lesson stops, as dev stops its bots: a bot seat that always has a move would otherwise play forever.
const BOT_RUN = 50;

const COMPLETE: LessonOutcome = { passed: 'Lesson complete.' };
const UNDECIDED: LessonOutcome = { failed: 'The game ended before the lesson’s goal was reached.' };

type AnyLesson = Lesson<unknown, Record<string, unknown>>;
type Step = TutorialStep<Record<string, unknown>>;

export function tutorialOf<T>(game: GameRules<T>): Tutorial<T, Record<string, unknown>> {
  if (game.tutorial === undefined) throw new Error(`${game.name} has no tutorial. Give its rules.game a tutorial to play one.`);
  return game.tutorial as Tutorial<T, Record<string, unknown>>;
}

const listed = (items: readonly string[]): string => (items.length === 1 ? items[0]! : `${items.slice(0, -1).join(', ')} and ${items.at(-1)!}`);

export function lessonOf<T>(game: GameRules<T>, id: string): AnyLesson {
  const { lessons } = tutorialOf(game);
  const lesson = lessons.find((one) => one.id === id);
  if (lesson === undefined) throw new Error(`${game.name}’s tutorial has no lesson "${id}". Its lessons are ${listed(lessons.map((one) => one.id))}.`);
  return lesson as AnyLesson;
}

// A pick of several is a set, as the move takes it: the same options in any order are the same pick.
const sameSet = (a: unknown, b: unknown): boolean => Array.isArray(a) && Array.isArray(b) && key(a.map(key).sort()) === key(b.map(key).sort());

// Refused, with the step's text, unless the submission is the move and picks the step names.
function follow<T, E>(game: GameRules<T, Views, unknown, unknown, E>, state: State<T>, step: Step, submission: Submission): Played<T, E> {
  if (submission.move !== step.move) return { ok: false, reason: step.text };
  const { stages } = definitionOf(game.moves[step.move] as Move<unknown>);
  const differs = ([pick, value]: [string, unknown]) => {
    const made = submission.picks[pick];
    return stages.find(({ name }) => name === pick)?.kind === 'chooseMany' ? !sameSet(made, value) : key(made) !== key(value);
  };
  if (Object.entries((step.picks ?? {}) as Record<string, unknown>).some(differs)) return { ok: false, reason: step.text };
  return play(game, state, submission);
}

/** What the learner's page shows of a lesson now. */
export interface LessonShown {
  readonly title: string;
  readonly view: { readonly data: Json; readonly derived: Json; readonly offers?: SeatOffers; readonly canUndo?: boolean };
  readonly log: readonly string[];
  /** The step to make, the goal to reach, or once the lesson is over how it went. */
  readonly text: string;
  /** How far through the lesson's steps the learner is; null once they are made, or for a lesson with none. */
  readonly progress: { readonly done: number; readonly steps: number } | null;
  readonly outcome: LessonOutcome | null;
}

interface Position<T, E> {
  readonly state: State<T>;
  readonly log: readonly Addressed<string>[];
  // How many of the lesson's steps are made.
  readonly done: number;
  // What was made since the learner's last view emitted.
  readonly events: readonly Addressed<E>[];
}

type Picks = Submission['picks'];
type Answer<X = {}> = ({ readonly ok: true } & X) | { readonly ok: false; readonly reason: string };

/**
 * One run of a lesson, from its start: the learner's moves, each followed by what the host owes the
 * lesson (the work the game waits on, the other seats' steps, the bot's moves) until the learner is to
 * act again or the lesson is over. The board and the steps made are kept together, so a learner can
 * never skip or repeat a step. Retrying a lesson is a new run.
 */
export function createLesson<T, E>(game: GameRules<T, Views, unknown, unknown, E>, id: string) {
  const rules = game as GameRules<T>;
  const { learner } = tutorialOf(rules);
  const lesson = lessonOf(rules, id);
  const steps: readonly Step[] = lesson.steps ?? [];

  const outcomeOf = (at: Position<T, E>): LessonOutcome | null => {
    if (at.done < steps.length) return null;
    const { goal } = lesson;
    if (goal === undefined) return COMPLETE;
    return pure(`The goal of the lesson "${id}"`, () => goal.outcome(at.state.data)) ?? (ended(rules, at.state) ? UNDECIDED : null);
  };

  const made = (at: Position<T, E>, played: Played<T, E>, what: string, scripted: boolean): Position<T, E> => {
    if (!played.ok) throw new Error(`${what} cannot be made: ${played.reason}`);
    return { state: played.state, log: [...at.log, ...played.log], done: at.done + (scripted ? 1 : 0), events: [...at.events, ...played.events] };
  };

  let botRun = 0;

  // The move of the first seat the bot finds one for; null when no other seat can move, or the bot finds none, so the learner is to act.
  const botMove = (at: Position<T, E>): Position<T, E> | null => {
    const seatOffers = offers(game, at.state);
    const seats = Object.keys(seatOffers).map(Number).filter((one) => one !== learner && seatOffers[one]!.moves.some((offer) => offer.available));
    if (seats.length === 0) return null;
    if (lesson.bot === undefined) throw new Error(`${game.name}’s lesson "${id}" leaves seat ${seats[0]} a move to make, but no bot plays it. Give the lesson a bot, or script the move as a step.`);
    for (const seat of seats) {
      const step = at.state.steps[seat]!;
      const answer = searchMove(rules, { view: viewOf(game.schema, at.state as State<unknown>, seat), seats: Object.keys(seatOffers).length, seat, seed: `${TUTORIAL_SEED}:${id}:${seat}:${step}`, level: lesson.bot });
      if (!answer.ok) continue;
      botRun += 1;
      if (botRun > BOT_RUN) throw new Error(`The bot made ${BOT_RUN} moves in a row in ${game.name}’s lesson "${id}" with no move of the learner’s between, so the lesson stopped. End the lesson’s goal sooner, or leave the bot seats fewer moves.`);
      return made(at, play(game, at.state, { seat, move: answer.move, picks: answer.picks, step }), `The bot’s move ${answer.move} for seat ${seat} in the lesson "${id}"`, false);
    }
    return null;
  };

  // One thing the host owes the lesson, or null when the learner is to act or the lesson is over.
  const owed = (at: Position<T, E>): Position<T, E> | null => {
    if (outcomeOf(at) !== null) return null;
    const work = due(rules, at.state).work;
    if (work !== null) return made(at, runWork(game, at.state, work.name), `The work "${work.name}" in the lesson "${id}"`, false);
    const step = steps[at.done];
    if (step === undefined) return botMove(at);
    if (step.seat === undefined || step.seat === learner) return null;
    const { seat, move, picks = {}, text } = step;
    return made(at, follow(game, at.state, step, { seat, move, picks: picks as Picks, step: at.state.steps[seat] ?? 0 }), `Step ${at.done + 1} of the lesson "${id}" ("${text}"), seat ${seat}’s,`, true);
  };

  const settled = (from: Position<T, E>): Position<T, E> => {
    botRun = 0;
    let at = from;
    for (let next = owed(at); next !== null; next = owed(at)) at = next;
    return at;
  };

  const started = pure(`The setup of the lesson "${id}"`, () => begin(game, setUp({ ...game, setup: lesson.setup ?? game.setup } as GameRules<T>, { seed: TUTORIAL_SEED, seats: game.players.min })));
  let position = settled({ state: started.state, log: started.log, done: 0, events: [] });
  // The position before each move the learner made, latest last.
  const before: Position<T, E>[] = [];

  return {
    learner,
    get state(): State<T> {
      return position.state;
    },
    shown(): LessonShown {
      const { state, log, done } = position;
      const outcome = outcomeOf(position);
      return {
        title: lesson.title,
        // Once the lesson is over the learner watches: a move would only be refused.
        view: { ...(view(game, state, learner) as { data: Json; derived: Json }), ...(outcome === null ? { offers: offers(game, state)[learner]!, canUndo: before.length > 0 } : {}) },
        log: addressedTo(log, learner),
        text: outcome === null ? (steps[done]?.text ?? lesson.goal!.text) : (outcome.passed ?? outcome.failed),
        progress: done < steps.length ? { done, steps: steps.length } : null,
        outcome,
      };
    },
    nextPick(partial: { readonly move: string; readonly picks: Picks }): Answer<{ readonly next: PickOffer | null }> {
      return nextPick(game, position.state, { seat: learner, ...partial });
    },
    play(submission: { readonly move: string; readonly picks: Picks; readonly step: number }): Answer<{ readonly events: readonly E[] }> {
      if (outcomeOf(position) !== null) return { ok: false, reason: 'This lesson is over. Retry it, or choose another lesson.' };
      const step = steps[position.done];
      const played = step === undefined ? play(game, position.state, { seat: learner, ...submission }) : follow(game, position.state, step, { seat: learner, ...submission });
      if (!played.ok) return played;
      const { events, ...reached } = settled({ state: played.state, log: [...position.log, ...played.log], done: position.done + (step === undefined ? 0 : 1), events: played.events });
      before.push(position);
      position = { ...reached, events: [] };
      return { ok: true, events: addressedTo(events, learner) };
    },
    undo(request: { readonly step: number }): Answer {
      if (outcomeOf(position) !== null) return { ok: false, reason: 'This lesson is over, so its moves can no longer be undone. Retry it to play it again.' };
      if (request.step !== position.state.steps[learner]) return { ok: false, reason: 'This undo was asked for against an earlier move of the lesson. Look at the board again.' };
      const last = before.pop();
      if (last === undefined) return { ok: false, reason: 'You have made no move in this lesson yet, so there is nothing to undo.' };
      position = last;
      return { ok: true };
    },
  };
}
