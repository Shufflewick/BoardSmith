import { RuleTester } from 'eslint';
import tseslintParser from '@typescript-eslint/parser';
import rule from './whole-number-math.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslintParser,
    parserOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  },
});

ruleTester.run('whole-number-math', rule, {
  valid: [
    { code: `const x = a + b * 3 - c % 4;` },
    { code: `const big = 1e3;` },
    { code: `const half = Math.trunc(size / 2);` },
    { code: `const cell = Math.floor((x + offset) / 100);` },
    { code: `const up = Math.ceil(a / b); const near = Math.round(a / b);` },
    { code: `const v = Math.max(Math.abs(a), Math.min(b, c), Math.sign(d), Math.imul(e, f), Math.clz32(g));` },
    { code: `const { floor, trunc } = Math;` },
    { code: `const v = globalThis.Math.floor(a / b);` },
    { code: `const Math = makeFixedMath(); Math.sin(angle);` },
    { code: `const n = parseInt(text, 10);` },
    { code: `const bits = 1n << 40n;` },
    { code: `type Angle = ReturnType<typeof Math.sin>;` },
    { code: `type Half = 0.5; let speed: 1.5 | 2;` },
    { code: `const max = Number.MAX_SAFE_INTEGER; const ok = Number.isInteger(x);` },
  ],
  invalid: [
    { code: `const speed = 1.5;`, errors: [{ messageId: 'fraction' }] },
    { code: `const tiny = 1e-3;`, errors: [{ messageId: 'fraction' }] },
    { code: `const half = size / 2;`, errors: [{ messageId: 'division' }] },
    { code: `const cell = Math.floor(x / 100 + 1);`, errors: [{ messageId: 'division' }] },
    { code: `const cell = Math.abs(x / 100);`, errors: [{ messageId: 'division' }] },
    { code: `const cell = floor(x / 100);`, errors: [{ messageId: 'division' }] },
    { code: `total /= count;`, errors: [{ messageId: 'division' }] },
    { code: `const area = side ** 2;`, errors: [{ messageId: 'power' }] },
    { code: `area **= 2;`, errors: [{ messageId: 'power' }] },
    { code: `const d = Math.sqrt(dx * dx + dy * dy);`, errors: [{ messageId: 'mathMember', data: { name: 'sqrt' } }] },
    { code: `const y = Math.sin(angle);`, errors: [{ messageId: 'mathMember', data: { name: 'sin' } }] },
    { code: `const p = Math.pow(2, 10);`, errors: [{ messageId: 'mathMember', data: { name: 'pow' } }] },
    { code: `const turn = Math.PI;`, errors: [{ messageId: 'mathMember', data: { name: 'PI' } }] },
    { code: `const { cos } = Math;`, errors: [{ messageId: 'mathMember', data: { name: 'cos' } }] },
    { code: `const y = globalThis.Math.atan2(dy, dx);`, errors: [{ messageId: 'mathMember', data: { name: 'atan2' } }] },
    { code: `const tiny = Number.EPSILON;`, errors: [{ messageId: 'numberMember', data: { name: 'EPSILON' } }] },
    { code: `const { MIN_VALUE } = Number;`, errors: [{ messageId: 'numberMember', data: { name: 'MIN_VALUE' } }] },
    { code: `const M = Math; M.sqrt(x);`, errors: [{ messageId: 'mathAlias' }] },
    { code: `const d = Math[name](x);`, errors: [{ messageId: 'mathAlias' }] },
    { code: `const { ...m } = Math;`, errors: [{ messageId: 'mathAlias' }] },
    { code: `const v = parseFloat(text);`, errors: [{ messageId: 'parseFloat' }] },
    { code: `const v = Number.parseFloat(text);`, errors: [{ messageId: 'parseFloat' }] },
    {
      code: `const half = size / 2;`,
      errors: [{ message: /Math\.trunc\(a \/ b\)/ }],
    },
  ],
});
