import { DESIGN_DIR, SCRATCH_DIR } from './project-paths.js';
import { GAME_VITE_CONFIG, GAME_VITE_CONFIG_FILE } from './test-run-scope.js';
import { TABLE_UI_ENTRY, TABLE_UI_PATHS } from './game-project.js';
import { SMOKE_SPEC_PATH } from '../../testing/browser-smoke-verdict.js';
import { boardsmithPackageRoot } from './boardsmith-version.js';
import { relative, resolve } from 'node:path';

import type { GameBackend } from '../../session/index.js';

interface ProjectConfigBase {
  name: string;
  displayName: string;
  description: string;
  audience?: string;
  tags?: string[];
}

interface TableProjectConfig extends ProjectConfigBase {
  backend: Extract<GameBackend, 'table'>;
  playerCount: { min: number; max: number };
  /** Written with boardsmith/next, whose rules state the name, seats and rules index themselves. */
  next?: true;
}

interface WorldProjectConfig extends ProjectConfigBase {
  backend: Extract<GameBackend, 'world'>;
}

interface RealtimeProjectConfig extends ProjectConfigBase {
  backend: Extract<GameBackend, 'realtime'>;
}

export type ProjectConfig = TableProjectConfig | WorldProjectConfig | RealtimeProjectConfig;

export interface GeneratedFile {
  path: string;
  content: string;
}

// A relative file: link, never a registry spec (npm's boardsmith is not ours, #849); an absolute path breaks npm install on other machines.
export function boardsmithDependencySpec(projectPath: string): string {
  const link = relative(resolve(projectPath), boardsmithPackageRoot());
  return `file:${toPosixPath(link)}`;
}

function toPosixPath(path: string): string {
  return path.split('\\').join('/');
}

