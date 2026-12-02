import { RuleTester } from 'eslint';
import tseslintParser from '@typescript-eslint/parser';
import rule from './no-filesystem.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslintParser,
    parserOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  },
});

ruleTester.run('no-filesystem', rule, {
  valid: [
    { code: `const saved = game.toJSON();` },
    { code: `import { Buffer } from 'node:buffer';` },
    { code: `const path = board.route(from, to);` },
    { code: `const label = 'fs';` },
    { code: `const x = 1; export { x };` },
    { code: `import A = Board.Space;` },
  ],
  invalid: [
    { code: `import fs from 'fs';`, errors: [{ messageId: 'noFs' }] },
    { code: `import fs from 'node:fs';`, errors: [{ messageId: 'noFs' }] },
    { code: `import fs from 'fs/promises';`, errors: [{ messageId: 'noFs' }] },
    { code: `import path from 'path';`, errors: [{ messageId: 'noPath' }] },
    { code: `import path from 'node:path';`, errors: [{ messageId: 'noPath' }] },
    {
      code: `import { execSync } from 'child_process';`,
      errors: [{ messageId: 'noChildProcess' }],
    },
    { code: `const fs = require('fs');`, errors: [{ messageId: 'noFs' }] },
    { code: `const mod = await import('node:fs');`, errors: [{ messageId: 'noFs' }] },
    { code: 'const mod = await import(`node:fs`);', errors: [{ messageId: 'noFs' }] },
    { code: `export { readFileSync } from 'fs';`, errors: [{ messageId: 'noFs' }] },
    { code: `export { readFileSync } from 'node:fs';`, errors: [{ messageId: 'noFs' }] },
    { code: `export * from 'fs';`, errors: [{ messageId: 'noFs' }] },
    { code: `export * from 'node:fs';`, errors: [{ messageId: 'noFs' }] },
    { code: `import fs = require('fs');`, errors: [{ messageId: 'noFs' }] },
    { code: `import fs = require('node:fs');`, errors: [{ messageId: 'noFs' }] },

    { code: `import os from 'os';`, errors: [{ messageId: 'noOs' }] },
    { code: `import os from 'node:os';`, errors: [{ messageId: 'noOs' }] },

    {
      code: `
        import fs from 'node:fs';
        import path from 'node:path';
      `,
      errors: [{ messageId: 'noFs' }, { messageId: 'noPath' }],
    },
  ],
});
