import { mkdirSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs';
import { join, dirname, basename, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import {
  generateBoardsmithJson,
  generatePackageJson,
  generateTsConfig,
  boardsmithDependencySpec,
  type ProjectConfig,
} from './project-scaffold.js';
import { boardsmithPackageRoot } from './boardsmith-version.js';
import { PACKAGE_NAME } from './project-paths.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { gameProject } from './game-tsconfig.test-helper.js';

// Links the files this test reads by path, so `--changed` runs it when one alone changes (#1418).
import.meta.glob('../../ui/global.d.ts');

const PROJECT_PATH = '/tmp/boardsmith-scaffold-fixture/my-game';

const config: ProjectConfig = {
  name: 'my-game',
  backend: 'table',
  displayName: 'My Game',
  description: 'A test game',
};

// The type-check below takes seconds on a busy machine, so it runs here, where no test timeout applies (#1412).
const importMetaEnvErrors = ((): { without: string[]; with: string[] } => {
  const dir = tempTree('bs-scaffold-ui-compile-');
  mkdirSync(join(dir, 'node_modules'));
  symlinkSync(dirname(createRequire(import.meta.url).resolve('vite/package.json')), join(dir, 'node_modules', 'vite'));
  mkdirSync(join(dir, 'ui'), { recursive: true });
  writeFileSync(join(dir, 'ui', 'index.ts'), 'export const mode: string = import.meta.env.MODE;\n');

  const project = gameProject(dir, ['ui/**/*.ts']);
  expect(project.errors).toEqual([]);

  const errors = (types: string[] | undefined): string[] =>
    ts
      .getPreEmitDiagnostics(ts.createProgram(project.fileNames, { ...project.options, types }))
      .filter((d) => d.code === 2339)
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' '))
      .filter((m) => m.includes('env'));
  return { without: errors([]), with: errors(project.options.types) };
})();

describe('generateBoardsmithJson', () => {
  it('emits no "ui" key (a game\'s page comes from its project files)', () => {
    const parsed = JSON.parse(generateBoardsmithJson(config));
    expect(parsed).not.toHaveProperty('ui');
  });

  it('does not emit a playerCount key (PROC-02 regression: the rules are the sole source of player count)', () => {
    const parsed = JSON.parse(generateBoardsmithJson(config));
    expect(parsed).not.toHaveProperty('playerCount');
  });

  it('does not emit a dead $schema URL', () => {
    const parsed = JSON.parse(generateBoardsmithJson(config));
    expect(parsed).not.toHaveProperty('$schema');
  });

  it('emits the taxonomy fields (audience/tags/playtime/cooperative), not the removed categories/estimatedDuration', () => {
    const parsed = JSON.parse(generateBoardsmithJson(config));
    expect(parsed.audience).toBe('casual');
    expect(parsed.tags).toEqual([]);
    expect(parsed.playtime).toEqual({ min: 15, max: 30 });
    expect(parsed.cooperative).toBe(false);
    expect(parsed).not.toHaveProperty('categories');
    expect(parsed).not.toHaveProperty('estimatedDuration');
  });

  it('emits no thumbnail key — the scaffold creates no thumbnail image', () => {
    const parsed = JSON.parse(generateBoardsmithJson(config));
    expect(parsed).not.toHaveProperty('thumbnail');
  });

  it('emits no scoreboard key', () => {
    const parsed = JSON.parse(generateBoardsmithJson(config));
    expect(parsed).not.toHaveProperty('scoreboard');
  });

  it('threads a caller-supplied audience and tags through', () => {
    const parsed = JSON.parse(generateBoardsmithJson({ ...config, audience: 'strategy', tags: ['abstract'] }));
    expect(parsed.audience).toBe('strategy');
    expect(parsed.tags).toEqual(['abstract']);
  });
});

describe('boardsmithDependencySpec from a checkout (issue 142)', () => {
  const root = boardsmithPackageRoot();
  // The checkout's directory name, not "BoardSmith": a git worktree is a checkout under another name.
  const rootName = basename(root);

  it('emits a path relative to the project, never one carrying a home directory', () => {
    const projectPath = join(root, '..', 'BoardSmithGames', 'my-game');
    const spec = boardsmithDependencySpec(projectPath);

    const linked = spec.replace(/^file:/, '');
    expect(isAbsolute(linked)).toBe(false);
    expect(spec).toBe(`file:../../${rootName}`);
  });

  it('resolves from the project directory back to the package root', () => {
    const projectPath = join(root, '..', 'elsewhere', 'nested', 'game');
    const linked = boardsmithDependencySpec(projectPath).replace(/^file:/, '');
    expect(resolve(projectPath, linked)).toBe(resolve(root));
  });

  it('puts the same relative path into the scaffolded package.json', () => {
    const projectPath = join(root, '..', 'BoardSmithGames', 'my-game');
    const pkg = JSON.parse(generatePackageJson(config, projectPath));
    expect(pkg.dependencies['@boardsmith/engine']).toBe(`file:../../${rootName}`);
  });
});

