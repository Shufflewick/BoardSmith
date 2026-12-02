import { RuleTester } from 'eslint';
import tseslintParser from '@typescript-eslint/parser';
import rule from './no-silent-dispatch-fallthrough.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslintParser,
    parserOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
  },
});

ruleTester.run('no-silent-dispatch-fallthrough', rule, {
  valid: [
    {
      code: `
        for (const card of cards) {
          switch (card.type) {
            case 'draw': outcomes.push(draw(card)); break;
            default: outcomes.push(unhandled(card));
          }
        }
      `,
    },
    {
      code: `
        for (const card of cards) {
          if (card.type === 'draw') { draw(card); continue; }
          if (card.type === 'play') { play(card); continue; }
          else { outcomes.push(refuse(card)); }
        }
      `,
    },
    {
      code: `
        for (const card of cards) {
          if (card.spent) continue;
          if (!card.owner) continue;
          outcomes.push(resolve(card));
        }
      `,
    },
    {
      code: `
        for (const card of cards) {
          seen.push(card);
          if (card.spent) { skipped.push(card); continue; }
        }
      `,
    },
    {
      code: `
        for (const card of cards) {
          if (card.type === 'draw') { draw(card); continue; }
          if (card.type === 'play') { play(card); continue; }
          outcomes.push(unhandled(card));
        }
      `,
    },
  ],

  invalid: [
    {
      code: `
        for (const card of cards) {
          log(\`resolving \${card.name}\`);
          if (card.type === 'draw') { draw(card); continue; }
          if (card.type === 'play') { play(card); continue; }
        }
      `,
      errors: [{ messageId: 'silentFallthrough' }],
    },
    {
      code: `
        while (queue.length) {
          const job = queue.shift();
          if (job.kind === 'a') { runA(job); continue; }
          if (job.kind === 'b') { runB(job); continue; }
        }
      `,
      errors: [{ messageId: 'silentFallthrough' }],
    },
    {
      code: `
        for (let i = 0; i < items.length; i++) {
          if (items[i].kind === 'a') { runA(items[i]); continue; }
          if (items[i].kind === 'b') { runB(items[i]); continue; }
          if (items[i].kind === 'c') { runC(items[i]); continue; }
        }
      `,
      errors: [{ messageId: 'silentFallthrough' }],
    },
    {
      code: `
        for (const card of cards) {
          if (card.type === 'draw') continue;
          if (card.type === 'play') continue;
        }
      `,
      errors: [{ messageId: 'silentFallthrough' }],
    },
  ],
});
