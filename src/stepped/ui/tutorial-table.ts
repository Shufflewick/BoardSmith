import { addressedTo, followTutorial, nextPick, offers, startTutorial, view, type Addressed, type GameRules, type Json, type PickOffer, type State, type Submission } from '../index.js';
import type { Views } from '../schema.js';
import { tutorialOf } from '../tutorial.js';
import type { Answer, TableView } from './seat.js';

interface TutorialShown {
  readonly view: TableView;
  readonly log: readonly string[];
  // Null once every step is made.
  readonly text: string | null;
  readonly done: number;
  readonly steps: number;
}

interface Position<T> {
  readonly state: State<T>;
  readonly log: readonly Addressed<string>[];
  readonly done: number;
}

interface Stepped<T, E> extends Position<T> {
  // What the steps made since the learner's last view emitted.
  readonly events: readonly Addressed<E>[];
}

type Picks = Submission['picks'];

// The board and the steps made are kept together, so a learner can never skip or repeat a step.
export function createTutorialTable<T, E>(game: GameRules<T, Views, unknown, unknown, E>) {
  const { learner, steps } = tutorialOf(game as GameRules<T>);

  // Plays each following step another seat makes, with the picks it names, until the learner is to act or the tutorial ends.
  const scripted = (from: Stepped<T, E>): Stepped<T, E> => {
    let at = from;
    for (let step = steps[at.done]; step?.seat !== undefined && step.seat !== learner; step = steps[at.done]) {
      const { seat, move, picks = {}, text } = step;
      const played = followTutorial(game, at.state, at.done, { seat, move, picks, step: at.state.steps[seat] ?? 0 });
      if (!played.ok) throw new Error(`Step ${at.done + 1} of the tutorial ("${text}"), seat ${seat}’s, cannot be made: ${played.reason} Run \`boardsmith test\`, which plays the tutorial through.`);
      at = { state: played.state, log: [...at.log, ...played.log], done: at.done + 1, events: [...at.events, ...played.events] };
    }
    return at;
  };

  const started = startTutorial(game);
  let position: Position<T> = scripted({ state: started.state, log: started.log, done: 0, events: [] });
  // The position before each step the learner made, latest last.
  const before: Position<T>[] = [];
  const over = () => position.done === steps.length;

  return {
    learner,
    shown(): TutorialShown {
      const { state, log, done } = position;
      return {
        // Once every step is made the learner watches: a move would only be refused.
        view: { ...(view(game, state, learner) as { data: Json; derived: Json }), ...(over() ? {} : { offers: offers(game, state)[learner]! }) },
        log: addressedTo(log, learner),
        text: steps[done]?.text ?? null,
        done,
        steps: steps.length,
      };
    },
    nextPick(partial: { readonly move: string; readonly picks: Picks }): Answer<{ readonly next: PickOffer | null }> {
      return nextPick(game, position.state, { seat: learner, ...partial });
    },
    /** Make the learner's step and the scripted replies after it, with the events they emitted to the learner. */
    play(submission: { readonly move: string; readonly picks: Picks; readonly step: number }): Answer<{ readonly events: readonly E[] }> {
      const played = followTutorial(game, position.state, position.done, { seat: learner, ...submission });
      if (!played.ok) return played;
      before.push(position);
      const { events, ...reached } = scripted({ state: played.state, log: [...position.log, ...played.log], done: position.done + 1, events: played.events });
      position = reached;
      return { ok: true, events: addressedTo(events, learner) };
    },
    undo(request: { readonly step: number }): Answer {
      if (over()) return { ok: false, reason: 'The tutorial is complete, so its steps can no longer be undone.' };
      if (request.step !== position.state.steps[learner]) return { ok: false, reason: 'This undo was asked for against an earlier step of the tutorial. Look at the board again.' };
      const last = before.pop();
      if (last === undefined) return { ok: false, reason: 'You have made no step of the tutorial yet, so there is nothing to undo.' };
      position = last;
      return { ok: true };
    },
  };
}
