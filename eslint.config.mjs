import parser from '@typescript-eslint/parser';
import plugin from '@typescript-eslint/eslint-plugin';

const POST_MESSAGE_AS_STATEMENT = ['ArrowFunctionExpression', 'ReturnStatement'].flatMap((tail) => [`${tail} > CallExpression`, `${tail} > ChainExpression > CallExpression`]).map((call) => ({
  selector: `${call}[callee.property.name='postMessage']`,
  message: "Call postMessage as a statement, not as what a function returns: WebKit's tail calls can drop the caller, and the message then arrives with event.source set to the receiving window, which the page drops as not its host's (#2163).",
}));

export default [
  // Global ignores (must be a separate config object)
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/*.d.ts',
      '**/*.test.ts',
      '**/games/**',
    ],
  },
  // TypeScript files config
  {
    files: ['src/**/*.ts'],
    languageOptions: {
      parser,
      parserOptions: {
        projectService: true,
      },
    },
    plugins: {
      '@typescript-eslint': plugin,
    },
    rules: {
      '@typescript-eslint/no-shadow': 'error',
      '@typescript-eslint/return-await': ['error', 'error-handling-correctness-only'],
      'no-restricted-syntax': ['error', ...POST_MESSAGE_AS_STATEMENT],
    },
  },
  {
    files: ['src/stepped/**/*.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...POST_MESSAGE_AS_STATEMENT, {
        selector: 'NewExpression[callee.name=/^Weak(Map|Set)$/]:not(:function *):not([typeArguments.params.0.typeName.name=/^(Schema|GameRules)$/])',
        message: 'A module-wide weak table with an entry per state object stalls a large world, because V8 slows down sharply as the table grows (#2260). Mark the object with a private class field, as Checked in src/stepped/state.ts does; only a table keyed by a Schema or GameRules, one per game, may stay, with that type written on the call: new WeakMap<Schema<unknown>, ...>().',
      }],
    },
  },
  {
    files: [
      'src/cli/commands/verify-*.ts',
      'src/cli/commands/chunk-signoff.ts',
      'src/cli/commands/chunk-gate-transition.ts',
      'src/cli/lib/verify-result.ts',
    ],
    ignores: ['**/*.test-helper.ts'],
    rules: {
      'no-restricted-properties': ['error',
        ...['writeFile', 'writeFileSync', 'appendFile', 'appendFileSync', 'createWriteStream'].map((property) => ({
          property,
          message: 'Write verify ledger files with atomicWriteFile from src/cli/lib/atomic-write-file.ts, so a crash mid-write cannot leave a truncated ledger.',
        })),
      ],
      'no-restricted-imports': ['error', {
        paths: ['fs', 'node:fs', 'fs/promises', 'node:fs/promises'].map((name) => ({
          name,
          importNames: ['writeFile', 'writeFileSync', 'appendFile', 'appendFileSync', 'createWriteStream'],
          message: 'Write verify ledger files with atomicWriteFile from src/cli/lib/atomic-write-file.ts, so a crash mid-write cannot leave a truncated ledger.',
        })),
      }],
    },
  },
];
