import type { Game } from '../element/game.js';
import type { GameTutorial, TutorialDefinition, TutorialLesson, TutorialProgress, TutorialStep } from './types.js';
import { getActiveStep } from './gate.js';
import { tutorialOf } from './lesson.js';
import { evaluateConditionWithTrace } from '../action/action.js';

export function initialProgress(def: TutorialDefinition): TutorialProgress {
  const first = def.steps[0];
  if (!first) {
    throw new Error(
      'Cannot initialize tutorial progress: the tutorial has no steps. ' +
      'Add at least one step to TutorialDefinition.steps before starting.'
    );
  }
  return { stepId: first.id, status: 'running' };
}

export function nextProgress(def: TutorialDefinition, currentStepId: string | null): TutorialProgress {
  const currentIndex = currentStepId !== null
    ? def.steps.findIndex(s => s.id === currentStepId)
    : -1;

  if (currentStepId !== null && currentIndex === -1) {
    throw new Error(
      `Tutorial step '${currentStepId}' not found in the tutorial definition. ` +
      `If you renamed or removed this step, update the persisted tutorialProgress. ` +
      `Known steps: [${def.steps.map(s => s.id).join(', ')}]`
    );
  }

  const resolvedIndex = currentIndex === -1 ? 0 : currentIndex;
  const nextIndex = resolvedIndex + 1;

  if (nextIndex >= def.steps.length) {
    const lastStepId = def.steps[resolvedIndex]?.id ?? currentStepId;
    return { stepId: lastStepId, status: 'completed' };
  }

  return { stepId: def.steps[nextIndex].id, status: 'running' };
}

export function evaluateAdvanceWhen(
  game: Game,
  seat: number,
): { fired: boolean; details: { label: string; value: unknown; passed: boolean }[] } {
  const step = getActiveStep(game, seat);
  if (!step?.advanceWhen) return { fired: false, details: [] };

  const { passed, details } = evaluateConditionWithTrace(step.advanceWhen, { game, seat }, `tutorial step '${step.id}'`);
  return { fired: passed, details };
}

export function autoAdvanceTutorial(
  game: Game,
  seat: number,
): { advanced: boolean; finalStepId: string | null } {
  const def = tutorialOf(game, seat);
  if (!def) return { advanced: false, finalStepId: null };

  const initial = game.tutorialProgress.get(seat);
  if (!initial || initial.status !== 'running') {
    return { advanced: false, finalStepId: initial?.stepId ?? null };
  }

  let advanced = false;
  // Capped at the step count so an always-true advanceWhen cannot loop forever.
  const maxAdvances = def.steps.length;

  for (let i = 0; i < maxAdvances; i++) {
    const { fired } = evaluateAdvanceWhen(game, seat);
    if (!fired) break;

    const current = game.tutorialProgress.get(seat)!;
    const next = { ...current, ...nextProgress(def, current.stepId) };
    game.tutorialProgress.set(seat, next);
    advanced = true;

    if (next.status !== 'running') {
      endTutorialGame(game);
      break;
    }
  }

  const final = game.tutorialProgress.get(seat);
  return { advanced, finalStepId: final?.stepId ?? null };
}

// A tutorial game is played for its tutorial, so leaving the tutorial ends the game.
export function exitTutorial(game: Game, seat: number): string | undefined {
  const progress = game.tutorialProgress.get(seat);
  if (progress?.status !== 'running') {
    return `Seat ${seat} is not playing a tutorial, so there is no tutorial to exit.`;
  }
  game.tutorialProgress.set(seat, { ...progress, status: 'exited' });
  endTutorialGame(game);
  return undefined;
}

// A last move may already have finished the game with its own result, which a second finish() would erase.
function endTutorialGame(game: Game): void {
  if (!game.isFinished()) game.finish();
  game.endFlow();
}

export function validateGameTutorial(tutorial: GameTutorial): void {
  if (!('lessons' in tutorial)) {
    validateTutorialDefinition(tutorial);
    return;
  }
  if (tutorial.lessons.length === 0) {
    throw new Error('Tutorial course has no lessons. Add at least one lesson to its lessons, or give the game a single tutorial instead.');
  }
  const ids = new Set<string>();
  for (const lesson of tutorial.lessons) {
    if (ids.has(lesson.id)) {
      throw new Error(`Tutorial lesson id '${lesson.id}' is used by more than one lesson. Give every lesson in the course its own id.`);
    }
    ids.add(lesson.id);
    try {
      validateTutorialDefinition(lesson);
    } catch (error) {
      throw new Error(`Tutorial lesson '${lesson.id}': ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  validateChapters(tutorial.lessons);
}

function validateChapters(lessons: readonly TutorialLesson[]): void {
  const closed = new Set<string>();
  lessons.forEach((lesson, i) => {
    const previous = lessons[i - 1]?.chapter;
    if (lesson.chapter === previous) return;
    if (previous !== undefined) closed.add(previous);
    if (lesson.chapter !== undefined && closed.has(lesson.chapter)) {
      throw new Error(
        `Tutorial lesson '${lesson.id}' is in chapter '${lesson.chapter}', but other lessons come between it and that chapter's earlier lessons. ` +
        'Keep each chapter\'s lessons next to each other in lessons.'
      );
    }
  });
}

