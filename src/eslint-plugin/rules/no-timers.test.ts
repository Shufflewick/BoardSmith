import { RuleTester } from 'eslint';
import tseslintParser from '@typescript-eslint/parser';
import rule from './no-timers.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslintParser,
    parserOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  },
});

ruleTester.run('no-timers', rule, {
  valid: [
    { code: `game.finish([winner]);` },
    { code: `const handler = () => {}; const name = 'setTimeout';` },
    { code: `const result = await Promise.resolve(1);` },
    { code: `clearTimeout(handle);` },
    { code: `scheduler.setTimeout(turnOrder);` },
    { code: `this.clock.setInterval(4);` },
    { code: `function run(setTimeout) { setTimeout(go, 1); }` },
    { code: `let t: ReturnType<typeof setTimeout>;` },
  ],
  invalid: [
    { code: `const later = setTimeout; later(go, 1);`, errors: [{ messageId: 'noSetTimeout' }] },
    { code: `globalThis['setInterval'](go, 1);`, errors: [{ messageId: 'noSetInterval' }] },
    { code: `setTimeout.call(null, go, 1);`, errors: [{ messageId: 'noSetTimeout' }] },
    { code: `setTimeout(() => {}, 100);`, errors: [{ messageId: 'noSetTimeout' }] },
    { code: `setInterval(() => {}, 100);`, errors: [{ messageId: 'noSetInterval' }] },
    { code: `setImmediate(() => {});`, errors: [{ messageId: 'noSetImmediate' }] },
    { code: `requestAnimationFrame(() => {});`, errors: [{ messageId: 'noRAF' }] },

    { code: `window.setTimeout(() => {}, 0);`, errors: [{ messageId: 'noSetTimeout' }] },
    { code: `globalThis.setInterval(() => {}, 0);`, errors: [{ messageId: 'noSetInterval' }] },
    { code: `global.setImmediate(() => {});`, errors: [{ messageId: 'noSetImmediate' }] },
    { code: `window.requestAnimationFrame(() => {});`, errors: [{ messageId: 'noRAF' }] },

    {
      code: `
        class MyGame extends Game {
          endTurn() {
            setTimeout(() => this.advance(), 500);
          }
        }
      `,
      errors: [{ messageId: 'noSetTimeout' }],
    },

    {
      code: `setTimeout(a, 1); setInterval(b, 2);`,
      errors: [{ messageId: 'noSetTimeout' }, { messageId: 'noSetInterval' }],
    },
  ],
});
