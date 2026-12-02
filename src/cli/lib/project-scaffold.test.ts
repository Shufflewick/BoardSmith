import { mkdirSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs';
import { join, dirname, basename, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import {
  generateAppVue,
  generateUisTs,
  generateBoardsmithJson,
  generateGameTableVue,
  generateRulesIndexTs,
  generateUiIndexTs,
  generatePackageJson,
  tableUiFiles,
  generateIndexHtml,
  generateA11yExampleTestTs,
  generateTsConfig,
  boardsmithDependencySpec,
  type ProjectConfig,
} from './project-scaffold.js';
import { boardsmithPackageRoot } from './boardsmith-version.js';
import {
  generateGameTs,
  generateElementsTs,
  generateActionsTs,
  generateFlowTs,
  generateMetricsTs,
  generateCardsCsv,
  generateTestTs,
} from '../commands/init.js';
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
  playerCount: { min: 2, max: 4 },
};

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// The type-checks below take seconds on a busy machine, so they run here, where no test timeout applies (#1412).

function gameDir(prefix: string): string {
  const dir = tempTree(prefix);
  mkdirSync(join(dir, 'node_modules'));
  symlinkSync(dirname(createRequire(import.meta.url).resolve('vite/package.json')), join(dir, 'node_modules', 'vite'));
  return dir;
}

const rulesDiagnostics = ((): string[] => {
  const dir = gameDir('bs-scaffold-compile-');
  const rulesDir = join(dir, 'rules');
  mkdirSync(rulesDir, { recursive: true });
  writeFileSync(join(rulesDir, 'index.ts'), generateRulesIndexTs(config));
  writeFileSync(join(rulesDir, 'game.ts'), generateGameTs('MyGame'));
  writeFileSync(join(rulesDir, 'elements.ts'), generateElementsTs());
  writeFileSync(join(rulesDir, 'actions.ts'), generateActionsTs('MyGame'));
  writeFileSync(join(rulesDir, 'flow.ts'), generateFlowTs('MyGame'));
  writeFileSync(join(rulesDir, 'metrics.ts'), generateMetricsTs('MyGame'));
  mkdirSync(join(rulesDir, 'data'));
  writeFileSync(join(rulesDir, 'data', 'cards.csv'), generateCardsCsv());

  const project = gameProject(dir, ['rules/**/*.ts']);
  const program = ts.createProgram(project.fileNames, {
    ...project.options,
    paths: { ...project.options.paths, boardsmith: [join(repoRoot, 'src', 'engine', 'index.ts')] },
  });
  return [...project.errors, ...ts.getPreEmitDiagnostics(program)]
    .filter((d) => !d.file || d.file.fileName.startsWith(dir))
    .map((d) => `${d.file?.fileName.replace(dir, '') ?? 'tsconfig'} TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
})();

const uiImportMetaEnvErrors = ((): { without: string[]; with: string[] } => {
  const dir = gameDir('bs-scaffold-ui-compile-');
  const uiDir = join(dir, 'ui');
  mkdirSync(uiDir, { recursive: true });
  writeFileSync(
    join(uiDir, 'index.ts'),
    "export type { UseActionControllerReturn } from 'boardsmith/ui';\n",
  );
  const uiEntry = join(repoRoot, 'src', 'ui', 'index.ts');

  const project = gameProject(dir, ['ui/**/*.ts']);
  expect(project.errors).toEqual([]);

  const errors = (types: string[] | undefined): string[] => {
    const program = ts.createProgram(project.fileNames, {
      ...project.options,
      types,
      paths: { ...project.options.paths, 'boardsmith/ui': [uiEntry] },
    });
    return ts
      .getPreEmitDiagnostics(program)
      .filter((d) => d.code === 2339)
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' '))
      .filter((m) => m.includes('env'));
  };
  return { without: errors([]), with: errors(project.options.types) };
})();

describe('generateIndexHtml', () => {
  it('escapes the display name in the document title (#853)', () => {
    expect(generateIndexHtml({ displayName: 'Cats & Dogs </title>' })).toContain(
      '<title>Cats &amp; Dogs &lt;/title&gt;</title>',
    );
  });

  it('escapes quotes too, so the name is safe in an attribute (#853)', () => {
    expect(generateIndexHtml({ displayName: `Bob's "Game"` })).toContain('<title>Bob&#39;s &quot;Game&quot;</title>');
  });
});

