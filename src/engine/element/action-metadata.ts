// Lives in the engine so game.ts can import it without an engine-session runtime cycle.

import { evaluateCondition } from '../action/action.js';
import { devWarn } from '../../utils/dev.js';
import { orderedListBounds, resolveMultiSelect, resolveOptional, resolveOrderedList } from '../utils/resolve-multiselect.js';
import { numberValueLabels } from '../action/number-labels.js';
import { hidesFrom, seatText } from '../action/seat-text.js';
import type { Game } from './game.js';
import type { Player } from '../player/player.js';
import type { Selection, ActionContext, ActionDefinition, TextSelection, NumberSelection } from '../action/types.js';
import type { ActionMetadata, PickMetadata, PickSubject } from '../../types/protocol.js';
import { setOwnValue } from '../../utils/own-key.js';

/**
 * Build an action's static metadata for auto-UI generation.
 *
 * Choices and elements are not resolved here: a seat's published state adds an
 * opening pick's where it can (PickHandler.answerOpeningPicks), and the rest
 * are asked for with `resolveChoices`.
 */
export function buildActionMetadata(
  game: Game,
  player: Player,
  availableActionNames: string[]
): Record<string, ActionMetadata> {
  const metadata: Record<string, ActionMetadata> = {};

  for (const actionName of availableActionNames) {
    const actionDef = game.getAction(actionName);

    if (!actionDef) {
      devWarn(
        `buildActionMetadata:unknown-action:${actionName}`,
        `[buildActionMetadata] Action "${actionName}" is not registered`,
      );
      continue;
    }

    // Re-check the condition: state may have changed mid-action, before this broadcast.
    if (actionDef.condition) {
      const ctx = { game, player, args: {} };
      try {
        if (!evaluateCondition(actionDef.condition, ctx, `action "${actionName}"`)) {
          continue;
        }
      } catch (error) {
        throw new Error(
          `[buildActionMetadata] Condition for action "${actionName}" threw an error. ` +
          `Fix the condition function before this action can be used.\n` +
          `Original error: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    const pickMetas: PickMetadata[] = [];

    for (const selection of actionDef.selections) {
      const pickMeta = buildPickMetadata(game, player, actionName, selection);
      pickMetas.push(pickMeta);
    }

    setOwnValue(metadata, actionName, actionMetadataOf(actionName, actionDef, pickMetas, { game, player, args: {} }));
  }

  return metadata;
}

// No condition check: a held follow-up runs without its condition, with its published args, resolved, as knownArgs.
export function buildSingleActionMetadata(
  game: Game,
  player: Player,
  actionName: string,
  knownArgs?: Record<string, unknown>
): ActionMetadata | undefined {
  const actionDef = game.getAction(actionName);

  if (!actionDef) {
    console.warn(`[buildSingleActionMetadata] Action "${actionName}" is not registered`);
    return undefined;
  }

  const args = game.getActionExecutor().resolveArgs(actionDef, knownArgs ?? {}, player);
  const pickMetas = actionDef.selections.map((selection) => buildPickMetadata(game, player, actionName, selection, args));
  return baseActionMetadata(actionName, actionDef, pickMetas, { game, player, args });
}

function actionMetadataOf(
  actionName: string,
  actionDef: ActionDefinition,
  selections: PickMetadata[],
  ctx: ActionContext,
): ActionMetadata {
  return {
    ...baseActionMetadata(actionName, actionDef, selections, ctx),
    ...(actionDef.destructive ? { destructive: true } : {}),
    ...(actionDef.group === undefined ? {} : { group: actionDef.group }),
    ...(actionDef.order === undefined ? {} : { order: actionDef.order }),
    ...aboutOf(actionDef, ctx),
  };
}

function baseActionMetadata(
  actionName: string,
  actionDef: ActionDefinition,
  selections: PickMetadata[],
  ctx: ActionContext,
): ActionMetadata {
  return {
    name: actionName,
    prompt: evaluatePrompt(actionName, actionDef, ctx),
    help: actionDef.help,
    ...(actionDef.manual ? { manual: true } : {}),
    selections,
  };
}

function aboutOf(actionDef: ActionDefinition, ctx: ActionContext): { about?: PickSubject[] } {
  const about = (actionDef.about ?? []).flatMap((things) => things(ctx));
  return about.length > 0 ? { about } : {};
}

function describeTextPick(base: PickMetadata, selection: TextSelection): void {
  if (selection.pattern) {
    const { regex, message } = selection.pattern;
    base.pattern = { source: regex.source, flags: regex.flags, message };
  }
  base.minLength = selection.minLength;
  base.maxLength = selection.maxLength;
  if (selection.maxBytes !== undefined) base.maxBytes = selection.maxBytes;
  if (selection.multiline) base.multiline = true;
}

function describeNumberPick(base: PickMetadata, selection: NumberSelection): void {
  base.min = selection.min;
  base.max = selection.max;
  base.integer = selection.integer;
  if (selection.initial !== undefined) base.initial = selection.initial;
  if (selection.display !== undefined) {
    base.valueLabels = numberValueLabels(selection.name, selection, selection.display);
  }
}

export function evaluatePrompt(actionName: string, selection: Selection | ActionDefinition, ctx: ActionContext): string | undefined {
  if (typeof selection.prompt !== 'function') return selection.prompt;
  try {
    const prompt = selection.prompt(ctx);
    return seatText(prompt, undefined, hidesFrom(ctx.player.seat, ctx.args), `prompt for ${'type' in selection ? 'selection' : 'action'} '${selection.name}'`);
  } catch (error) {
    throw new Error(
      `The prompt function for ${'type' in selection ? `"${selection.name}" in ` : ''}action "${actionName}" threw an error: ` +
      `${error instanceof Error ? error.message : String(error)}. Fix the prompt function before this action can be offered.`,
    );
  }
}

// Bounds that read an answer the args do not hold yet can change once it is given.
function watchingAnswers(ctx: ActionContext): { ctx: ActionContext; readAnswers: () => boolean } {
  let read = false;
  const readUnheld = (target: object, key: string | symbol) => { if (!Reflect.has(target, key)) read = true; };
  const args = new Proxy(ctx.args, {
    get: (target, key, receiver) => { readUnheld(target, key); return Reflect.get(target, key, receiver); },
    has: (target, key) => { readUnheld(target, key); return Reflect.has(target, key); },
    ownKeys: (target) => { read = true; return Reflect.ownKeys(target); },
    getOwnPropertyDescriptor: (target, key) => { readUnheld(target, key); return Reflect.getOwnPropertyDescriptor(target, key); },
  });
  return { ctx: { ...ctx, args }, readAnswers: () => read };
}

function describeListBounds(base: PickMetadata, selection: Selection, ctx: ActionContext): void {
  const bounds = watchingAnswers(ctx);
  // Same helper enumeration uses, so the action panel and MCTS never disagree.
  const multiSelect = resolveMultiSelect(selection, bounds.ctx);
  if (multiSelect !== undefined) base.multiSelect = multiSelect;
  // `max` stays absent when unbounded: JSON turns Infinity into null, which the panel reads as no cap.
  const orderedList = resolveOrderedList(selection, bounds.ctx);
  if (orderedList !== undefined) base.orderedList = orderedListBounds(orderedList);
  if (bounds.readAnswers()) base.boundsFollowAnswers = true;
}

// Run only with every earlier pick bound: a state push binds none, and the function may read any of them.
function describeOptional(base: PickMetadata, game: Game, actionName: string, selection: Selection, ctx: ActionContext): void {
  if (typeof selection.optional !== 'function') {
    base.optional = selection.optional;
    return;
  }
  const picks = game.getAction(actionName)?.selections ?? [];
  const earlier = picks.slice(0, picks.findIndex((pick) => pick.name === selection.name));
  if (earlier.every((pick) => Object.hasOwn(ctx.args, pick.name))) base.optional = resolveOptional(selection, ctx);
  else base.optionalFollowsAnswers = true;
}

export function buildPickMetadata(
  game: Game,
  player: Player,
  actionName: string,
  selection: Selection,
  knownArgs?: Record<string, unknown>
): PickMetadata {
  const ctx = { game, player, args: knownArgs ?? {} };

  const base: PickMetadata = {
    name: selection.name,
    type: selection.type,
    prompt: evaluatePrompt(actionName, selection, ctx),
  };
  describeOptional(base, game, actionName, selection, ctx);

  if ((selection.type === 'choice' || selection.type === 'element' || selection.type === 'elements') && selection.autoFill === false) {
    base.autoFill = false;
  }
  if ((selection.type === 'choice' || selection.type === 'element' || selection.type === 'text') && selection.subject) {
    base.subjectTypes = selection.subject.types.map((type) => type.info);
  }

  switch (selection.type) {
    case 'choice': {
      const choiceSel = selection;

      if (choiceSel.dependsOn) {
        base.dependsOn = choiceSel.dependsOn;
      }

      if (choiceSel.filterBy) {
        base.filterBy = choiceSel.filterBy;
      }

      describeListBounds(base, selection, ctx);
      break;
    }

    case 'element': {
      const elemSel = selection;

      if (elemSel.elementClass?.name) {
        base.elementClassName = elemSel.elementClass.name;
      }

      if (elemSel.dependsOn) {
        base.dependsOn = elemSel.dependsOn;
      }
      break;
    }

    case 'elements': {
      const elementsSel = selection;

      if (elementsSel.dependsOn) {
        base.dependsOn = elementsSel.dependsOn;
      }

      describeListBounds(base, selection, ctx);
      break;
    }

    case 'number': {
      describeNumberPick(base, selection);
      break;
    }

    case 'text': {
      describeTextPick(base, selection);
      break;
    }
  }

  return base;
}

// The Action Panel, `boardsmith validate` and worldBudgets all read this; worldBudgets' cap must sit above it.
export const MAX_FLAT_CHOICE_CANDIDATES = 24;
