import { RuleTester } from 'eslint';
import tseslintParser from '@typescript-eslint/parser';
import rule from './no-nondeterministic.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslintParser,
    parserOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  },
});

ruleTester.run('no-nondeterministic', rule, {
  valid: [
    { code: `const roll = random.nextInt(6) + 1;` },
    { code: `const total = Math.max(a, b) + Math.floor(c);` },
    { code: `const start = new Date(0);` },
    { code: `const parsed = new Date('2020-01-01T00:00:00Z');` },
    { code: `const when = game.settings.startedAt;` },
    { code: `const value = rng.random();` },
    { code: `const random = () => 4; random();` },
    { code: `function roll(Math) { return Math.random(); }` },
    { code: `const Date = makeClock(); Date.now();` },
    { code: `const d = new globalThis.Date(0);` },
    { code: `function f(d: Date) {}` },
    { code: `type Rng = typeof Math.random;` },
  ],
  invalid: [
    { code: `const r = Math.random; r();`, errors: [{ messageId: 'noMathRandom' }] },
    { code: `const { random } = Math;`, errors: [{ messageId: 'noMathRandom' }] },
    { code: `Math['random']();`, errors: [{ messageId: 'noMathRandom' }] },
    { code: `globalThis.Math.random();`, errors: [{ messageId: 'noMathRandom' }] },
    { code: `const now = Date();`, errors: [{ messageId: 'noNewDate' }] },
    // Called without new, Date ignores its argument and returns the current time.
    { code: `const now = Date(0);`, errors: [{ messageId: 'noNewDate' }] },
    { code: `const now = new globalThis.Date();`, errors: [{ messageId: 'noNewDate' }] },
    { code: `const id = self.crypto.randomUUID();`, errors: [{ messageId: 'noCryptoRandom' }] },
    { code: `const { now } = Date;`, errors: [{ messageId: 'noDateNow' }] },
    {
      code: `const roll = Math.random();`,
      errors: [{ messageId: 'noMathRandom' }],
    },
    {
      code: `const now = Date.now();`,
      errors: [{ messageId: 'noDateNow' }],
    },
    {
      code: `const now = new Date();`,
      errors: [{ messageId: 'noNewDate' }],
    },
    {
      code: `const id = crypto.randomUUID();`,
      errors: [{ messageId: 'noCryptoRandom' }],
    },
    {
      code: `crypto.getRandomValues(new Uint8Array(8));`,
      errors: [{ messageId: 'noCryptoRandom' }],
    },
    {
      code: `const t = performance.now();`,
      errors: [{ messageId: 'noPerformanceNow' }],
    },
    {
      code: `const roll = Math.random();`,
      errors: [{ message: /the `random` the engine passes your rules/ }],
    },
    {
      code: `
        class MyGame extends Game {
          setup() {
            this.deck.sort(() => Math.random() - 0.5);
          }
        }
      `,
      errors: [{ messageId: 'noMathRandom' }],
    },
    {
      code: `const a = Math.random(); const b = Date.now(); const c = new Date();`,
      errors: [
        { messageId: 'noMathRandom' },
        { messageId: 'noDateNow' },
        { messageId: 'noNewDate' },
      ],
    },
  ],
});
