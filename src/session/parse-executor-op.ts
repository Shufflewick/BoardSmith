// Parses with the engine's own op definition, since a platform schema that strips unknown keys dropped boundaryKey (#530).
import type { ExecutorOp, OpOfType } from './stateless-ops.js';
import { DIFFICULTY_PRESETS, MAX_BOT_ITERATIONS, parseBotLevel } from '../bot/index.js';
import { isRecord } from '../utils/is-record.js';

/** The result of {@link parseExecutorOp}. */
export type ParsedExecutorOp = { ok: true; op: ExecutorOp } | { ok: false; error: string };

type ExecutorOpType = ExecutorOp['type'];

type OpField<T extends ExecutorOpType> = Exclude<keyof OpOfType<T>, 'type'> & string;

interface FieldRule<Optional extends boolean> {
  optional: Optional;
  must: string;
  accepts: (value: unknown) => boolean;
  why?: string;
}

// A field added to an ExecutorOp member and not here, or the reverse, does not compile.
type OpRules = {
  [T in ExecutorOpType]: {
    [F in Exclude<keyof OpOfType<T>, 'type'>]-?: FieldRule<
      Record<never, never> extends Pick<OpOfType<T>, F> ? true : false
    >;
  };
};

const nonEmptyString = {
  must: 'a non-empty string',
  accepts: (value: unknown) => typeof value === 'string' && value.length > 0,
};
const seatNumber = {
  must: 'a whole number',
  accepts: (value: unknown) => Number.isInteger(value),
};
const argsObject = {
  must: 'an object of named arguments',
  accepts: isRecord,
};
const selectionValue = {
  must: 'present',
  accepts: () => true,
  why: 'it is the choice for this selection. Send null to skip an optional selection',
};
const tutorialChoice = {
  must: "true, { lesson: '<lesson id>' } for one lesson of a course, or left out for an ordinary game",
  accepts: (value: unknown) =>
    value === true ||
    (typeof value === 'object' && value !== null && typeof (value as { lesson?: unknown }).lesson === 'string' && Object.keys(value).length === 1),
};
const boundaryKey = {
  ...nonEmptyString,
  why:
    'it names the round this submission was composed in. Stamp it from the boundary key the host ' +
    'last sent this seat (meta.turnBoundary.key), and never fill it in with the current one',
};
function isBotLevel(level: unknown): boolean {
  if (typeof level !== 'string') return false;
  try {
    parseBotLevel(level);
    return true;
  } catch {
    return false;
  }
}
const botSeats = {
  must:
    'a list of { seat, level? }, where seat is a whole number and level a bot level: ' +
    `${Object.keys(DIFFICULTY_PRESETS).join(', ')}, or an iteration count from 1 to ${MAX_BOT_ITERATIONS}`,
  accepts: (value: unknown) =>
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isRecord(entry) &&
        Object.keys(entry).every((key) => key === 'seat' || key === 'level') &&
        Number.isInteger(entry.seat) &&
        (entry.level === undefined || isBotLevel(entry.level)),
    ),
};

const report = {
  must: 'present',
  accepts: () => true,
  why: 'it is the result a seat reported for the pending work. Send it as the seat sent it',
};
const workId = {
  ...nonEmptyString,
  why: 'it names the pending work this is for. Take it from status.external.id',
};

const seatNumbers = {
  must: 'a list of whole seat numbers',
  accepts: (value: unknown) => Array.isArray(value) && value.every((seat) => Number.isInteger(seat)),
};

const required = <R extends Omit<FieldRule<false>, 'optional'>>(rule: R) => ({ ...rule, optional: false as const });
const optional = <R extends Omit<FieldRule<true>, 'optional'>>(rule: R) => ({ ...rule, optional: true as const });

