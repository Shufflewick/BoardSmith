import { expect, it, vi } from 'vitest';
import { existsSync, promises as fs } from 'node:fs';
import { join } from 'node:path';
import { linkGameModules } from '../../testing/installed-modules.test-helper.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { createPipelineProgram } from '../pipeline-cli.js';
import { gameTsConfig } from '../lib/game-tsconfig.test-helper.js';
import { GAME_VITE_CONFIG } from '../lib/test-run-scope.js';
import { commitAll, git, recordPassingVerify, writeFiles } from '../lib/verify-result.test-helper.js';
import { makeChunkProject, readChunk } from './chunk-project.test-helper.js';
import { chunkProvenanceStatusCommand, recordVerifiedAgainst } from './chunk-provenance.js';
import { recordSignoff } from './chunk-signoff.js';

vi.setConfig({ testTimeout: 120_000 });

const helper = 'tests/support/deck.ts';
const deck = 'export const cards = [1, 2];\n';
const slugs = ['deal', 'draw'];
const status = (project: string) => chunkProvenanceStatusCommand({ project, quiet: true });
async function signFix(project: string, ...args: string[]): Promise<void> {
  await createPipelineProgram().exitOverride().parseAsync(['fix-signoff', '--project', project, ...args], { from: 'user' });
}

async function fixBranch(): Promise<string> {
  const tree = tempTree('bs-fix-signoff-');
  const project = await makeChunkProject(tree, slugs.map((slug) => ({
    slug,
    manifest: { [helper]: deck },
    interpretation: '1. **Deal two cards.**\n   > Deal two cards.\n   Source: rulebook/01-deal.md §"Deal"',
  })));
  await writeFiles(project, {
    '.gitignore': '.boardsmith/\nnode_modules\n',
    'boardsmith.json': JSON.stringify({ name: 'cards' }),
    'package.json': JSON.stringify({ type: 'module' }),
    'vite.config.ts': GAME_VITE_CONFIG,
    'tsconfig.json': gameTsConfig(),
    'design/rulebook/01-deal.md': '# Deal\n\nDeal two cards.\n',
  });
  linkGameModules(project);
  for (const slug of slugs) {
    const test = `tests/${slug}.test.ts`;
    await writeFiles(project, {
      [test]: `import { it, expect } from 'vitest';\nimport { cards } from './support/deck';\n` +
        `it('${slug}', () => expect(cards${slug === 'deal' ? '.length' : '[1]'}).toBe(2));\n`,
      [`design/chunks/${slug}/CHUNK.md`]: (await readChunk(project, slug))
        .replace('<!-- | src/...test.ts | 1, 3, 4 | pending / yes | -->', `| ${test} | 1 | yes |`),
    });
    await recordVerifiedAgainst(slug, { project });
    await recordPassingVerify(project, { chunk: slug });
    await recordSignoff(slug, { project, by: 'Jane Designer', observed: '1,2', now: new Date('2026-01-01') });
  }
  commitAll(project, 'Close both chunks');
  git(project, 'checkout', '-q', '-b', 'fix-deck');
  return project;
}

it('vouches for a committed fix to a shared test helper without replacing either designer sign-off', async () => {
  const project = await fixBranch();
  await writeFiles(project, { [helper]: 'export const cards = [3, 2];\n' });
  const commit = commitAll(project, 'Change first card');
  expect((await status(project)).verifiedWithoutSignoff.map((c) => c.slug).sort()).toEqual(slugs);

  await signFix(project);

  const after = await status(project);
  expect(after.verifiedWithoutSignoff).toEqual([]);
  expect(after.signoffSharedEdits).toEqual(slugs.map((slug) => ({
    slug, edits: [{ path: helper, how: 'fixed', coveredBy: commit }],
  })));
  expect(git(project, 'status', '--porcelain').trim()).toBe('?? design/MERGE-SIGNOFFS.md');
  await writeFiles(project, { [helper]: 'export const cards = [4, 2];\n' });
  expect((await status(project)).verifiedWithoutSignoff).toHaveLength(2);
});

it('vouches for a file a fix deleted, and for one a later fix brings back with other content (#2266)', async () => {
  const project = await fixBranch();
  const cards = (rest: string) => Object.fromEntries(slugs.map((slug) => [`tests/${slug}.test.ts`, `import { it, expect } from 'vitest';\nit('${slug}', () => expect(${rest}).toBe(2));\n`]));
  await fs.rm(join(project, helper));
  await writeFiles(project, cards('[1, 2].length'));
  const deleted = commitAll(project, 'Inline the deck and delete the helper');
  expect((await status(project)).verifiedWithoutSignoff).toHaveLength(2);

  await signFix(project);

  expect((await status(project)).verifiedWithoutSignoff).toEqual([]);
  expect((await status(project)).signoffSharedEdits[0]).toEqual({ slug: 'deal', edits: [{ path: helper, how: 'fixed', coveredBy: deleted }] });
  const signed = commitAll(project, 'Record the fix');
  await writeFiles(project, { [helper]: 'export const cards = [5, 2];\n' });
  commitAll(project, 'Bring the deck back');
  expect((await status(project)).verifiedWithoutSignoff).toHaveLength(2);
  await signFix(project, '--base', signed);
  expect((await status(project)).verifiedWithoutSignoff).toEqual([]);
});

