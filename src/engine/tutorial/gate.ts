import type { Game } from '../element/game.js';
import type { SelectionMatcher, TutorialGate, TutorialGateActionSet, TutorialGateAllowList, TutorialGateCondition, TutorialStep, TutorialStepView } from './types.js';
import { evaluateConditionWithTrace } from '../action/action.js';
import { ownValue, setOwnValue } from '../../utils/own-key.js';
import { tutorialOf } from './lesson.js';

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

// The actions an allow-list gate permits, each with its selection restrictions; undefined for a predicate gate.
function allowedActions(gate: TutorialGate): TutorialGateActionSet['actions'] | undefined {
  const { action, actions } = gate as { action?: unknown; actions?: unknown };
  if (typeof action === 'string') return { [action]: { selections: (gate as TutorialGateAllowList).selections } };
  if (typeof actions === 'object' && actions !== null) return (gate as TutorialGateActionSet).actions;
  return undefined;
}

export function getActiveStep(game: Game, seat: number): TutorialStep | null {
  const progress = game.tutorialProgress.get(seat);
  if (!progress || progress.status !== 'running') return null;
  if (progress.stepId === null) return null;

  return tutorialOf(game, seat)?.steps.find(s => s.id === progress.stepId) ?? null;
}

export function getGateReasonForValue(
  step: TutorialStep,
  actionName: string,
  value: unknown,
  selectionName: string,
): string | null {
  const selections = ownValue(allowedActions(step.gate) ?? {}, actionName)?.selections;
  if (selections && Object.hasOwn(selections, selectionName)) {
    const matcher = selections[selectionName];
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
  const allowed = allowedActions(gate);

  if (allowed === undefined) {
    const { passed, details } = evaluateConditionWithTrace(gate as TutorialGateCondition, { game, seat }, 'a tutorial gate');
    if (!passed) {
      const failingLabel = details.find(d => !d.passed)?.label
        ?? 'tutorial gate condition not met';
      for (const actionName of availableActionNames) {
        setOwnValue(result, actionName, `Tutorial step blocked: "${failingLabel}"`);
      }
    }
    return result;
  }

  const reason = allowListReason(Object.keys(allowed));
  for (const actionName of availableActionNames) {
    if (!Object.hasOwn(allowed, actionName)) setOwnValue(result, actionName, reason);
  }

  return result;
}

function allowListReason(names: string[]): string {
  if (names.length === 1) return `Tutorial step requires using the "${names[0]}" action`;
  return `Tutorial step allows only the ${names.map(n => `"${n}"`).join(', ')} actions`;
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