describe('generateTsConfig — vite/client types (Phase 149 dry-run Defect 1)', () => {
  it('includes "vite/client" in compilerOptions.types', () => {
    const parsed = JSON.parse(generateTsConfig());
    expect(parsed.compilerOptions.types).toContain('vite/client');
  });

  it('a game reading import.meta.env compiles clean ONLY when vite/client types are present (WR-02: Defect 1 is load-bearing)', () => {
    expect(importMetaEnvErrors.without.length).toBeGreaterThan(0);
    expect(importMetaEnvErrors.with).toEqual([]);
  });
});

describe('generatePackageJson — the toolchain a game shares with BoardSmith', () => {
  it("pins each tool at BoardSmith's own version, so a game installs the versions BoardSmith is tested with (#2124)", () => {
    const own = JSON.parse(readFileSync(join(boardsmithPackageRoot(), 'package.json'), 'utf-8'));
    const versions = { ...own.devDependencies, ...own.dependencies };
    const parsed = JSON.parse(generatePackageJson({ ...config, backend: 'realtime' }, PROJECT_PATH));
    const pins = { ...parsed.dependencies, ...parsed.devDependencies };
    const shared = Object.keys(pins).filter((name) => name in versions);
    expect(shared).toEqual(expect.arrayContaining(['vue', '@vitejs/plugin-vue', 'vite', 'typescript', 'vue-tsc', 'vitest', 'jsdom', '@vue/test-utils', '@types/node', '@playwright/test']));
    expect(Object.fromEntries(shared.map((name) => [name, pins[name]]))).toEqual(Object.fromEntries(shared.map((name) => [name, versions[name]])));
  });

  it('names one exact version of every dependency, in BoardSmith and in a game, so an install never picks up a release nobody tested (#2233)', () => {
    const own = JSON.parse(readFileSync(join(boardsmithPackageRoot(), 'package.json'), 'utf-8'));
    const game = JSON.parse(generatePackageJson({ ...config, backend: 'realtime' }, PROJECT_PATH));
    const { [PACKAGE_NAME]: _link, ...gameDependencies } = game.dependencies;
    const all = Object.entries({ ...own.dependencies, ...own.devDependencies, ...gameDependencies, ...game.devDependencies });
    expect(all.filter(([, version]) => !/^\d+\.\d+\.\d+$/.test(String(version)))).toEqual([]);
  });
});

describe('generatePackageJson: Playwright, which only the real-time smoke test runs in (#2225)', () => {
  it('is in a real-time game and not in a table game', () => {
    const table = JSON.parse(generatePackageJson({ ...config, backend: 'table' }, PROJECT_PATH));
    const realtime = JSON.parse(generatePackageJson({ ...config, backend: 'realtime' }, PROJECT_PATH));
    expect(table.devDependencies).not.toHaveProperty('@playwright/test');
    expect(realtime.devDependencies).toHaveProperty('@playwright/test');
  });
});

describe('generatePackageJson — axe-core scaffold devDependency', () => {
  it('includes axe-core in devDependencies', () => {
    const parsed = JSON.parse(generatePackageJson(config, PROJECT_PATH));
    expect(parsed.devDependencies).toHaveProperty('axe-core');
  });

  it('requires, as a peer, at least the vitest it pins, and leaves later majors open (#1344)', () => {
    const own = JSON.parse(readFileSync(join(boardsmithPackageRoot(), 'package.json'), 'utf8'));
    expect(own.peerDependencies.vitest).toBe(`>=${own.devDependencies.vitest}`);
  });

  // jsdom's matchMedia is used by the UI (#2124); Playwright runs the real-time smoke test (#2225).
  it.each(['jsdom', '@playwright/test'])('requires, as an optional peer it never installs, at least the %s it tests with', (name) => {
    const own = JSON.parse(readFileSync(join(boardsmithPackageRoot(), 'package.json'), 'utf8'));
    expect(own.peerDependencies[name]).toBe(`>=${own.devDependencies[name]}`);
    expect(own.peerDependenciesMeta[name]).toEqual({ optional: true });
    expect(own.dependencies).not.toHaveProperty([name]);
  });
});

