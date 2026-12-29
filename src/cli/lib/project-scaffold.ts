import { DESIGN_DIR, PACKAGE_NAME, SCRATCH_DIR } from './project-paths.js';
import { GAME_VITE_CONFIG, GAME_VITE_CONFIG_FILE } from './test-run-scope.js';
import { boardsmithPackageRoot } from './boardsmith-version.js';
import { relative, resolve } from 'node:path';
import { toPosix } from './posix-path.js';
import { localInstallIgnores } from '../commands/skills-command.js';

export interface ProjectConfig {
  name: string;
  // A table game's rules state its name themselves, so only a real-time game's boardsmith.json carries it.
  backend: 'table' | 'realtime';
  displayName: string;
  description: string;
  audience?: string;
  tags?: string[];
}

export interface GeneratedFile {
  path: string;
  content: string;
}

// A relative file: link, never a registry spec (no registry has it, #849); an absolute path breaks npm install on other machines.
export function boardsmithDependencySpec(projectPath: string): string {
  const link = relative(resolve(projectPath), boardsmithPackageRoot());
  return `file:${toPosix(link)}`;
}

export function toDisplayName(str: string): string {
  return str
    .split(/[-_]/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export function generateBoardsmithJson(config: ProjectConfig): string {
  const json = {
    name: config.name,
    backend: config.backend,
    ...(config.backend === 'table' ? {} : { displayName: config.displayName }),
    description: config.description,
    audience: config.audience || 'casual',
    tags: config.tags || [],
    playtime: { min: 15, max: 30 },
    cooperative: false,
    complexity: 2,
    // No thumbnail key (the scaffold ships no image to name) and no ui key: a game's page comes from its project files.
  };
  return JSON.stringify(json, null, 2);
}

export function generatePackageJson(config: ProjectConfig, projectPath: string): string {
  // No scripts block: the boardsmith CLI is the one way to build and test, and npm script aliases would drift from it.
  const pkg = {
    name: config.name,
    version: '0.0.1',
    type: 'module',
    dependencies: {
      [PACKAGE_NAME]: boardsmithDependencySpec(projectPath),
      vue: '^3.5.48',
    },
    devDependencies: {
      '@vitejs/plugin-vue': '^6.1.2',
      vite: '^8.4.5',
      typescript: '^6.0.3',
      'vue-tsc': '^3.4.4',
      vitest: '^5.1.2',
      // `// @vitest-environment jsdom` and needs the package installed.
      jsdom: '^31.3.0',
      'axe-core': '^4.14.1',
      '@vue/test-utils': '^2.6.0',
      // Tests are type-checked and import node:fs; without this they fail TS2307 under validate while passing under test.
      '@types/node': '^22.0.0',
      ...(config.backend === 'realtime' ? { '@playwright/test': '^1.63.0' } : {}),
    },
  };

  return JSON.stringify(pkg, null, 2);
}

export function generateTsConfig(): string {
  const config = {
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'bundler',
      lib: ['ES2022', 'DOM', 'DOM.Iterable'],
      // vite/client types import.meta.env and node types the tests' node: imports; listing types stops auto-including @types/*.
      types: ['vite/client', 'node'],
      // Resolve vue from this project, not BoardSmith's symlinked copy, whose Ref and DefineComponent would be nominally different types.
      paths: {
        vue: ['./node_modules/vue'],
        '@vue/*': ['./node_modules/@vue/*'],
        // A linked BoardSmith's smoke test imports Playwright, which only the game installs.
        '@playwright/test': ['./node_modules/@playwright/test'],
      },
      strict: true,
      esModuleInterop: true,
      skipLibCheck: true,
      forceConsistentCasingInFileNames: true,
      resolveJsonModule: true,
      jsx: 'preserve',
      declaration: true,
      declarationMap: true,
      sourceMap: true,
      outDir: './dist',
    },
    // Tests are included so validate type-checks what test runs; no rootDir, since an include outside it is a TS6059 error.
    include: ['src/**/*', 'tests/**/*'],
    exclude: ['node_modules', 'dist'],
  };
  return JSON.stringify(config, null, 2);
}

export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function generateGitignore(): string {
  return `node_modules/
dist/
.DS_Store
*.log

# Dev-host build output and agent scratch (${SCRATCH_DIR}). Regenerated on every
# run and never portable — tracking it made every dev-server run show spurious
# deletions, and it is where throwaway repro/debug scripts belong so they can
# never become tracked litter in the project root.
.boardsmith/

# The dev host's DURABLE store: what a campaign carried from one sitting to the
# next. It lives beside boardsmith.json rather than under .boardsmith/, because
# that directory is deleted on shutdown and this has to survive exactly that. It
# is never carried by \`boardsmith publish\`, which ships dist/ and nothing else.
.boardsmith-dev-store.json

# BoardSmith's skills and role agents, from \`boardsmith skills install --local\`.
# They name this machine's absolute paths, so each machine installs its own.
${localInstallIgnores().join('\n')}
`;
}

export function generateScaffoldFiles(config: ProjectConfig, projectPath: string): GeneratedFile[] {
  return [
    { path: 'boardsmith.json', content: generateBoardsmithJson(config) },
    { path: 'package.json', content: generatePackageJson(config, projectPath) },
    { path: 'tsconfig.json', content: generateTsConfig() },
    { path: GAME_VITE_CONFIG_FILE, content: GAME_VITE_CONFIG },
    { path: '.gitignore', content: generateGitignore() },
  ];
}

// AGENTS.md because every agent harness reads it; constraint-check holds design/CONSTRAINTS.md to its hard rules.
export function generateAgentInstructions(config: ProjectConfig): GeneratedFile[] {
  return [
    {
      path: 'AGENTS.md',
      content:
        `# ${config.displayName}\n\n## Hard rules\n\n` +
        '<!-- One bullet per rule every chunk must hold. design/CONSTRAINTS.md quotes each bullet whole. -->\n',
    },
    { path: 'CLAUDE.md', content: '@AGENTS.md\n' },
  ];
}

export function getRequiredDirectories(): string[] {
  return [
    'src',
    'src/rules',
    'tests',
    'public',
    DESIGN_DIR,
  ];
}
