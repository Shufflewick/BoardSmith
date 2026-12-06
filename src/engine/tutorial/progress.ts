import type { Game } from '../element/game.js';
import type { TutorialDefinition, TutorialProgress } from './types.js';
import { getActiveStep } from './gate.js';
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
  const def = game.tutorialDefinition;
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
    const next = nextProgress(def, current.stepId);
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

/**
 * End `seat`'s running tutorial early, and with it the game, since a tutorial
 * game is played for its tutorial. Returns a refusal when `seat` is not
 * playing one, so no seat can end an ordinary game this way.
 */
export function exitTutorial(game: Game, seat: number): string | undefined {
  const progress = game.tutorialProgress.get(seat);
  if (progress?.status !== 'running') {
    return `Seat ${seat} is not playing a tutorial, so there is no tutorial to exit.`;
  }
  game.tutorialProgress.set(seat, { stepId: progress.stepId, status: 'exited' });
  endTutorialGame(game);
  return undefined;
}

// A last move may already have finished the game with its own result, which a second finish() would erase.
function endTutorialGame(game: Game): void {
  if (!game.isFinished()) game.finish();
  game.endFlow();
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

  // Progress moves to the step after the FIRST step with the current id, so a repeated id loops forever (#782).
  const seenIds = new Set<string>();
  for (const step of def.steps) {
    if (seenIds.has(step.id)) {
      throw new Error(
        `Tutorial step id '${step.id}' is used by more than one step. ` +
        'Give every step in TutorialDefinition.steps its own id.'
      );
    }
    seenIds.add(step.id);
  }

  for (const step of def.steps) {
    if (step.gate !== null && typeof step.gate === 'object') {
      const asAllowList = step.gate as { action?: unknown };
      if (typeof asAllowList.action !== 'string') {
        for (const [label, value] of Object.entries(step.gate)) {
          if (typeof value !== 'function') {
            throw new Error(
              `Tutorial step '${step.id}' gate['${label}'] must be a function, ` +
              `got ${typeof value}. ` +
              `Each gate label must map to a predicate: (ctx: TutorialGateContext) => boolean.`
            );
          }
        }
      }
    }

    if (step.advanceWhen !== undefined) {
      if (typeof step.advanceWhen !== 'object' || step.advanceWhen === null) {
        throw new Error(
          `Tutorial step '${step.id}' advanceWhen must be an object of labeled predicate functions, ` +
          `got ${typeof step.advanceWhen}. ` +
          `Use a labeled record: { 'condition label': (ctx) => boolean }.`
        );
      }
      for (const [label, value] of Object.entries(step.advanceWhen as Record<string, unknown>)) {
        if (typeof value !== 'function') {
          throw new Error(
            `Tutorial step '${step.id}' advanceWhen['${label}'] must be a function, ` +
            `got ${typeof value}. ` +
            `Each advanceWhen label must map to a predicate: (ctx: TutorialGateContext) => boolean.`
          );
        }
      }
    }
  }
}