describe('single-vue guarantee — the symlinked-boardsmith duplicate-vue trap', () => {
  // boardsmith links to a checkout with its own vue, so without this alias two vue type packages meet.

  it('aliases vue AND @vue/* to the project\'s own copies', () => {
    const parsed = JSON.parse(generateTsConfig());
    expect(parsed.compilerOptions.paths).toMatchObject({
      vue: ['./node_modules/vue'],
      '@vue/*': ['./node_modules/@vue/*'],
    });
  });

  it('the alias actually collapses two vue copies onto one (it is load-bearing)', () => {
    const dir = tempTree('bs-scaffold-vue-pin-');
    const game = join(dir, 'game');
    const library = join(dir, 'library');

    for (const [root, version] of [[game, '3.5.40'], [library, '3.5.26']] as const) {
      const vueDir = join(root, 'node_modules', 'vue');
      mkdirSync(vueDir, { recursive: true });
      writeFileSync(
        join(vueDir, 'package.json'),
        JSON.stringify({ name: 'vue', version, types: './index.d.ts' }),
      );
      writeFileSync(join(vueDir, 'index.d.ts'), 'export declare const createApp: unknown;\n');
    }

    writeFileSync(join(game, 'main.ts'), "import 'vue';\n");
    mkdirSync(join(library, 'src'), { recursive: true });
    writeFileSync(join(library, 'src', 'ui.ts'), "import 'vue';\n");

    const resolveVueFrom = (importer: string, paths?: ts.MapLike<string[]>) =>
      ts.resolveModuleName(
        'vue',
        importer,
        { moduleResolution: ts.ModuleResolutionKind.Bundler, baseUrl: game, paths },
        ts.sys,
      ).resolvedModule?.resolvedFileName;

    const withoutPin = [
      resolveVueFrom(join(game, 'main.ts')),
      resolveVueFrom(join(library, 'src', 'ui.ts')),
    ];
    expect(withoutPin[0]).toBeDefined();
    expect(withoutPin[1]).toBeDefined();
    expect(withoutPin[0]).not.toBe(withoutPin[1]);

    // Read the pin from the generator, not a literal, or this passes after `paths` is dropped.
    const pin = JSON.parse(generateTsConfig()).compilerOptions.paths;
    const withPin = [
      resolveVueFrom(join(game, 'main.ts'), pin),
      resolveVueFrom(join(library, 'src', 'ui.ts'), pin),
    ];
    expect(withPin[0]).toBe(withPin[1]);
    expect(withPin[0]).toContain('game/node_modules/vue');
  });
});

describe('a real-time game linked to a BoardSmith installed on its own, which has no Playwright (#2225)', () => {
  it("type-checks BoardSmith's smoke test against the game's Playwright", () => {
    const dir = tempTree('bs-scaffold-playwright-pin-');
    const game = join(dir, 'game');
    const playwright = join(game, 'node_modules', '@playwright', 'test');
    mkdirSync(playwright, { recursive: true });
    writeFileSync(join(playwright, 'package.json'), JSON.stringify({ name: '@playwright/test', types: './index.d.ts' }));
    writeFileSync(join(playwright, 'index.d.ts'), 'export declare const test: unknown;\n');
    // TypeScript follows the link, so it looks from BoardSmith's own folder.
    const smoke = join(dir, 'tool', 'node_modules', '@boardsmith/engine', 'src', 'testing', 'browser-realtime-smoke.ts');
    mkdirSync(dirname(smoke), { recursive: true });
    writeFileSync(smoke, "import { test } from '@playwright/test';\n");

    const resolvedWith = (paths?: ts.MapLike<string[]>) =>
      ts.resolveModuleName('@playwright/test', smoke, { moduleResolution: ts.ModuleResolutionKind.Bundler, baseUrl: game, paths }, ts.sys).resolvedModule
        ?.resolvedFileName;

    expect(resolvedWith()).toBeUndefined();
    expect(resolvedWith(JSON.parse(generateTsConfig()).compilerOptions.paths)).toContain('game/node_modules/@playwright/test');
  });
});

describe('no ambient *.vue shim (SFCs are type-checked by vue-tsc)', () => {
  // A `*.vue` shim in global.d.ts leaks into every game, erasing prop checks and binding SFCs to our vue.
  const globalDts = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui', 'global.d.ts'),
    'utf-8',
  );
  // Strip `//` comments: the file names the removed shim in prose.
  const globalDtsCode = globalDts.replace(/^\s*\/\/.*$/gm, '');

  it('global.d.ts declares no *.vue module', () => {
    expect(globalDtsCode).not.toMatch(/declare\s+module\s+['"]\*\.vue['"]/);
  });

  it('still declares the non-Vue ambients it legitimately owns', () => {
    expect(globalDtsCode).toMatch(/declare\s+module\s+['"]\*\.mp3['"]/);
  });

  it('scaffolds vue-tsc, which is what replaces the shim', () => {
    const pkg = JSON.parse(
      generatePackageJson({ name: 'x', displayName: 'X', description: 'x' } as ProjectConfig, PROJECT_PATH),
    );
    expect(pkg.devDependencies).toHaveProperty('vue-tsc');
  });
});

describe('generateTsConfig — the type-checked project is the project vitest runs (ShufflewickPub #241)', () => {
  it('type-checks tests/ as well as src/', () => {
    const parsed = JSON.parse(generateTsConfig());
    expect(parsed.include).toContain('src/**/*');
    expect(parsed.include).toContain('tests/**/*');
  });

  it('declares no rootDir, which an include reaching outside src/ would violate', () => {
    const parsed = JSON.parse(generateTsConfig());
    expect(parsed.compilerOptions.rootDir).toBeUndefined();
  });
});

describe('generatePackageJson — @types/node scaffold devDependency (ShufflewickPub #241)', () => {
  it('includes @types/node, without which a test\'s `import ... from "node:fs"` fails TS2307', () => {
    const parsed = JSON.parse(generatePackageJson(config, PROJECT_PATH));
    expect(parsed.devDependencies).toHaveProperty('@types/node');
  });
});
