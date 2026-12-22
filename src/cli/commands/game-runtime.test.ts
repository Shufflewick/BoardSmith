import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildRuntimeBundle, cliSourceFile } from './game-runtime.js';
import { toPosix } from '../lib/posix-path.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';

const REPO = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..'));

function game(install: (target: string) => void): string {
  const dir = tempTree('boardsmith-one-engine-');
  mkdirSync(join(dir, 'src', 'rules'), { recursive: true });
  writeFileSync(join(dir, 'src', 'rules', 'index.ts'), `export { rulesFor } from 'boardsmith/stepped';\n`);
  mkdirSync(join(dir, 'node_modules'));
  install(join(dir, 'node_modules', 'boardsmith'));
  return dir;
}

// Copied once here, at the top, where no test timeout applies.
const otherInstall = realpathSync(tempTree('boardsmith-other-install-'));
cpSync(join(REPO, 'package.json'), join(otherInstall, 'package.json'));
cpSync(join(REPO, 'src'), join(otherInstall, 'src'), {
  recursive: true,
  filter: (path) => !/\.test(-helper)?\.[cm]?[jt]s$|__fixtures__/.test(path),
});

const linkedToThisCheckout = game((target) => symlinkSync(REPO, target, 'dir'));
const linkedToOtherInstall = game((target) => symlinkSync(otherInstall, target, 'dir'));
// The same checkout in other letter case, which a case-insensitive file system resolves to one directory.
const miscasedRepo = REPO.toLowerCase() === REPO ? REPO.toUpperCase() : REPO.toLowerCase();
const caseInsensitive = existsSync(miscasedRepo);
const linkedToThisCheckoutMiscased = game((target) => symlinkSync(miscasedRepo, target, 'dir'));

const cliSide = `export { isSameOrInside } from ${JSON.stringify(toPosix(cliSourceFile('lib/path-inside.ts')))};`;

function bundle(project: string, exports: string[]): Promise<unknown> {
  return buildRuntimeBundle({
    rulesPath: join(project, 'src', 'rules'),
    tempDir: tempTree('boardsmith-one-engine-build-'),
    name: 'one-engine',
    context: 'standalone',
    exports,
  }).then(() => undefined, (error: unknown) => error);
}

// Each bundle builds the engine, so all are built here, where no test timeout applies (#1127).
const thisInstall = await bundle(linkedToThisCheckout, [cliSide]);
const thisInstallMiscased = caseInsensitive ? await bundle(linkedToThisCheckoutMiscased, [cliSide]) : undefined;
const otherInstallRefusal = await bundle(linkedToOtherInstall, [cliSide]);
const otherInstallRulesOnly = await bundle(linkedToOtherInstall, []);
// esbuild's service keeps the directory it started in, so a build after a chdir must still be checked (#1732).
const startDir = process.cwd();
process.chdir(tempTree('boardsmith-elsewhere-'));
const otherInstallRefusalAfterChdir = await bundle(linkedToOtherInstall, [cliSide]).finally(() => process.chdir(startDir));

describe('buildRuntimeBundle: one boardsmith per bundle (#696)', () => {
  it('builds CLI-side source with rules that use this same install', () => {
    expect(thisInstall).toBeUndefined();
  });

  it.skipIf(!caseInsensitive)('treats a link to this checkout in other letter case as this same install', () => {
    expect(thisInstallMiscased).toBeUndefined();
  });

  it('refuses to build CLI-side source with rules that use another install, naming both', () => {
    expect(otherInstallRefusal).toBeInstanceOf(Error);
    expect((otherInstallRefusal as Error).message).toContain(
      `This game's rules import boardsmith from ${otherInstall}, but this boardsmith command runs from ${REPO}`,
    );
    expect((otherInstallRefusal as Error).message).toContain(`npm install ${REPO}`);
  });

  it('refuses rules from another install after the process changes directory', () => {
    expect(otherInstallRefusalAfterChdir).toBeInstanceOf(Error);
    expect((otherInstallRefusalAfterChdir as Error).message).toContain(`npm install ${REPO}`);
  });

  it('still builds rules alone from another install, since nothing of the CLI is in that bundle', () => {
    expect(otherInstallRulesOnly).toBeUndefined();
  });
});

// On the line that opens the setup, so the column is wrong if the build adds anything before the crash.
const CRASH_LINE = `export const game = { schema: { kind: 'schema' }, moves: {}, setup() { const deck: any = undefined; return deck.cards.length; } };`;
const crashingGame = tempTree('boardsmith-crash-');
mkdirSync(join(crashingGame, 'src', 'rules'), { recursive: true });
writeFileSync(join(crashingGame, 'src', 'rules', 'index.ts'), `// A game that crashes as it sets up.\n${CRASH_LINE}\n`);
const crashingTempDir = tempTree('boardsmith-crash-build-');
// In plain node, as designers run it: vitest formats stacks itself, with its own source maps and / on Windows (#2130).
const PRINT_CRASH = `
  import { loadSteppedGame } from ${JSON.stringify(pathToFileURL(cliSourceFile('commands/game-runtime.ts')).href)};
  // tsx turns source maps on, which an installed boardsmith runs without.
  process.setSourceMapsEnabled(false);
  const [rulesPath, tempDir] = process.argv.slice(1);
  const game = await loadSteppedGame(rulesPath, tempDir, 'monorepo');
  try {
    game.setup();
  } catch (error) {
    process.stdout.write(error.stack);
  }
`;
const crashStack = execFileSync(
  process.execPath,
  ['--import', 'tsx', '--input-type=module', '-e', PRINT_CRASH, join(crashingGame, 'src', 'rules'), crashingTempDir],
  { cwd: REPO, encoding: 'utf8' },
);

describe('loadSteppedGame: a crash names the line in the game it came from (#1103)', () => {
  it("throws with a stack at the game's own source line and column, not the bundle's", () => {
    const column = CRASH_LINE.indexOf('deck.cards') + 'deck.'.length + 1;
    expect(crashStack).toContain(`${join(realpathSync(crashingGame), 'src', 'rules', 'index.ts')}:2:${column})`);
  });

  it("keeps the map to its line mappings, without a copy of every source file's text", () => {
    // boardsmith dev imports a new bundle on every rules save and Node never unloads the old ones.
    const bundled = readFileSync(join(realpathSync(crashingTempDir), 'stepped-game-bundle.mjs'), 'utf8');
    const inline = /\/\/# sourceMappingURL=data:application\/json;base64,(\S+)\s*$/.exec(bundled);
    expect(inline).not.toBeNull();
    const map = JSON.parse(Buffer.from(inline![1], 'base64').toString('utf8'));
    expect(map.mappings.length).toBeGreaterThan(0);
    expect(map.sourcesContent).toBeUndefined();
  });
});
