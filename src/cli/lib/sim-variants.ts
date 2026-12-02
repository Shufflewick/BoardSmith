import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { GameOptionDefinition } from '../../types/protocol.js';

const MAX_VARIANTS = 12;

export interface CompareDimension {
  dimension: string;
  values: string[];
}

export interface Variant {
  label: string;
  policyFlags: string[];
  gameOptionFlags: string[];
  data: Record<string, string>;
}

export function parseCompare(flags: readonly string[] | undefined): CompareDimension[] {
  const dimensions = (flags ?? []).map((flag) => {
    const eq = flag.indexOf('=');
    const values = flag.slice(eq + 1).split(',');
    if (eq < 1 || values.some((value) => value === '')) {
      throw new Error(`--compare takes <dimension>=<value>,<value>,... (e.g. --compare policy=random,greedy), got "${flag}".`);
    }
    const repeated = values.find((value, i) => values.indexOf(value) !== i);
    if (repeated !== undefined) throw new Error(`--compare ${flag} names ${repeated} more than once.`);
    return { dimension: flag.slice(0, eq), values };
  });
  const repeated = dimensions.find((d, i) => dimensions.findIndex((other) => other.dimension === d.dimension) !== i);
  if (repeated !== undefined) {
    throw new Error(`--compare names ${repeated.dimension} more than once. Give all its values in one flag.`);
  }
  const count = dimensions.reduce((product, d) => product * d.values.length, 1);
  if (count > MAX_VARIANTS) {
    throw new Error(
      `--compare gives ${count} variants (every combination of its values), and a run compares at most ${MAX_VARIANTS}. ` +
        'Compare fewer values, or split the question into several runs.',
    );
  }
  return dimensions;
}

function dimensionKind(
  dimension: string,
  declaredOptions: Record<string, GameOptionDefinition> | undefined,
  gameOptionFlags: readonly string[],
): 'policy' | 'option' | 'data' {
  if (dimension === 'policy') return 'policy';
  if (declaredOptions !== undefined && Object.hasOwn(declaredOptions, dimension)) {
    if (gameOptionFlags.some((flag) => flag.startsWith(`${dimension}=`))) {
      throw new Error(`--game-option ${dimension} and --compare ${dimension} both set "${dimension}". Give its values in --compare only.`);
    }
    return 'option';
  }
  if (dimension.includes('/')) return 'data';
  const declared = Object.keys(declaredOptions ?? {});
  throw new Error(
    `--compare ${dimension}: "${dimension}" is not policy, a game option this game declares ` +
      `(${declared.length > 0 ? declared.join(', ') : 'it declares none'}), or a data file path such as src/rules/data/cards.csv.`,
  );
}

const seatsOf = (flag: string) => {
  const seat = /^(\d+)=/.exec(flag)?.[1];
  return seat === undefined ? 'every seat' : `seat ${seat}`;
};

function refusePolicyClash(values: readonly string[], policyFlags: readonly string[]): void {
  for (const value of values) {
    const clash = policyFlags.find((flag) => seatsOf(flag) === seatsOf(value));
    if (clash !== undefined) {
      throw new Error(
        `--compare policy=${value} sets ${seatsOf(value)}, which --policy ${clash} already sets. ` +
          `Give that seat's policies in --compare only.`,
      );
    }
  }
}

export function buildVariants(
  dimensions: readonly CompareDimension[],
  run: { cwd: string; policyFlags: readonly string[]; gameOptionFlags: readonly string[] },
  declaredOptions: Record<string, GameOptionDefinition> | undefined,
): Variant[] {
  let variants: Variant[] = [{ label: '', policyFlags: [...run.policyFlags], gameOptionFlags: [...run.gameOptionFlags], data: {} }];
  for (const { dimension, values } of dimensions) {
    const kind = dimensionKind(dimension, declaredOptions, run.gameOptionFlags);
    if (kind === 'policy') refusePolicyClash(values, run.policyFlags);
    if (kind === 'data') {
      const missing = values.find((value) => !existsSync(resolve(run.cwd, value)));
      if (missing !== undefined) throw new Error(`--compare ${dimension}: ${missing} does not exist.`);
    }
    variants = variants.flatMap((variant) =>
      values.map((value) => ({
        label: [variant.label, `${dimension}=${value}`].filter(Boolean).join(' '),
        policyFlags: kind === 'policy' ? [...variant.policyFlags, value] : variant.policyFlags,
        gameOptionFlags: kind === 'option' ? [...variant.gameOptionFlags, `${dimension}=${value}`] : variant.gameOptionFlags,
        data: kind === 'data' && resolve(run.cwd, value) !== resolve(run.cwd, dimension) ? { ...variant.data, [dimension]: value } : variant.data,
      })),
    );
  }
  return variants;
}
