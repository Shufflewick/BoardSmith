import type { ESLint, Linter } from 'eslint';
import noNetwork from './rules/no-network.js';
import noFilesystem from './rules/no-filesystem.js';
import noTimers from './rules/no-timers.js';
import noNondeterministic from './rules/no-nondeterministic.js';
import noEval from './rules/no-eval.js';
import noElementIdentityComparison from './rules/no-element-identity-comparison.js';
import noElementArrayState from './rules/no-element-array-state.js';
import noSilentDispatchFallthrough from './rules/no-silent-dispatch-fallthrough.js';
import noEngineFieldShadow from './rules/no-engine-field-shadow.js';
import wholeNumberMath from './rules/whole-number-math.js';

const base = {
  meta: {
    name: 'eslint-plugin-boardsmith',
    version: '0.0.1',
  },

  rules: {
    'no-network': noNetwork,
    'no-filesystem': noFilesystem,
    'no-timers': noTimers,
    'no-nondeterministic': noNondeterministic,
    'no-eval': noEval,
    'no-element-identity-comparison': noElementIdentityComparison,
    'no-element-array-state': noElementArrayState,
    'no-silent-dispatch-fallthrough': noSilentDispatchFallthrough,
    'no-engine-field-shadow': noEngineFieldShadow,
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
   * Enforced only for code that runs inside the executor sandbox: the rules
   * bundle and any shared modules it imports. The executor must be deterministic
   * and synchronous so a restored state plays on exactly as it did, for undo and
   * for the bot's search. Not applied to the UI, which runs in the browser and
   * cannot affect game state, so timers and randomness there are legitimate.
   */
  determinism: ['no-timers', 'no-nondeterministic'],
  /**
   * Two anti-patterns that corrupt undo, restore and MCTS exploration without tripping the rules
   * above: comparing `GameElement` instances by `===` (identity is not stable across
   * clone/restore) and persisting a raw element array as game state (a second copy of the element
   * tree that drifts from it).
   */
  identity: ['no-element-identity-comparison', 'no-element-array-state'],
  /**
   * A per-item dispatch written as a chain of `if (...) { ...; continue; }` with nothing after it
   * resolves an unmatched item to nothing: no outcome, no refusal, no record.
   */
  silence: ['no-silent-dispatch-fallthrough'],
  /**
   * The names the engine owns on every Game. A zone called `pile` works until the first
   * restore, then silently reads the engine's container instead.
   */
  ownership: ['no-engine-field-shadow'],
  /**
   * Enforced only by `configs.realtime`, for real-time game rules (`boardsmith/realtime`):
   * whole numbers only, so every browser running the same steps computes the same state.
   * Table games use fractions legitimately (`game.random() * 6`).
   */
  wholeNumber: ['whole-number-math'],
} as const satisfies Record<string, readonly RuleName[]>;

function ruleLevels(names: readonly RuleName[], level: Linter.RuleSeverity): Linter.RulesRecord {
  return Object.fromEntries(names.map((name) => [`boardsmith/${name}`, level]));
}

const { wholeNumber, ...tableGroups } = ruleGroups;

const recommended = [
  {
    name: 'boardsmith/recommended',
    plugins: { boardsmith: base },
    rules: ruleLevels(Object.values(tableGroups).flat(), 'error'),
  },
  {
    name: 'boardsmith/recommended-ui',
    files: ['src/ui/**'],
    rules: ruleLevels(ruleGroups.determinism, 'off'),
  },
] satisfies Linter.Config[];

const plugin = Object.assign(base, {
  configs: {
    recommended,
    realtime: [
      ...recommended,
      { name: 'boardsmith/realtime', rules: ruleLevels(wholeNumber, 'error') },
      { name: 'boardsmith/realtime-ui', files: ['src/ui/**'], rules: ruleLevels(wholeNumber, 'off') },
    ] satisfies Linter.Config[],
  },
}) satisfies ESLint.Plugin;

export default plugin;