const RULES: OpRules = {
  start: { tutorial: optional(tutorialChoice) },
  action: {
    actionName: required(nonEmptyString),
    player: required(seatNumber),
    args: required(argsObject),
    boundaryKey: required(boundaryKey),
  },
  expireSeat: {
    player: required(seatNumber),
    idleAction: required(nonEmptyString),
    args: required(argsObject),
    boundaryKey: required(boundaryKey),
  },
  selectionStep: {
    player: required(seatNumber),
    selectionName: required(nonEmptyString),
    value: required(selectionValue),
    actionName: optional(nonEmptyString),
    initialArgs: optional(argsObject),
    boundaryKey: required(boundaryKey),
  },
  resolveChoices: {
    actionName: required(nonEmptyString),
    player: required(seatNumber),
    selectionName: required(nonEmptyString),
    args: required(argsObject),
  },
  cancelAction: { player: required(seatNumber) },
  undo: { player: required(seatNumber) },
  reoffer: {},
  exitTutorial: { player: required(seatNumber) },
  botSuggest: { seats: required(botSeats) },
  botPosition: { seats: required(seatNumbers) },
  externalCheck: { id: required(workId), report: required(report) },
  externalApply: { id: required(workId), report: required(report) },
  externalAdvance: { id: required(workId) },
};

const OP_TYPES = Object.keys(RULES) as ExecutorOpType[];

function isExecutorOpType(type: unknown): type is ExecutorOpType {
  return typeof type === 'string' && Object.hasOwn(RULES, type);
}

/**
 * Check `value` is an {@link ExecutorOp} and return it typed, or say exactly
 * what is wrong with it. Never throws.
 */
export function parseExecutorOp(value: unknown): ParsedExecutorOp {
  if (!isRecord(value)) {
    return {
      ok: false,
      error: `An executor op must be an object with a "type", but this one is ${describe(value)}.`,
    };
  }
  const { type } = value;
  if (!isExecutorOpType(type)) {
    return {
      ok: false,
      error:
        `An executor op has type ${JSON.stringify(type) ?? 'undefined'}, which an executor does not run. ` +
        `An executor op's type is one of: ${OP_TYPES.join(', ')}.`,
    };
  }
  const rules: Record<string, FieldRule<boolean>> = RULES[type];
  const error = undeclaredKeyError(type, value, rules) ?? fieldError(type, value, rules);
  if (error !== null) return { ok: false, error };
  return { ok: true, op: value as ExecutorOp };
}

function undeclaredKeyError(
  type: ExecutorOpType,
  value: Record<string, unknown>,
  rules: Record<string, FieldRule<boolean>>,
): string | null {
  const declared = ['type', ...Object.keys(rules)];
  const extra = Object.keys(value).find((key) => !declared.includes(key));
  if (extra === undefined) return null;
  return (
    `The "${type}" op has a field "${extra}" it does not declare. An "${type}" op carries ` +
    `${declared.join(', ')}; remove "${extra}".`
  );
}

function fieldError<T extends ExecutorOpType>(
  type: T,
  value: Record<string, unknown>,
  rules: Record<string, FieldRule<boolean>>,
): string | null {
  for (const [field, rule] of Object.entries(rules)) {
    // undefined counts as absent because JSON drops it, so in-process and wire callers get the same answer (#555, #594).
    if (value[field] === undefined) {
      if (rule.optional) continue;
      return missingFieldMessage(type, field as OpField<T>);
    }
    if (!rule.accepts(value[field])) {
      return `The "${type}" op's "${field}" must be ${rule.must}, but it is ${describe(value[field])}.`;
    }
  }
  return null;
}

export function missingFieldMessage<T extends ExecutorOpType>(type: T, field: OpField<T>): string {
  const rule: FieldRule<boolean> = (RULES[type] as Record<string, FieldRule<boolean>>)[field];
  return `The "${type}" op has no "${field}"${rule.why ? `: ${rule.why}` : `. It must be ${rule.must}`}.`;
}

function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'a list';
  if (typeof value === 'string') return value.length === 0 ? 'an empty string' : 'a string';
  if (typeof value === 'number') return `the number ${value}`;
  if (typeof value === 'object') return 'an object';
  return typeof value === 'undefined' ? 'undefined' : `a ${typeof value}`;
}
