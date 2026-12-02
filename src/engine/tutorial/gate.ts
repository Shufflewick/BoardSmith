import type { Game } from '../element/game.js';
import type { SelectionMatcher, TutorialGate, TutorialGateAllowList, TutorialStep, TutorialStepView } from './types.js';
import { evaluateConditionWithTrace } from '../action/action.js';
import { setOwnValue } from '../../utils/own-key.js';

// Ref precedence (id, then notation, then name) must mirror matchesRef in useBoardInteraction.
function selectionMatchesValue(matcher: SelectionMatcher, value: unknown): boolean {
  if (typeof value !== 'object' || value === null) {
    return 'value' in matcher && matcher['value'] === value;
  }
  const val = value as Record<string, unknown>;

  if ('id' in matcher) return val['id'] === matcher['id'];
  if ('notation' in matcher) return val['notation'] === matcher['notation'];
  if ('name' in matcher) return val['name'] === matcher['name'];

  return Object.entries(matcher).every(([k, v]) => val[k] === v);
}

function isAllowListGate(gate: TutorialGate): gate is TutorialGateAllowList {
  return typeof (gate as TutorialGateAllowList).action === 'string';
}

export function getActiveStep(game: Game, seat: number): TutorialStep | null {
  const { tutorialDefinition, tutorialProgress } = game;
  if (!tutorialDefinition) return null;

  const progress = tutorialProgress.get(seat);
  if (!progress || progress.status !== 'running') return null;
  if (progress.stepId === null) return null;

  return tutorialDefinition.steps.find(s => s.id === progress.stepId) ?? null;
}

export function getGateReasonForValue(
  step: TutorialStep,
  actionName: string,
  value: unknown,
  selectionName: string,
): string | null {
  const { gate } = step;

  if (!isAllowListGate(gate)) {
    return null;
  }

  if (gate.action !== actionName) {
    return null;
  }

  if (gate.selections && Object.hasOwn(gate.selections, selectionName)) {
    const matcher = gate.selections[selectionName];
    if (selectionMatchesValue(matcher, value)) return null;
    return `Tutorial step requires a specific ${selectionName}: ${JSON.stringify(matcher)}`;
  }

  return null;
}

export function getActionLevelDisabledReasons(
  game: Game,
  seat: number,
  availableActionNames: string[],
): Record<string, string> {
  const step = getActiveStep(game, seat);
  if (!step) return {};

  const { gate } = step;
  const result: Record<string, string> = {};

  if (!isAllowListGate(gate)) {
    const { passed, details } = evaluateConditionWithTrace(gate, { game, seat }, 'a tutorial gate');
    if (!passed) {
      const failingLabel = details.find(d => !d.passed)?.label
        ?? 'tutorial gate condition not met';
      for (const actionName of availableActionNames) {
        setOwnValue(result, actionName, `Tutorial step blocked: "${failingLabel}"`);
      }
    }
    return result;
  }

  for (const actionName of availableActionNames) {
    if (actionName !== gate.action) {
      setOwnValue(result, actionName, `Tutorial step requires using the "${gate.action}" action`);
    }
  }

  return result;
}

// Both buildPlayerState and createPlayerView call this, so the two projections cannot drift.
export function getActiveTutorialStepView(game: Game, seat: number): TutorialStepView | undefined {
  const step = getActiveStep(game, seat);
  if (!step) return undefined;

  const view: TutorialStepView = { stepId: step.id };
  // Copy only set fields: clients test `field in view`, so an undefined key would read as present.
  if (step.content !== undefined) view.content = step.content;
  if (step.suppressAutoFill !== undefined) view.suppressAutoFill = step.suppressAutoFill;
  if (step.suppressAutoFillFor !== undefined) view.suppressAutoFillFor = step.suppressAutoFillFor;
  return view;
}
