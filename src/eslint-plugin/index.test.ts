import { describe, it, expect } from 'vitest';
import { Linter } from 'eslint';
import tseslintParser from '@typescript-eslint/parser';
import plugin, { ruleGroups } from './index.js';
import { enabledRules } from './enabled-rules.test-helper.js';

const { rules, configs } = plugin;

const RULE_NAMES = [
  'no-network',
  'no-filesystem',
  'no-timers',
  'no-nondeterministic',
  'no-eval',
  'no-silent-dispatch-fallthrough',
  'whole-number-math',
];
const REALTIME_ONLY = ['whole-number-math'];
const TABLE_RULES = RULE_NAMES.filter((name) => !REALTIME_ONLY.includes(name));

const recommended = () => configs.recommended[0];

describe('plugin metadata', () => {
  it('identifies itself so ESLint can report which plugin flagged a problem', () => {
    expect(plugin.meta.name).toBe('@boardsmith/engine/eslint-plugin');
    expect(plugin.meta.version).toBeTruthy();
  });
});

describe('rules export', () => {
  it('ships exactly the documented rule set', () => {
    expect(Object.keys(rules).sort()).toEqual([...RULE_NAMES].sort());
  });

  it('declares every rule a problem, not a stylistic suggestion', () => {
    for (const [name, rule] of Object.entries(rules)) {
      expect(rule.meta!.type, `${name} is not typed 'problem'`).toBe('problem');
    }
  });

  it('gives every rule an empty options schema, so none takes configuration', () => {
    for (const [name, rule] of Object.entries(rules)) {
      expect(rule.meta!.schema, `${name} declares options`).toEqual([]);
    }
  });
});

describe('recommended config', () => {
  it('is a flat config with a name ESLint can report', () => {
    expect(recommended().name).toBe('@boardsmith/engine/recommended');
  });

  it('registers the plugin under the name of the package', () => {
    // Flat config takes an object here, not ESLint 8's string array; otherwise no @boardsmith/engine/* rule resolves.
    expect(recommended().plugins?.['@boardsmith/engine']).toBe(plugin);
  });

  it('turns on every rule the plugin ships except the real-time ones', () => {
    expect(Object.keys(recommended().rules).sort())
      .toEqual(TABLE_RULES.map((name) => `@boardsmith/engine/${name}`).sort());
  });

  it('sets every rule to error, not warn', () => {
    for (const [name, level] of Object.entries(recommended().rules)) {
      expect(level, `${name} is not an error`).toBe('error');
    }
  });
});

describe('rule groups (#534)', () => {
  it('place every rule the plugin ships in exactly one group', () => {
    const grouped = Object.values(ruleGroups).flat();
    expect([...grouped].sort()).toEqual(Object.keys(rules).sort());
    expect(new Set(grouped).size).toBe(grouped.length);
  });

  it('recommended enables every rule but the real-time ones for rules code, and all but determinism for src/ui', async () => {
    const all = TABLE_RULES.map((name) => `@boardsmith/engine/${name}`).sort();
    expect(await enabledRules(configs.recommended, 'src/rules/game.ts')).toEqual(all);
    const determinism = ruleGroups.determinism.map((name) => `@boardsmith/engine/${name}`);
    expect(await enabledRules(configs.recommended, 'src/ui/App.vue')).toEqual(all.filter((r) => !determinism.includes(r)));
  });

  it('recommended does not report setTimeout in a src/ui file, which boardsmith validate accepts', () => {
    const messages = new Linter().verify(
      'setTimeout(() => {}, 10);',
      [
        { files: ['**/*.ts'], languageOptions: { parser: tseslintParser, parserOptions: { ecmaVersion: 'latest', sourceType: 'module' } } },
        ...configs.recommended,
      ],
      'src/ui/animate.ts',
    );
    expect(messages).toEqual([]);
  });
});

describe('realtime config', () => {
  it('enables every rule for real-time rules code, whole-number math included', async () => {
    const all = RULE_NAMES.map((name) => `@boardsmith/engine/${name}`).sort();
    expect(await enabledRules(configs.realtime, 'src/rules/game.ts')).toEqual(all);
  });

  it('leaves determinism and whole-number math off in src/ui, where drawing between steps needs fractions', async () => {
    const off = [...ruleGroups.determinism, ...ruleGroups.wholeNumber].map((name) => `@boardsmith/engine/${name}`);
    const all = RULE_NAMES.map((name) => `@boardsmith/engine/${name}`).sort();
    expect(await enabledRules(configs.realtime, 'src/ui/Canvas.vue')).toEqual(all.filter((r) => !off.includes(r)));
  });

  it('reports a fraction and Math.random in a real-time game file through the real linter', () => {
    const messages = new Linter().verify(
      `export const game = { step: (state) => ({ x: state.x + 0.5, roll: Math.random() }) };`,
      [
        { files: ['**/*.ts'], languageOptions: { parser: tseslintParser, parserOptions: { ecmaVersion: 'latest', sourceType: 'module' } } },
        ...configs.realtime,
      ],
      'src/rules/game.ts',
    );
    expect(messages.map((m) => m.ruleId).sort()).toEqual(['@boardsmith/engine/no-nondeterministic', '@boardsmith/engine/whole-number-math']);
  });
});

describe('end-to-end through ESLint', () => {
  const lint = (code: string) =>
    new Linter().verify(code, [
      { languageOptions: { parser: tseslintParser, parserOptions: { ecmaVersion: 'latest', sourceType: 'module' } } },
      ...configs.recommended,
    ]);

  it('accepts a well-behaved game file with no complaints', () => {
    expect(lint(`
      export class MyGame extends Game {
        setup() {
          const roll = Math.floor(this.random() * 6) + 1;
          this.deck.shuffle();
        }
      }
    `)).toEqual([]);
  });

  it('catches each forbidden capability through the real linter', () => {
    const cases: Array<[string, string]> = [
      ['no-network', `const r = fetch('/api');`],
      ['no-filesystem', `import fs from 'node:fs';`],
      ['no-timers', `setTimeout(() => {}, 10);`],
      ['no-nondeterministic', `const r = Math.random();`],
      ['no-eval', `eval('1+1');`],
    ];
    for (const [ruleName, code] of cases) {
      const messages = lint(code);
      expect(messages.map((m) => m.ruleId), code).toContain(`@boardsmith/engine/${ruleName}`);
      expect(messages[0].severity, `${ruleName} did not error`).toBe(2);
    }
  });

  it('reports a real, non-empty message for a violation', () => {
    const [message] = lint(`const r = Math.random();`);
    expect(message.message).toContain('Use the `random` the engine passes your rules');
  });

  it('reports every violation in a file, not just the first', () => {
    const messages = lint(`
      import fs from 'node:fs';
      const r = Math.random();
      setTimeout(() => {}, 1);
    `);
    expect(new Set(messages.map((m) => m.ruleId))).toEqual(new Set([
      '@boardsmith/engine/no-filesystem',
      '@boardsmith/engine/no-nondeterministic',
      '@boardsmith/engine/no-timers',
    ]));
  });

  it('points at the offending line', () => {
    const [message] = lint(`const a = 1;\nconst r = Math.random();`);
    expect(message.line).toBe(2);
  });
});
