import { addressedTo, followTutorial, nextPick, offers, startTutorial, view, type Addressed, type GameRules, type Json, type PickOffer, type State, type Submission } from '../index.js';
import type { Views } from '../schema.js';
import { tutorialOf } from '../tutorial.js';
import type { Answer, TableView } from './seat.js';

/** What the learner is shown: the table page's view and log, and where the tutorial stands. */
export interface TutorialShown {
  readonly view: TableView;
  readonly log: readonly string[];
  /** The text of the step to make now; null once every step is made. */
  readonly text: string | null;
  /** How many of the tutorial's steps are made. */
  readonly done: number;
  readonly steps: number;
  readonly canUndo: boolean;
}

interface Position<T> {
  readonly state: State<T>;
  readonly log: readonly Addressed<string>[];
  readonly done: number;
}

type Picks = Submission['picks'];

/** A game's tutorial, played in the learner's browser: the board and the steps made are kept together, the other seats' steps are played for them, and undo takes back the learner's last step. */
export function createTutorialTable<T, E>(game: GameRules<T, Views, unknown, unknown, E>) {
  const { learner, steps } = tutorialOf(game as GameRules<T>);

  // Plays each following step another seat makes, with the picks it names, until the learner is to act or the tutorial ends.
  const scripted = (from: Position<T>): Position<T> => {
    let at = from;
    for (let step = steps[at.done]; step?.seat !== undefined && step.seat !== learner; step = steps[at.done]) {
      const { seat, move, picks = {}, text } = step;
      const played = followTutorial(game, at.state, at.done, { seat, move, picks, step: at.state.steps[seat] ?? 0 });
      if (!played.ok) throw new Error(`Step ${at.done + 1} of the tutorial ("${text}"), seat ${seat}’s, cannot be made: ${played.reason} Run \`boardsmith test\`, which plays the tutorial through.`);
      at = { state: played.state, log: [...at.log, ...played.log], done: at.done + 1 };
    }
    return at;
  };

  const started = startTutorial(game);
  let position = scripted({ state: started.state, log: started.log, done: 0 });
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
        canUndo: before.length > 0 && !over(),
      };
    },
    nextPick(partial: { readonly move: string; readonly picks: Picks }): Answer<{ readonly next: PickOffer | null }> {
      return nextPick(game, position.state, { seat: learner, ...partial });
    },
    play(submission: { readonly move: string; readonly picks: Picks; readonly step: number }): Answer {
      const played = followTutorial(game, position.state, position.done, { seat: learner, ...submission });
      if (!played.ok) return played;
      before.push(position);
      position = scripted({ state: played.state, log: [...position.log, ...played.log], done: position.done + 1 });
      return { ok: true };
    },
    undo(): Answer {
      if (over()) return { ok: false, reason: 'The tutorial is complete, so its steps can no longer be undone.' };
      const last = before.pop();
      if (last === undefined) return { ok: false, reason: 'You have made no step of the tutorial yet, so there is nothing to undo.' };
      position = last;
      return { ok: true };
    },
  };
}

export type TutorialTable = ReturnType<typeof createTutorialTable>;
