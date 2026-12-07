import type { ExternalWork, JsonValue, PendingExternalWork } from '../engine/index.js';
import type { GameDefinitionLike } from './stateless-ops.js';

type Listed = Pick<GameDefinitionLike, 'externalWork'>;

/** The listed work for `work`'s step, refusing a step the definition does not list, or lists twice. */
function listedExternalWork(definition: Listed, work: Pick<PendingExternalWork, 'step'>): ExternalWork {
  const named = (definition.externalWork ?? []).filter((listed) => listed.name === work.step);
  if (named.length > 1) {
    throw new Error(`The game definition lists external step '${work.step}' twice in externalWork; list each step once.`);
  }
  const [listed] = named;
  if (listed === undefined) {
    throw new Error(
      `The rules have no external step '${work.step}' in the game definition's externalWork. ` +
        'List the externalWork the flow uses there, so a browser can build its report.',
    );
  }
  return listed;
}

/** Refuse an open step whose work the definition does not list, so no browser is sent work it cannot build. */
export function refuseUnlistedWork(definition: Listed, work: ExternalWork | undefined): void {
  if (work === undefined || listedExternalWork(definition, { step: work.name }) === work) return;
  throw new Error(
    `The game definition's externalWork lists another '${work.name}' than the work the flow's externalResult takes. ` +
      'List the same externalWork value the flow uses.',
  );
}

/**
 * Build the report a seat's browser sends for pending external work, from only the bundle and the
 * work every seat is shown (`flowState.external`). The host checks it with `externalCheck` and
 * applies it with `externalApply`. Runs anywhere the game's rules run, a browser Worker included.
 *
 * @param definition - The game's definition, as the rules bundle exports it
 * @param work - The pending work, as a seat's `flowState.external` carries it
 * @throws {Error} if the rules have no such step, declare another version of it, or list it twice
 */
export function buildExternalReport(definition: Listed, work: PendingExternalWork): JsonValue {
  const listed = listedExternalWork(definition, work);
  if (listed.version !== work.version) {
    throw new Error(
      `Step '${work.step}' is version ${listed.version} in these rules, so they cannot build a report for version ` +
        `${work.version}, which other rules saved.`,
    );
  }
  return listed.report(work.input as JsonValue);
}
