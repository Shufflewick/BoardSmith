import { readFileSync } from 'node:fs';
import { DESIGN_DIR, INSTALLED_BOARDSMITH_DIR, PACKAGE_NAME, REGISTRY, SCRATCH_DIR } from './project-paths.js';
import { GAME_VITE_CONFIG, GAME_VITE_CONFIG_FILE } from './test-run-scope.js';
import { boardsmithPackageRoot, isRelease, readBoardsmithVersion } from './boardsmith-version.js';
import { join, relative, resolve } from 'node:path';
import { toPosix } from './posix-path.js';
import { localInstallIgnores } from '../commands/skills-command.js';

export interface ProjectConfig {
  name: string;
  // The rules of a table game or a world state its name themselves, so only a real-time game's boardsmith.json carries it.
  backend: 'table' | 'world' | 'realtime';
  displayName: string;
  description: string;
  audience?: string;
  tags?: string[];
  cooperative?: boolean;
}

export interface GeneratedFile {
  path: string;
  content: string;
}

// A game made with a release installs that release. One made with BoardSmith's source links to it, by a relative path that works on other machines.
export function boardsmithDependencySpec(projectPath: string): string {
  if (isRelease(boardsmithPackageRoot())) return readBoardsmithVersion();
  return `file:${toPosix(relative(resolve(projectPath), boardsmithPackageRoot()))}`;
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
    ...(config.backend === 'realtime' ? { displayName: config.displayName } : {}),
    description: config.description,
    audience: config.audience || 'casual',
    tags: config.tags || [],
    playtime: { min: 15, max: 30 },
    cooperative: config.cooperative ?? false,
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
      vue: '3.5.48',
    },
    devDependencies: {
      '@vitejs/plugin-vue': '6.1.2',
      vite: '8.4.5',
      typescript: '6.0.3',
      'vue-tsc': '3.4.4',
      vitest: '5.1.2',
      // `// @vitest-environment jsdom` and needs the package installed.
      jsdom: '31.3.0',
      'axe-core': '4.14.1',
      '@vue/test-utils': '2.6.0',
      // Tests are type-checked and import node:fs; without this they fail TS2307 under validate while passing under test.
      '@types/node': '22.19.7',
      ...(config.backend === 'realtime' ? { '@playwright/test': '1.63.0' } : {}),
    },
  };

  return JSON.stringify(pkg, null, 2);
}

export function generateTsConfig(): string {
  const config = {
    extends: `${PACKAGE_NAME}/tsconfig.json`,
    // Linked source has packages of its own, so without these its Vue types would differ from the game's, and it would miss the game's Playwright.
    ...(isRelease(boardsmithPackageRoot())
      ? {}
      : {
          compilerOptions: {
            paths: {
              vue: ['./node_modules/vue'],
              '@vue/*': ['./node_modules/@vue/*'],
              '@playwright/test': ['./node_modules/@playwright/test'],
            },
          },
        }),
    // Tests are included so validate type-checks what test runs.
    include: ['src/**/*', 'tests/**/*'],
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

export const NPMRC = '.npmrc';
export const REGISTRY_KEY = `${PACKAGE_NAME.split('/')[0]}:registry`;

export function generateScaffoldFiles(config: ProjectConfig, projectPath: string): GeneratedFile[] {
  return [
    { path: 'boardsmith.json', content: generateBoardsmithJson(config) },
    { path: 'package.json', content: generatePackageJson(config, projectPath) },
    { path: 'tsconfig.json', content: generateTsConfig() },
    { path: GAME_VITE_CONFIG_FILE, content: GAME_VITE_CONFIG },
    { path: '.gitignore', content: generateGitignore() },
    { path: NPMRC, content: `${REGISTRY_KEY}=${REGISTRY}\n` },
  ];
}

const KIND = { table: 'a table game', world: 'a persistent world', realtime: 'a real-time game' };

const FILES: Record<ProjectConfig['backend'], readonly string[]> = {
  table: ['`tests/game.test.ts`: its tests. Add more beside it.'],
  world: ['`tests/game.test.ts`: its tests. Add more beside it.'],
  realtime: ['`src/ui/`: its board, controls and touch controls.', '`tests/`: its tests, and `tests/browser/smoke.spec.ts`, which `npx boardsmith smoke` runs.'],
};

// The kind's page is Markdown whose example is type-checked and played where it is written, under a marker a game does not need.
function agentsPage(config: ProjectConfig): string {
  const api = readFileSync(join(boardsmithPackageRoot(), 'src', 'cli', 'new-game', `${config.backend}.md`), 'utf8').replace(/^<!-- typecheck: .* -->\n/gm, '');
  return `# ${config.displayName}

This is ${KIND[config.backend]} made with BoardSmith, a TypeScript library for digital board games.

## Hard rules

<!-- One bullet per rule every chunk must hold. design/CONSTRAINTS.md quotes each bullet whole. -->

## Commands

Run \`npm install\` once. Then, in this folder:

- \`npx boardsmith dev\` serves the game to play in a browser, and reloads it as you save. Add \`--no-open\` to open no browser tab.
- \`npx boardsmith test\` runs the game's tests and BoardSmith's own checks of it.
- \`npx boardsmith typecheck\` checks the types.
- \`npx boardsmith build\` writes the game to \`dist/\`.
- \`npx boardsmith validate\` checks the built game and its listing.
- \`npx boardsmith verify\` runs all of those on committed work. Run it before you call a change done.
- \`npx boardsmith login\` signs this computer in through the browser, once, so it can publish. A person has to approve it there.
- \`npx boardsmith publish --prod --preview --publisher <slug>\` puts work in progress online for anyone with the link. It needs only a build and \`validate\`.
- \`npx boardsmith publish\` puts a verified game online.

## The files

- \`src/rules/index.ts\`: the rules.
${FILES[config.backend].map((line) => `- ${line}`).join('\n')}
- \`boardsmith.json\`: the game's listing, with its description, tags and play time.

There is no \`index.html\` or \`main.ts\`: BoardSmith builds the page.

${api}
## The docs

They are in \`${INSTALLED_BOARDSMITH_DIR}/docs/\`, for the version this game uses, and at ${REGISTRY}/docs/. Start with \`README.md\`, which says what each page covers.
`;
}

// AGENTS.md because every agent harness reads it; constraint-check holds design/CONSTRAINTS.md to its hard rules.
export function generateAgentInstructions(config: ProjectConfig): GeneratedFile[] {
  return [
    { path: 'AGENTS.md', content: agentsPage(config) },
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
