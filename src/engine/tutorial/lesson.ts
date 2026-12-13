import type { Game } from '../element/game.js';
import type { TutorialChoice, TutorialDefinition, TutorialOutcome } from './types.js';

type Course<L> = { lessons: readonly (L & { id: string })[] };

// Generic over the lesson so a host holding only each lesson's id and learner seat chooses by the same rule.
export function chooseTutorial<L extends { learnerSeat: number }>(tutorial: L | Course<L>, choice: TutorialChoice): L | string {
  if (!('lessons' in tutorial)) {
    if (choice === true) return tutorial;
    return `This game's tutorial has no lessons, so it cannot start lesson '${choice.lesson}'. Start the tutorial without naming a lesson.`;
  }
  const known = `Its lessons are: ${tutorial.lessons.map((l) => l.id).join(', ')}.`;
  if (choice === true) return `This game's tutorial is a course of lessons, so name the lesson to start. ${known}`;
  return tutorial.lessons.find((l) => l.id === choice.lesson) ?? `This game's tutorial has no lesson '${choice.lesson}'. ${known}`;
}

// The tutorial a seat is playing: the game's own, or the lesson its progress names.
export function tutorialOf(game: Game, seat: number): TutorialDefinition | null {
  const tutorial = game.tutorialDefinition;
  const progress = game.tutorialProgress.get(seat);
  if (!tutorial || !progress) return null;
  if (!('lessons' in tutorial)) return tutorial;
  const lesson = tutorial.lessons.find((l) => l.id === progress.lessonId);
  // Without its lesson the game would run on with no gates, so a renamed or removed lesson stops it.
  if (!lesson) {
    throw new Error(
      `This game plays tutorial lesson '${progress.lessonId ?? '(none)'}', which the game's course no longer has. ` +
      `Start a new game, or restore the lesson. Its lessons are: ${tutorial.lessons.map((l) => l.id).join(', ')}.`
    );
  }
  return lesson;
}

// A tutorial-mode game has one learner, the only seat with progress.
export function tutorialLearner(game: Game): number | undefined {
  return game.tutorialProgress.keys().next().value;
}

export function tutorialOutcome(game: Game): { lesson?: string; outcome: TutorialOutcome } | undefined {
  const learner = tutorialLearner(game);
  const progress = learner === undefined ? undefined : game.tutorialProgress.get(learner);
  if (!progress) return undefined;
  // A game that ended before its steps did was not won by the learner as a lesson, whoever won the game.
  const outcome = progress.status === 'running' && game.isFinished() ? 'defeated' : progress.status;
  return { ...(progress.lessonId !== undefined && { lesson: progress.lessonId }), outcome };
}
