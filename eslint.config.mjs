import parser from '@typescript-eslint/parser';
import plugin from '@typescript-eslint/eslint-plugin';

const ownKeyMessage =
  'A name like "toString" or "constructor" is found on every object\'s prototype, so this finds the built-in for a key the ' +
  'record does not hold, and a write through it lands on an object every game shares (#1900). Use ownValue or setOwnValue ' +
  'from src/utils/own-key.ts, or Object.hasOwn.';
const ownKeyRules = [
  { selector: "BinaryExpression[operator='in'][left.type!='Literal'][left.type!='PrivateIdentifier']", message: ownKeyMessage },
  { selector: "AssignmentExpression[operator='??='][left.computed=true][left.property.type!='Literal']", message: ownKeyMessage },
];

const crossCopyRules = [{
  selector: "BinaryExpression[operator='instanceof'][right.name=/^(WorldRefusal|BotRunRefusedError|GameOptionSelectionError)$/]",
  message:
    'A game\'s bundle carries its own engine, so an error it throws is an instance of its copy of this class, not this one, ' +
    'and instanceof answers false (#1947). Use isWorldRefusal, isBotRunRefusedError or isGameOptionSelectionError.',
}];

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
      'no-restricted-syntax': ['error', ...crossCopyRules],
    },
  },
  {
    files: ['src/engine/**/*.ts', 'src/session/**/*.ts', 'src/runtime/**/*.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...crossCopyRules, ...ownKeyRules],
    },
  },
  {
    files: ['src/engine/element/**/*.ts', 'src/engine/player/**/*.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...crossCopyRules, ...ownKeyRules, {
        selector: 'PropertyDefinition[value=null][declare=false]:not([key.type="PrivateIdentifier"])',
        message:
          'A class field with no initializer exists on a new element only when its compiler defines class fields, and Vite compiles ' +
          'BoardSmith without that when a game installs it, so create() would refuse the attribute there (#1786). ' +
          'Give it an initializer in place: `= undefined` for an optional field, `= undefined!` for one assigned later.',
      }],
    },
  },
  {
    files: ['src/session/snapshot-session-host.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{
          group: ['../engine/*', '../engine/**', '../runtime/*', '../runtime/**', './utils.js', './move-summary.js', './game-status.js'],
          allowTypeImports: true,
          message:
            'The platform runs this host against a game whose bundle carries its own engine, maybe another version, so the host ' +
            'reads the game only from the status executeOp reports and never runs engine code on a snapshot (#1947).',
        }],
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
