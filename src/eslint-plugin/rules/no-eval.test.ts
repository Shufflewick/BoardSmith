import { RuleTester } from 'eslint';
import tseslintParser from '@typescript-eslint/parser';
import rule from './no-eval.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslintParser,
    parserOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  },
});

ruleTester.run('no-eval', rule, {
  valid: [
    { code: `const add = (a, b) => a + b; const sum = add(1, 2);` },
    { code: `const data = JSON.parse(text);` },
    { code: `const result = calculator.evaluate('1+1');` },
    { code: `function Function2() {}` },
    { code: `const calc = { eval: (s) => s }; calc.eval('1');` },
    { code: `const isFn = value instanceof Function;` },
  ],
  invalid: [
    { code: `globalThis.eval('1');`, errors: [{ messageId: 'noEval' }] },
    { code: `const run = eval; run('1');`, errors: [{ messageId: 'noEval' }] },
    { code: `new globalThis.Function('a');`, errors: [{ messageId: 'noFunction' }] },
    { code: `eval('1 + 1');`, errors: [{ messageId: 'noEval' }] },
    { code: `const fn = new Function('a', 'return a');`, errors: [{ messageId: 'noFunction' }] },
    { code: `const fn = Function('a', 'return a');`, errors: [{ messageId: 'noFunction' }] },
    {
      code: `
        class MyGame extends Game {
          applyRule(source) {
            return eval(source);
          }
        }
      `,
      errors: [{ messageId: 'noEval' }],
    },
    {
      code: `eval('a'); new Function('b');`,
      errors: [{ messageId: 'noEval' }, { messageId: 'noFunction' }],
    },
    { code: `eval('x');`, errors: [{ message: /security risk/ }] },
  ],
});
