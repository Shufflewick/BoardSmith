import type { ESLint, Linter } from 'eslint';
import noNetwork from './rules/no-network.js';
import noFilesystem from './rules/no-filesystem.js';
import noTimers from './rules/no-timers.js';
import noNondeterministic from './rules/no-nondeterministic.js';
import noEval from './rules/no-eval.js';
import noSilentDispatchFallthrough from './rules/no-silent-dispatch-fallthrough.js';
import wholeNumberMath from './rules/whole-number-math.js';

const base = {
  meta: {
    name: '@boardsmith/engine/eslint-plugin',
    version: '0.0.1',
  },

  rules: {
    'no-network': noNetwork,
    'no-filesystem': noFilesystem,
    'no-timers': noTimers,
    'no-nondeterministic': noNondeterministic,
    'no-eval': noEval,
    'no-silent-dispatch-fallthrough': noSilentDispatchFallthrough,
    'whole-number-math': wholeNumberMath,
  },
};

type RuleName = keyof typeof base.rules;

/**
 * Which rule guards what. `configs.recommended` is built from every group but
 * `wholeNumber`, and `boardsmith validate` and `boardsmith lint` run it, so a rule added here
 * is enforced everywhere at once. `configs.realtime` adds `wholeNumber`, and they run it instead
 * for a real-time game.
 * Every rule is in exactly one group.
 */
export const ruleGroups = {
  /**
   * Capabilities no game should have wherever its code runs, UI included: network access,
   * filesystem access and eval.
   */
  security: ['no-network', 'no-filesystem', 'no-eval'],
  /**
   * Enforced only for the rules and any shared modules they import, which must be
   * deterministic and synchronous so a restored state plays on exactly as it did.
   * Not applied to the UI, which runs in the browser and
   * cannot affect game state, so timers and randomness there are legitimate.
   */
  determinism: ['no-timers', 'no-nondeterministic'],
  /**
   * A per-item dispatch written as a chain of `if (...) { ...; continue; }` with nothing after it
   * resolves an unmatched item to nothing: no outcome, no refusal, no record.
   */
  silence: ['no-silent-dispatch-fallthrough'],
  /**
   * Enforced only by `configs.realtime`, for real-time game rules (`@boardsmith/engine/realtime`):
   * whole numbers only, so every browser running the same steps computes the same state.
   */
  wholeNumber: ['whole-number-math'],
} as const satisfies Record<string, readonly RuleName[]>;

function ruleLevels(names: readonly RuleName[], level: Linter.RuleSeverity): Linter.RulesRecord {
  return Object.fromEntries(names.map((name) => [`@boardsmith/engine/${name}`, level]));
}

const { wholeNumber, ...tableGroups } = ruleGroups;

const recommended = [
  {
    name: '@boardsmith/engine/recommended',
    plugins: { '@boardsmith/engine': base },
    rules: ruleLevels(Object.values(tableGroups).flat(), 'error'),
  },
  {
    name: '@boardsmith/engine/recommended-ui',
    files: ['src/ui/**'],
    rules: ruleLevels(ruleGroups.determinism, 'off'),
  },
] satisfies Linter.Config[];

const plugin = Object.assign(base, {
  configs: {
    recommended,
    realtime: [
      ...recommended,
      { name: '@boardsmith/engine/realtime', rules: ruleLevels(wholeNumber, 'error') },
      { name: '@boardsmith/engine/realtime-ui', files: ['src/ui/**'], rules: ruleLevels(wholeNumber, 'off') },
    ] satisfies Linter.Config[],
  },
}) satisfies ESLint.Plugin;

export default plugin;
