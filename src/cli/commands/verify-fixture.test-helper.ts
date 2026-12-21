import { join } from 'node:path';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { linkGameModules } from '../../testing/installed-modules.test-helper.js';
import { GAME_VITE_CONFIG } from '../lib/test-run-scope.js';
import { steppedScaffoldFiles } from '../lib/stepped-scaffold.js';
import { commitAll, git, initRepo, writeFiles as write } from '../lib/verify-result.test-helper.js';
import { makeChunkProject } from './chunk-project.test-helper.js';
import { recordSignoff } from './chunk-signoff.js';
import { VERIFY_CHECKS } from './verify.js';

export async function repo(files: Record<string, string>): Promise<string> {
  const tree = tempTree('bs-verify-');
  const dir = join(tree, 'game');
  await write(dir, { '.gitignore': '.boardsmith/\nnode_modules\n', ...files });
  initRepo(dir);
  commitAll(dir, 'base');
  return dir;
}

const RULES = `export function bid(high: number, offer: number): boolean {
  return offer > high;
}
`;

const BID_TEST = `import { it, expect } from 'vitest';
import { bid } from '../src/rules';
it('a higher offer wins', () => { expect(bid(3, 4)).toBe(true); });
it('an equal offer loses', () => { expect(bid(3, 3)).toBe(false); });
`;

export const FEE_TEST = `import { it, expect } from 'vitest';
import { fee } from '../src/rules';
it('the fee is twice the price', () => { expect(fee(3)).toBe(6); });
`;

const TSCONFIG = JSON.stringify({
  compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', noEmit: true, skipLibCheck: true },
  include: ['src', 'tests'],
});

export async function gameOnBranch(breakBid: boolean): Promise<string> {
  const tree = tempTree('bs-verify-game-');
  const dir = await makeChunkProject(tree, [{ slug: 'deal' }]);
  await write(dir, {
    '.gitignore': '.boardsmith/\nnode_modules\n',
    // An ES module package, as `boardsmith init` writes it, so its config can import boardsmith.
    'package.json': '{ "type": "module" }\n',
    'boardsmith.json': JSON.stringify({ name: 'fixture', backend: 'table', paths: { rules: 'src/game' } }),
    'vite.config.ts': GAME_VITE_CONFIG,
    'tsconfig.json': TSCONFIG,
    'src/game/index.ts': steppedScaffoldFiles('Fixture')[0].content,
    'tests/game.test.ts': steppedScaffoldFiles('Fixture')[1].content.replace('../src/rules/index.js', '../src/game/index.js'),
    'src/rules.ts': RULES,
    'tests/bid.test.ts': BID_TEST,
  });
  linkGameModules(dir);
  initRepo(dir);
  commitAll(dir, 'base');
  git(dir, 'checkout', '-q', '-b', 'chunk/deal');
  await write(dir, {
    'src/rules.ts':
      (breakBid ? RULES.replace('offer > high', 'offer >= high') : RULES) +
      'export function fee(price: number): number {\n  return price * 2;\n}\n',
    'tests/fee.test.ts': FEE_TEST,
  });
  commitAll(dir, 'chunk-deal/build');
  return dir;
}

export const CHECKS = {
  ...VERIFY_CHECKS,
  build: async () => ({ passed: true, summary: 'stood in for by the fixture' }),
  validate: async () => ({ passed: true, summary: 'stood in for by the fixture' }),
};

export const signoff = (project: string) =>
  recordSignoff('deal', { project, by: 'Jane Designer', observed: '1,2', now: new Date('2026-09-29T12:00:00Z') });

export function dirtiesTheTree<T extends object>(dir: string, checks: T): T {
  return {
    ...checks,
    build: async () => {
      await write(dir, { 'notes.md': 'written while verify ran\n' });
      return { passed: true, summary: 'stood in for by the fixture' };
    },
  };
}

export function countingChecks() {
  const ran: string[] = [];
  const stub = (name: string) => async () => {
    ran.push(name);
    return { passed: true, summary: `${name} stood in for by the fixture` };
  };
  const checks = {
    test: stub('test'),
    typecheck: stub('typecheck'),
    build: stub('build'),
    validate: stub('validate'),
    verbs: stub('verbs'),
  };
  return { ran, checks };
}