it('refuses a fix that moves a signed file to a path no Build Manifest names, as nothing would cover it there (#2266)', async () => {
  const project = await fixBranch();
  const moved = 'tests/support/cards.ts';
  git(project, 'mv', helper, moved);
  await writeFiles(project, Object.fromEntries(slugs.map((slug) => [`tests/${slug}.test.ts`, `import { it, expect } from 'vitest';\nimport { cards } from './support/cards';\nit('${slug}', () => expect(cards.length).toBe(2));\n`])));
  commitAll(project, 'Rename the deck helper');
  await expect(signFix(project)).rejects.toThrow(`The fix moved ${helper} to ${moved}, which no chunk's Build Manifest names, so no sign-off would cover it there. Reopen deal with \`npx --no-install boardsmith-pipeline chunk-reopen deal --reason "<why>"\` and name ${moved} in its "## Build Manifest".`);
  expect((await status(project)).verifiedWithoutSignoff).toHaveLength(2);
});

it('says a signed file cannot be read at the base, not that it was missing there, when git has lost its content (#2266)', async () => {
  const project = await fixBranch();
  const blob = git(project, 'rev-parse', `HEAD:${helper}`).trim();
  await writeFiles(project, { [helper]: 'export const cards = [3, 2];\n' });
  commitAll(project, 'Change first card');
  await fs.rm(join(project, '.git', 'objects', blob.slice(0, 2), blob.slice(2)));
  await expect(signFix(project)).rejects.toThrow(`Cannot read ${helper} at `);
});

it('vouches for a fix whose affected chunks pass their tests even though their claim quotes drifted before it', async () => {
  const project = await fixBranch();
  await writeFiles(project, { 'design/rulebook/01-deal.md': '# Deal\n\nDeal 2 cards.\n' });
  const drifted = commitAll(project, 'Reword the quoted rule');
  await writeFiles(project, { [helper]: 'export const cards = [3, 2];\n' });
  commitAll(project, 'Change first card');

  await signFix(project, '--base', drifted);

  expect((await status(project)).verifiedWithoutSignoff).toEqual([]);
});

it('refuses a fix if an affected chunk has neither tests nor an explicit exemption', async () => {
  const project = await fixBranch();
  await writeFiles(project, {
    [helper]: 'export const cards = [3, 2];\n',
    'design/chunks/draw/CHUNK.md': (await readChunk(project, 'draw')).replace('| tests/draw.test.ts | 1 | yes |', ''),
  });
  commitAll(project, 'Drop the draw tests from the manifest');
  await expect(signFix(project)).rejects.toThrow(/draw.*Spec Manifest.*exempt/s);
  expect(existsSync(join(project, 'design/MERGE-SIGNOFFS.md'))).toBe(false);
});

it('keeps a chunk commit on the chunk sign-off path even when a later fix edits the same file', async () => {
  const project = await fixBranch();
  await writeFiles(project, { [helper]: 'export const cards = [3, 2];\n' });
  const chunkCommit = commitAll(project, 'chunk-draw/build: change the deck');
  await writeFiles(project, { [helper]: 'export const cards = [3, 2];\n\n' });
  commitAll(project, 'Fix whitespace');
  await expect(signFix(project, '--base', chunkCommit)).rejects.toThrow(/deck.ts.*before the fix/s);
  await expect(signFix(project)).rejects.toThrow(/chunk-draw\/build.*chunk-signoff draw/s);
  expect(existsSync(join(project, 'design/MERGE-SIGNOFFS.md'))).toBe(false);
});

it('refuses a fix that also changes how the tests run beyond file collection', async () => {
  const project = await fixBranch();
  await writeFiles(project, {
    [helper]: 'export const cards = [3, 2];\n',
    'vite.config.ts': GAME_VITE_CONFIG.replace('defineGameViteConfig()', 'defineGameViteConfig({ test: { globals: true } })'),
  });
  commitAll(project, 'Change the card and test environment');
  await expect(signFix(project)).rejects.toThrow(/vite.config.ts.*test/i);
  expect(existsSync(join(project, 'design/MERGE-SIGNOFFS.md'))).toBe(false);
});
