import type { GameDefinitionLike } from '../../session/index.js';
import type { TableHostMessage, TablePageMessage, TutorialEnding, TutorialLessonEntry } from '../../ui/tableProtocol.js';
import { mintSeed } from '../../utils/random.js';
import { tutorialProblem, tutorialToPlay } from '../../engine/tutorial/start.js';
import type { TutorialChoice } from '../../engine/tutorial/types.js';
import { pageMessage, startBrowserSession, type BrowserStartOptions } from '../browser-host/worker-session.js';

export type TutorialStartOptions = BrowserStartOptions;

export type TutorialWorkerMessage =
  | TableHostMessage
  | { type: 'tutorial-failed'; message: string }
  // `lessons` is null for a single tutorial, which has none to list.
  | { type: 'tutorial-course'; lessons: TutorialLessonEntry[] | null }
  | { type: 'tutorial-outcome'; outcome: TutorialEnding };

// What the page sends the worker besides the table page's own messages: the one lesson this worker plays.
export type TutorialWorkerCommand = { type: 'tutorial-start'; lesson?: string };

export interface TutorialWorkerScope {
  postMessage(message: TutorialWorkerMessage): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

// Lists the game's tutorial, then plays the one lesson the page starts; nothing it plays is recorded or leaves the page.
export function serveTutorial(definition: GameDefinitionLike, startOptionsBySeat: Record<number, TutorialStartOptions>, scope: TutorialWorkerScope): void {
  const { tutorial } = definition;
  const problem = tutorial === undefined ? 'This game has no tutorial, so there is nothing to play here.' : tutorialProblem(tutorial);
  if (tutorial === undefined || problem !== undefined) {
    scope.postMessage({ type: 'tutorial-failed', message: problem! });
    return;
  }
  scope.postMessage({
    type: 'tutorial-course',
    lessons: 'lessons' in tutorial ? tutorial.lessons.map(({ id, title, chapter }) => ({ id, title, ...(chapter !== undefined && { chapter }) })) : null,
  });

  let lesson: ((message: TablePageMessage) => void) | undefined;
  scope.onmessage = ({ data }) => {
    const command = data as Partial<TutorialWorkerCommand> | null;
    if (lesson === undefined && command?.type === 'tutorial-start') {
      const choice: TutorialChoice = typeof command.lesson === 'string' ? { lesson: command.lesson } : true;
      lesson = playLesson(definition, startOptionsBySeat, choice, scope);
      return;
    }
    const message = pageMessage(data);
    if (message !== undefined) lesson?.(message);
  };
}

// A worker plays one lesson: a retry starts a fresh worker, so nothing from an earlier attempt can reach the new one.
function playLesson(
  definition: GameDefinitionLike,
  startOptionsBySeat: Record<number, TutorialStartOptions>,
  choice: TutorialChoice,
  scope: TutorialWorkerScope,
): (message: TablePageMessage) => void {
  const chosen = tutorialToPlay(definition.tutorial!, choice);
  if (typeof chosen === 'string') {
    scope.postMessage({ type: 'tutorial-failed', message: chosen });
    return () => {};
  }
  const { learnerSeat } = chosen.lesson;
  let ended = false;
  return startBrowserSession({
    definition,
    startOptions: startOptionsBySeat[learnerSeat],
    humanSeat: learnerSeat,
    seed: mintSeed(),
    tutorial: choice,
    label: 'tutorial',
    refuseOpMessage: (op) => `A tutorial in the browser only plays the lesson, so it does not offer '${op}'.`,
    postTableMessage: (message) => scope.postMessage(message),
    onFailed: (message) => scope.postMessage({ type: 'tutorial-failed', message }),
    onChange: (session) => {
      const outcome = session.host.status?.tutorial?.outcome;
      if (ended || outcome === undefined || outcome === 'running') return;
      ended = true;
      scope.postMessage({ type: 'tutorial-outcome', outcome });
    },
  });
}