describe('generateAppVue', () => {
  it('renders the board from the UI registry, never a board slot', () => {
    const out = generateAppVue();
    expect(out).toContain("import { GameShell } from 'boardsmith/ui'");
    expect(out).toContain("import uis from './uis.js'");
    expect(out).toContain('<GameShell :uis="uis">');
    expect(out).not.toMatch(/game-type|display-name|player-count/);
    expect(out).not.toMatch(/<template #(game-)?board\b/);
  });

  it('does not import any board component directly — the registry owns that', () => {
    const out = generateAppVue();
    expect(out).not.toContain('AutoUI');
    expect(out).not.toContain('GameTable');
  });

  it('has no split-screen markup', () => {
    const out = generateAppVue();
    expect(out).not.toContain('board-comparison');
    expect(out).not.toContain('board-section');
    expect(out).not.toContain('Auto-Generated UI');
  });
});

describe('generateUisTs — the single source of truth for a game\'s UIs', () => {
  it('auto default: auto-UI ships, the custom stub is dev-only', () => {
    const out = generateUisTs();
    expect(out).toContain("import { defineGameUIs, defaultUI, devUI } from 'boardsmith/ui'");
    expect(out).toContain('Auto: defaultUI(AutoUI)');
    expect(out).toContain("import AutoUI from 'boardsmith/ui/auto-ui'");
    expect(out).toContain("Custom: devUI(() => import('./components/GameTable.vue'))");
  });

  it('reaches AutoUI through the auto-ui subpath, never the main barrel', () => {
    const out = generateUisTs();
    expect(out).toContain("'boardsmith/ui/auto-ui'");
    expect(out).not.toMatch(/AutoUI[^']*from 'boardsmith\/ui'/);
  });

  it('marks exactly one UI as defaultUI, passed an eager component, not a loader', () => {
    const out = generateUisTs();
    expect(out.match(/defaultUI\([A-Za-z]/g)).toHaveLength(1);
    expect(out).not.toMatch(/defaultUI\(\(\) =>/);
  });
});

describe('generateBoardsmithJson', () => {
  it('emits no "ui" key (UIs are declared in src/ui/uis.ts)', () => {
    const parsed = JSON.parse(generateBoardsmithJson(config));
    expect(parsed).not.toHaveProperty('ui');
  });

  it('does not emit a playerCount key (PROC-02 regression: gameDefinition is the sole source of player count)', () => {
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
    expect(pkg.dependencies.boardsmith).toBe(`file:../../${rootName}`);
  });
});

describe('generateRulesIndexTs', () => {
  it('still authors minPlayers/maxPlayers from config.playerCount (the sole legitimate write site)', () => {
    const out = generateRulesIndexTs(config);
    expect(out).toContain(`minPlayers: ${config.playerCount.min}`);
    expect(out).toContain(`maxPlayers: ${config.playerCount.max}`);
  });

  it('re-exports the Player class from game.js, where it is defined (CR-01 regression)', () => {
    const out = generateRulesIndexTs(config);
    expect(out).toMatch(/export \{[^}]*MyGamePlayer[^}]*\} from '\.\/game\.js'/);
    expect(out).not.toMatch(/export \{[^}]*MyGamePlayer[^}]*\} from '\.\/elements\.js'/);
  });

  it('the full generated rules module set type-checks cleanly against the real engine (CR-01 regression)', () => {
    expect(rulesDiagnostics).toEqual([]);
  });

  it('types each action by the game, so no generated rule casts what it is handed (#620)', () => {
    const casts = (code: string): string[] => {
      const found: string[] = [];
      const visit = (node: ts.Node): void => {
        if (
          (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) &&
          node.type.getText() !== 'const'
        ) {
          found.push(node.getText());
        }
        ts.forEachChild(node, visit);
      };
      visit(ts.createSourceFile('scaffold.ts', code, ts.ScriptTarget.ES2022, true));
      return found;
    };

    const actions = generateActionsTs('MyGame');
    expect(actions.match(/Action\.create(<\w+>)?\(/g)).toEqual([
      'Action.create<MyGameGame>(',
      'Action.create<MyGameGame>(',
    ]);
    for (const code of [generateGameTs('MyGame'), actions, generateFlowTs('MyGame'), generateTestTs('MyGame')]) {
      expect(casts(code)).toEqual([]);
    }
  });
});

describe('generateTsConfig — vite/client types (Phase 149 dry-run Defect 1)', () => {
  it('includes "vite/client" in compilerOptions.types', () => {
    const parsed = JSON.parse(generateTsConfig());
    expect(parsed.compilerOptions.types).toContain('vite/client');
  });

  it('the UI type-graph compiles clean ONLY when vite/client types are present (WR-02: Defect 1 is load-bearing)', () => {
    expect(uiImportMetaEnvErrors.without.length).toBeGreaterThan(0);
    expect(uiImportMetaEnvErrors.with).toEqual([]);
  });
});

describe('generatePackageJson — explicit vite devDependency (Phase 149 dry-run Defect 1)', () => {
  it('includes vite explicitly (not relying on @vitejs/plugin-vue hoisting) so "vite/client" types always resolve', () => {
    const parsed = JSON.parse(generatePackageJson(config, PROJECT_PATH));
    expect(parsed.devDependencies).toHaveProperty('vite');
  });
});

describe('generateUiIndexTs', () => {
  it('does not re-export GameTable (tree-shaking landmine)', () => {
    const out = generateUiIndexTs();
    expect(out).not.toContain('GameTable');
  });
});

describe('generatePackageJson — axe-core scaffold devDependency', () => {
  it('includes axe-core in devDependencies', () => {
    const parsed = JSON.parse(generatePackageJson(config, PROJECT_PATH));
    expect(parsed.devDependencies).toHaveProperty('axe-core');
  });

  it('includes @vue/test-utils in devDependencies (needed to mount components for the a11y example)', () => {
    const parsed = JSON.parse(generatePackageJson(config, PROJECT_PATH));
    expect(parsed.devDependencies).toHaveProperty('@vue/test-utils');
  });

  it('includes jsdom in devDependencies (CR-02 regression: the a11y example runs in `@vitest-environment jsdom`, which vitest does not bundle)', () => {
    const parsed = JSON.parse(generatePackageJson(config, PROJECT_PATH));
    expect(parsed.devDependencies).toHaveProperty('jsdom');
  });

  it('pins the vitest BoardSmith itself is tested with (#1333: vitest 2 never read its results cache)', () => {
    const parsed = JSON.parse(generatePackageJson(config, PROJECT_PATH));
    const own = JSON.parse(readFileSync(join(boardsmithPackageRoot(), 'package.json'), 'utf8'));
    expect(parsed.devDependencies.vitest).toBe(own.devDependencies.vitest);
  });

  it('requires, as a peer, at least the vitest it pins, and leaves later majors open (#1344; the CLI handles Vitest 4, #1310)', () => {
    const own = JSON.parse(readFileSync(join(boardsmithPackageRoot(), 'package.json'), 'utf8'));
    expect(own.peerDependencies.vitest).toBe(own.devDependencies.vitest.replace(/^\^/, '>='));
  });
});

describe('tableUiFiles — a11y example test harness', () => {
  it('includes tests/a11y.example.test.ts', () => {
    const files = tableUiFiles(config, ['draw']);
    expect(files.some((f) => f.path === 'tests/a11y.example.test.ts')).toBe(true);
  });

  it('the a11y example harness imports axe-core and calls axe.run(', () => {
    const files = tableUiFiles(config, ['draw']);
    const entry = files.find((f) => f.path === 'tests/a11y.example.test.ts');
    expect(entry).toBeDefined();
    expect(entry!.content).toContain("from 'axe-core'");
    expect(entry!.content).toContain('axe.run(');
  });

  it('generateA11yExampleTestTs output matches the tableUiFiles entry', () => {
    expect(generateA11yExampleTestTs()).toContain('axe.run(');
  });

  it('mounts with attachTo: document.body so axe.run scans an attached node (CR-01 regression)', () => {
    const out = generateA11yExampleTestTs();
    expect(out).toContain('attachTo: document.body');
  });

  it('detaches the mounted node after the scan so it does not leak into the next test (CR-01 regression)', () => {
    const out = generateA11yExampleTestTs();
    expect(out).toContain('wrapper.unmount()');
    expect(out).toMatch(/finally\s*\{[^}]*wrapper\.unmount\(\)/s);
  });

  it('runs in the jsdom vitest environment the a11y scan requires', () => {
    const out = generateA11yExampleTestTs();
    expect(out).toContain('// @vitest-environment jsdom');
  });
});

describe('generateGameTableVue', () => {
  it('has no placeholder warning text', () => {
    const out = generateGameTableVue();
    expect(out).not.toContain('placeholder UI');
    expect(out).not.toContain('placeholder-notice');
    expect(out).not.toContain('⚠️');
  });

  it('has "start here" guidance for custom UI authors', () => {
    const out = generateGameTableVue();
    expect(out.toLowerCase()).toContain('start here');
  });

  it('tells authors to move defaultUI() in src/ui/uis.ts, not to add a boardsmith.json "ui" key', () => {
    const out = generateGameTableVue();
    expect(out).toContain('src/ui/uis.ts');
    expect(out).toContain('defaultUI()');
    expect(out).not.toContain('boardsmith.json');
    expect(out).not.toMatch(/"ui":/);
    expect(out).toMatch(/import AutoUI/);
    expect(out).toMatch(/devUI/);
  });
});

describe('tableUiFiles — AssetImage comes from boardsmith/ui (issue #81)', () => {
  it('stamps no per-project AssetImage.vue', () => {
    const files = tableUiFiles(config, ['draw']);
    expect(files.find((f) => f.path === 'src/ui/components/AssetImage.vue')).toBeUndefined();
  });
});

describe('single-vue guarantee — the symlinked-boardsmith duplicate-vue trap', () => {
  // boardsmith links to a checkout with its own vue, so without this alias two vue type packages meet.

  it('aliases vue AND @vue/* to the project\'s own copies', () => {
    const parsed = JSON.parse(generateTsConfig());
    expect(parsed.compilerOptions.paths).toEqual({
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
    expect(withPin[0]).toContain(join('game', 'node_modules', 'vue'));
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
    expect(globalDts).toContain('__BOARDSMITH_DEVTOOLS');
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
