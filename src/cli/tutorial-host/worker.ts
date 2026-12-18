import type { GameDefinitionLike, GameStatus } from '../../session/index.js';
import type { GameStateSnapshot } from '../../engine/utils/snapshot.js';
import type { TableHostMessage, TablePageMessage, TutorialEnding, TutorialLessonEntry } from '../../ui/tableProtocol.js';
import { mintSeed } from '../../utils/random.js';
import { tutorialProblem, tutorialToPlay } from '../../engine/tutorial/start.js';
import type { TutorialChoice } from '../../engine/tutorial/types.js';
import { pageMessage, snapshotProblem, snapshotSaver, startBrowserSession, type BrowserStartOptions } from '../browser-host/worker-session.js';

export type TutorialStartOptions = BrowserStartOptions;

export type TutorialWorkerMessage =
  | TableHostMessage
  | { type: 'tutorial-failed'; message: string }
  // `lessons` is null for a single tutorial, which has none to list.
  | { type: 'tutorial-course'; lessons: TutorialLessonEntry[] | null }
  | { type: 'tutorial-outcome'; outcome: TutorialEnding }
  | { type: 'tutorial-snapshot'; actionCount: number; snapshot: GameStateSnapshot };

// What the page sends the worker besides the table page's own messages: the one lesson this worker plays, from a saved snapshot when resuming.
export type TutorialWorkerCommand = { type: 'tutorial-start'; lesson?: string; snapshot?: unknown };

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
      lesson = playLesson(definition, startOptionsBySeat, choice, command.snapshot, scope);
      return;
    }
    const message = pageMessage(data);
    if (message !== undefined) lesson?.(message);
  };
}

const lessonName = (lesson: string | undefined) => (lesson === undefined ? 'the tutorial' : `lesson '${lesson}'`);

// Why a restored game is not the running lesson this worker was asked to resume.
function resumeRefusal(tutorial: GameStatus['tutorial'], lesson: string | undefined): string | undefined {
  const again = `Start ${lessonName(lesson)} again instead.`;
  if (tutorial === undefined) return `That snapshot is from a game, not a tutorial. ${again}`;
  if (tutorial.lesson !== lesson) return `That snapshot is from ${lessonName(tutorial.lesson)}, not ${lesson === undefined ? 'the tutorial' : `'${lesson}'`}. ${again}`;
  if (tutorial.outcome !== 'running') return `That snapshot's lesson already ended, so there is nothing to resume. ${again}`;
  return undefined;
}

// A worker plays one lesson: a retry starts a fresh worker, so nothing from an earlier attempt can reach the new one.
function playLesson(
  definition: GameDefinitionLike,
  startOptionsBySeat: Record<number, TutorialStartOptions>,
  choice: TutorialChoice,
  snapshot: unknown,
  scope: TutorialWorkerScope,
): (message: TablePageMessage) => void {
  const failed = (message: string) => {
    scope.postMessage({ type: 'tutorial-failed', message });
    return () => {};
  };
  const chosen = tutorialToPlay(definition.tutorial!, choice);
  if (typeof chosen === 'string') return failed(chosen);
  const { learnerSeat } = chosen.lesson;
  const startOptions = startOptionsBySeat[learnerSeat];
  const problem = snapshot === undefined ? undefined : snapshotProblem(snapshot, definition.gameType, startOptions.playerCount, 'tutorial');
  if (problem !== undefined) return failed(problem);
  const lessonId = choice === true ? undefined : choice.lesson;
  let ended = false;
  return startBrowserSession({
    definition,
    startOptions,
    humanSeat: learnerSeat,
    seed: mintSeed(),
    // A saved lesson carries its own tutorial progress, so it restores as it stands rather than starting in tutorial mode.
    ...(snapshot === undefined ? { tutorial: choice } : { seedSnapshot: snapshot as GameStateSnapshot }),
    startRefusal: (status) => (snapshot === undefined ? undefined : resumeRefusal(status.tutorial, lessonId)),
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
    onPersist: snapshotSaver((state, actionCount) => {
      if (state.status.tutorial?.outcome === 'running') scope.postMessage({ type: 'tutorial-snapshot', actionCount, snapshot: state.snapshot });
    }),
  });
}