export function validateTutorialDefinition(def: TutorialDefinition): void {
  if (!Number.isInteger(def.learnerSeat) || def.learnerSeat < 1) {
    throw new Error(
      `Tutorial definition learnerSeat must be a seat number of 1 or more, got ${String(def.learnerSeat)}. ` +
      'Set TutorialDefinition.learnerSeat to the seat the learner plays, for example learnerSeat: 1.'
    );
  }
  if (def.steps.length === 0) {
    throw new Error(
      'Tutorial definition has no steps. ' +
      'Add at least one TutorialStep to TutorialDefinition.steps. ' +
      'Each step needs an id and a gate.'
    );
  }

  validateStepIds(def.steps);

  for (const step of def.steps) {
    if (step.gate !== null && typeof step.gate === 'object') validateGate(step.id, step.gate);

    if (step.advanceWhen !== undefined) validateAdvanceWhen(step.id, step.advanceWhen);
  }
}

// Progress moves to the step after the FIRST step with the current id, so a repeated id loops forever (#782).
function validateStepIds(steps: readonly TutorialStep[]): void {
  const seenIds = new Set<string>();
  for (const step of steps) {
    if (seenIds.has(step.id)) {
      throw new Error(
        `Tutorial step id '${step.id}' is used by more than one step. ` +
        'Give every step in TutorialDefinition.steps its own id.'
      );
    }
    seenIds.add(step.id);
  }
}

function validateAdvanceWhen(stepId: string, advanceWhen: unknown): void {
  if (typeof advanceWhen !== 'object' || advanceWhen === null) {
    throw new Error(
      `Tutorial step '${stepId}' advanceWhen must be an object of labeled predicate functions, ` +
      `got ${typeof advanceWhen}. ` +
      `Use a labeled record: { 'condition label': (ctx) => boolean }.`
    );
  }
  for (const [label, value] of Object.entries(advanceWhen as Record<string, unknown>)) {
    if (typeof value !== 'function') {
      throw new Error(
        `Tutorial step '${stepId}' advanceWhen['${label}'] must be a function, ` +
        `got ${typeof value}. ` +
        `Each advanceWhen label must map to a predicate: (ctx: TutorialGateContext) => boolean.`
      );
    }
  }
}

function validateGate(stepId: string, gate: object): void {
  const { action, actions } = gate as { action?: unknown; actions?: unknown };
  if (action !== undefined && actions !== undefined) {
    throw new Error(
      `Tutorial step '${stepId}' gate sets both action and actions. ` +
      'Use action for a single action, or actions for a set of them, not both.'
    );
  }
  if (typeof actions === 'object' && actions !== null) {
    validateActionSet(stepId, actions as Record<string, unknown>);
    return;
  }
  if (typeof action === 'string') return;
  for (const [label, value] of Object.entries(gate)) {
    if (typeof value !== 'function') {
      throw new Error(
        `Tutorial step '${stepId}' gate['${label}'] must be a function, ` +
        `got ${typeof value}. ` +
        `Each gate label must map to a predicate: (ctx: TutorialGateContext) => boolean.`
      );
    }
  }
}

function validateActionSet(stepId: string, actions: Record<string, unknown>): void {
  if (Object.keys(actions).length === 0) {
    throw new Error(
      `Tutorial step '${stepId}' gate.actions names no action, so the learner could do nothing. ` +
      'Name at least one action, for example { actions: { place: {} } }.'
    );
  }
  for (const [name, entry] of Object.entries(actions)) {
    if (typeof entry !== 'object' || entry === null) {
      throw new Error(
        `Tutorial step '${stepId}' gate.actions['${name}'] must be an object, got ${entry === null ? 'null' : typeof entry}. ` +
        `Use {} to allow '${name}' with any choices, or { selections: { ... } } to restrict them.`
      );
    }
  }
}