export function toPascalCase(str: string): string {
  return str
    .split(/[-_]/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join('');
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
    ...(config.backend === 'table' && config.next ? {} : { displayName: config.displayName }),
    description: config.description,
    audience: config.audience || 'casual',
    tags: config.tags || [],
    playtime: { min: 15, max: 30 },
    cooperative: false,
    complexity: 2,
    // No thumbnail key (the scaffold ships no image to name) and no ui key: a game's UIs are declared in src/ui/uis.ts.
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
      boardsmith: boardsmithDependencySpec(projectPath),
      vue: '^3.4.0',
    },
    devDependencies: {
      '@vitejs/plugin-vue': '^5.0.0',
      vite: '^5.4.0',
      typescript: '^5.7.0',
      'vue-tsc': '^2.2.12',
      vitest: '^3.2.7',
      // `// @vitest-environment jsdom` and needs the package installed.
      jsdom: '^29.1.1',
      'axe-core': '^4.12.1',
      '@vue/test-utils': '^2.4.11',
      // Tests are type-checked and import node:fs; without this they fail TS2307 under validate while passing under test.
      '@types/node': '^22.0.0',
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
      // vite/client types import.meta.env; listing types stops auto-including @types/*, so add any new ambient-globals package here.
      types: ['vite/client'],
      // Resolve vue from this project, not BoardSmith's symlinked copy, whose Ref and DefineComponent would be nominally different types.
      paths: {
        vue: ['./node_modules/vue'],
        '@vue/*': ['./node_modules/@vue/*'],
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

export function generateIndexHtml(config: TableUiConfig): string {
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <title>${escapeHtml(config.displayName)}</title>
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { height: 100%; }
    </style>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
`;
}

function generateMainTs(): string {
  return `import { createApp } from 'vue';
import { App } from './ui/index.js';

const app = createApp(App);
app.mount('#app');
`;
}

export function generateRulesIndexTs(config: TableProjectConfig): string {
  const pascal = toPascalCase(config.name);
  return `export { ${pascal}Game, ${pascal}Player } from './game.js';
export * from './elements.js';
export * from './actions.js';
export { createGameFlow } from './flow.js';

import { ${pascal}Game } from './game.js';
import { metrics } from './metrics.js';

export const gameDefinition = {
  gameClass: ${pascal}Game,
  gameType: '${config.name}',
  displayName: '${config.displayName}',
  minPlayers: ${config.playerCount.min},
  maxPlayers: ${config.playerCount.max},
  // What \`boardsmith simulate\` measures and reports (src/rules/metrics.ts).
  metrics,
} as const;
`;
}

export function generateUiIndexTs(): string {
  return `export type { UseActionControllerReturn } from 'boardsmith/ui';

import App from './App.vue';
export { App };
`;
}

export function generateUisTs(): string {
  return `import { defineGameUIs, defaultUI, devUI } from 'boardsmith/ui';
import AutoUI from 'boardsmith/ui/auto-ui';

/**
 * Every UI this game has. Exactly one must be defaultUI() — that is what
 * players get; the compiler rejects zero or two.
 *
 * devUI() entries exist only under \`boardsmith dev\`. They are stripped from
 * production builds entirely: JS, CSS, and assets. Building your own board?
 * Move defaultUI() onto it and delete the Auto and Custom lines and the
 * AutoUI and devUI imports: GameShell offers the auto-UI under
 * \`boardsmith dev\` by itself.
 */
export default defineGameUIs({
  Auto: defaultUI(AutoUI),
  Custom: devUI(() => import('./components/GameTable.vue')),
});
`;
}

export function generateAppVue(): string {
  return `<script setup lang="ts">
import { GameShell } from 'boardsmith/ui';
import uis from './uis.js';
</script>

<template>
  <!--
    The board comes from the UI registry (src/ui/uis.ts). There is no board
    slot: one declaration, one render path, so nothing can disagree about
    which UI ships.
  -->
  <GameShell :uis="uis">
    <template #player-stats="{ player }">
      <div class="player-stat">
        <span class="stat-label">Score:</span>
        <span class="stat-value">{{ (player as any).score }}</span>
      </div>
    </template>
  </GameShell>
</template>

<style scoped>
.player-stat {
  display: flex;
  justify-content: space-between;
  font-size: 0.85rem;
  margin-top: 8px;
}
.stat-label { color: var(--bsg-ink-2); }
.stat-value { font-weight: bold; color: var(--bsg-accent); }
</style>
`;
}

export function generateGameTableVue(): string {
  return `<script setup lang="ts">
/**
 * Custom UI — start here when you want to design a bespoke interface.
 *
 * The auto-UI (AutoUI) renders your game out of the box and can ship as-is
 * for simple games. Fill this component in when you want full control over
 * how the game looks, then move defaultUI() onto this component in
 * src/ui/uis.ts, so the whole file reads:
 *
 *   import { defineGameUIs, defaultUI } from 'boardsmith/ui';
 *   import GameTable from './components/GameTable.vue';
 *
 *   export default defineGameUIs({
 *     GameTable: defaultUI(GameTable),
 *   });
 *
 * That drops the Auto and Custom lines, \`import AutoUI\` and devUI: GameShell
 * offers the auto-UI under \`boardsmith dev\` by itself.
 *
 * Pit of Success: the easy path (keeping the auto-UI as the default) is the
 * right path; switch here only when you're ready to invest in a custom interface.
 */
import { computed } from 'vue';
import type { TableBoardProps } from 'boardsmith/ui';

// Everything GameShell gives a board: the view, the seat, the turn signals and
// the action controller. See docs/ui-components.md#board-props.
const props = defineProps<TableBoardProps>();

const canTakeAction = computed(() => props.availableActions.length > 0);
const firstAction = computed(() => props.availableActions[0]);

function handleAction() {
  if (firstAction.value) {
    props.actionController.start(firstAction.value);
  }
}
</script>

<template>
  <!-- Build your custom UI here. AutoUI handles everything until you're ready. -->
  <div class="game-board">
    <div class="turn-status">
      <span v-if="isMyTurn" class="turn-indicator">Your Turn</span>
      <span v-else class="waiting">Waiting for other player...</span>
    </div>

    <button
      v-if="canTakeAction && isMyTurn"
      @click="handleAction"
      class="action-button"
      :aria-label="\`Take the \${firstAction} action\`"
    >
      {{ firstAction }}
    </button>
  </div>
</template>

<style scoped>
.game-board {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 20px;
  gap: 20px;
}

.turn-status {
  font-size: 1.1rem;
}

.turn-indicator {
  background: var(--bsg-accent);
  color: var(--bsg-accent-ink);
  padding: 8px 24px;
  border-radius: 20px;
  font-weight: bold;
}

.waiting {
  color: var(--bsg-ink-2);
}

.action-button {
  background: var(--bsg-accent);
  color: var(--bsg-accent-ink);
  border: none;
  padding: 12px 32px;
  border-radius: 8px;
  font-weight: bold;
  font-size: 1.1rem;
  cursor: pointer;
  text-transform: capitalize;
}

.action-button:hover {
  transform: scale(1.05);
}
</style>
`;
}

export function generateA11yExampleTestTs(): string {
  return `// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import axe from 'axe-core';
import type { TableBoardProps } from 'boardsmith/ui';
import GameTable from '../src/ui/components/GameTable.vue';

function boardProps(props: Partial<TableBoardProps>): TableBoardProps {
  return {
    gameView: null,
    players: [],
    playerSeat: 0,
    isMyTurn: true,
    availableActions: ['draw'],
    actionController: {} as never,
    formFactor: 'wide',
    orientation: 'landscape',
    state: null,
    isViewingHistory: false,
    canUndo: false,
    undo: async () => {},
    setBoardPrompt: () => {},
    ...props,
  };
}

describe('GameTable — a11y floor (axe-core scan)', () => {
  it('has no axe-core violations', async () => {
    // axe.run() only scans nodes that are actually IN the document —
    // \`mount\` without \`attachTo\` renders into a DETACHED node and axe throws
    // "No elements found for include in page Context". Attach on mount, then
    // detach in \`finally\` so the node never leaks into the next test.
    // Mount with a real available action so GameTable renders its action
    // <button> (canTakeAction = availableActions.length > 0). This is the copy-me
    // template for every UI chunk's a11y floor: axe must scan a real interactive
    // control (a focusable button with a game-semantic aria-label), not an
    // empty render. Replace 'draw' with an action name from your own game.
    const wrapper = mount(GameTable, { attachTo: document.body, props: boardProps({}) });
    try {
      const results = await axe.run(wrapper.element);
      expect(results.violations).toEqual([]);
    } finally {
      wrapper.unmount();
    }
  });
});

describe('GameTable — its action button', () => {
  it('starts the first action the player has when pressed', async () => {
    for (const availableActions of [['draw'], ['draw', 'play']]) {
      const start = vi.fn();
      const wrapper = mount(GameTable, { props: boardProps({ availableActions, actionController: { start } as never }) });
      await wrapper.get('button').trigger('click');
      expect(start).toHaveBeenCalledWith('draw');
    }
  });

  it("offers no button on another player's turn, or with no action to take", () => {
    for (const props of [{ isMyTurn: false }, { availableActions: [] }]) {
      expect(mount(GameTable, { props: boardProps(props) }).find('button').exists()).toBe(false);
    }
  });
});
`;
}

export function generateGitignore(): string {
  return `node_modules/
dist/
.DS_Store
*.log

# Dev-host build output and agent scratch (${SCRATCH_DIR}). Regenerated on every
# run and never portable — tracking it made every dev-server run show spurious
# deletions, and it is where throwaway repro/debug scripts belong so they can
# never become tracked litter in the project root.
.boardsmith/

# The dev host's DURABLE stores: the table game's cross-session persistence and,
# for a persistent world, its partitions, schedule and roster. Both live beside
# boardsmith.json rather than under .boardsmith/, because that directory is
# deleted on shutdown and these have to survive exactly that. Neither is ever
# carried by \`boardsmith publish\`, which ships dist/ and nothing else — they are
# ignored because a local world is one author's playthrough, not the game.
.boardsmith-dev-store.json
.boardsmith-dev-world/
`;
}

export function generateSmokeSpecTs(actions: readonly string[]): string {
  return `import { defineSmokeTest } from 'boardsmith/testing/browser';

// The in-browser smoke test, which runs on request. \`boardsmith smoke\` serves this game with
// \`boardsmith dev\` from a fresh start and walks it in Chromium: a player takes a seat, takes every
// action the action panel offers and presses every control on the board, and any page error,
// console error, failed request or failed action fails it. At a table the walk acts for every seat
// in turn, and starts a new game when one ends with listed actions still to take.
//
// \`actions\` lists every action a player can take, by the name the rules give it. The walk must
// take each one, and fails on one the game offers that is not listed here: add an action here in
// the same change that adds it to the rules.
//
// At a table the walk deals every game from a seed, "smoke" unless \`seed\` names another, so every
// run walks the same games and \`boardsmith smoke\` walks a failure again exactly. An action only
// some deals offer (one offered only to a player dealt the right cards) is reached by
// choosing a seed whose deal offers it. \`seed\` also takes a list, each walked in turn:
//
//   seed: ['smoke', '17'],
//
// Each deal sits the game's minPlayers unless it names how many: an action only a fuller table
// offers is reached by a deal such as \`{ seed: 'Kim', players: 3 }\` in that list.
// An action only some game options offer (one that waits on a random setup draw, say) is
// reached by a deal naming them: \`{ seed: 'tar', gameOptions: { firstTower: 'Tar Works' } }\`.
// A deal can walk fewer steps than \`steps\` when its action comes early: \`{ seed: 'tar', steps: 60 }\`.
//
// A world is dealt by \`boardsmith dev\` from its own seed, so a world's spec names none.
//
// In a world the walk plays one seat. An action that needs another player there (one that names
// a player standing in the same place) is reached by \`seats\`: how many seats the walk plays, or
// which, each in a browser of its own. Choose seats the world brings together (ones that arrive in
// the same place), and name the others in \`inputs\` from \`otherSeats\`:
//
//   seats: [1, 4],
//
// \`unreachable\` is for an action no walk from a fresh game reaches whatever the deal (one offered
// only in a position play does not get to, such as a draw by repetition). It stays listed and is
// also named in \`unreachable\`, with a sentence saying why:
//
//   unreachable: { claimDraw: 'Offered only after a threefold repetition, which a walk never plays.' },
//
// The walk does not require it while it never sees it enabled. Once it is offered enabled, the walk
// must take it like any other, and if it does, it says so: remove the declaration then.
//
// The walk types "smoke test" in a text field and the least number a number field takes. A field
// whose value the game checks (a name only another player has) gets it from \`inputs\`, by action
// and field: the value itself, or a function of what the page shows, given \`texts(selector)\`.
// One that returns nothing has the walk cancel the action and take it again later:
//
//   inputs: { attackPlayer: { target: async ({ texts }) => (await texts('.nearby li'))[0] } },
//
// A value the game refuses still fails the walk, as any failed action does.
defineSmokeTest({
  actions: [${actions.map((name) => `'${name}'`).join(', ')}],
});
`;
}

export function generateScaffoldFiles(config: ProjectConfig, projectPath: string): GeneratedFile[] {
  const shared: GeneratedFile[] = [
    { path: 'boardsmith.json', content: generateBoardsmithJson(config) },
    { path: 'package.json', content: generatePackageJson(config, projectPath) },
    { path: 'tsconfig.json', content: generateTsConfig() },
    { path: GAME_VITE_CONFIG_FILE, content: GAME_VITE_CONFIG },
    { path: '.gitignore', content: generateGitignore() },
  ];

  if (config.backend !== 'table' || config.next) return shared;

  return [...shared, { path: 'src/rules/index.ts', content: generateRulesIndexTs(config) }];
}

type TableUiConfig = Pick<ProjectConfigBase, 'displayName'>;

export function tableUiFiles(config: TableUiConfig, actions: readonly string[]): GeneratedFile[] {
  const content: Record<(typeof TABLE_UI_PATHS)[number], string> = {
    [TABLE_UI_ENTRY]: generateIndexHtml(config),
    'src/main.ts': generateMainTs(),
    'src/ui/index.ts': generateUiIndexTs(),
    'src/ui/uis.ts': generateUisTs(),
    'src/ui/App.vue': generateAppVue(),
    'src/ui/components/GameTable.vue': generateGameTableVue(),
    'tests/a11y.example.test.ts': generateA11yExampleTestTs(),
    [SMOKE_SPEC_PATH]: generateSmokeSpecTs(actions),
  };
  return TABLE_UI_PATHS.map((path) => ({ path, content: content[path] }));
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
