// Rules, executeOp and the reload step come from one esbuild bundle so they share one engine; two copies break instanceof and registries.
import { styleText } from 'node:util';

import type { GameDefinition, RulesReload } from '../../session/index.js';
import type { MultiplayerHost, TableRules } from '../dev-host/multiplayer-host.js';
import { createRulesReloadQueue, type RulesReloadQueue } from '../dev-host/rules-reload-queue.js';
import { startRulesWorker } from '../dev-host/rules-worker.js';
import type { TableCalls, TableDefinition } from '../dev-host/table-rules-worker.js';
import { buildRuntimeBundle, cliSourceFile } from './game-runtime.js';
import { toPosix } from '../lib/posix-path.js';

export interface TableRuntime {
  readonly gameDefinition: TableDefinition;
  readonly rules: TableRules;
  close(): Promise<void>;
}

export function bundleTableRules(rulesPath: string, tempDir: string): Promise<string> {
  const worker = JSON.stringify(toPosix(cliSourceFile('dev-host/table-rules-worker.ts')));
  return buildRuntimeBundle({
    rulesPath,
    tempDir,
    name: 'runtime',
    context: 'standalone',
    exports: [`import { serveTableRules } from ${worker};`, 'serveTableRules(gameDefinition);'],
  });
}

export async function startTableRuntime(bundlePath: string, declaredOptions: unknown): Promise<TableRuntime> {
  const { worker, ready } = await startRulesWorker(bundlePath, declaredOptions);
  const call = <T extends keyof TableCalls>(type: T, args: TableCalls[T]) => worker.call<never>(type, args);
  const gameDefinition = ready as TableDefinition;
  return {
    gameDefinition,
    rules: {
      executeOp: (...args) => call('executeOp', args),
      carry: (...args) => call('carry', args),
      scenarios: gameDefinition.scenarios,
    },
    close: () => worker.close(),
  };
}

export async function loadTableRuntime(
  rulesPath: string,
  tempDir: string,
  declaredOptions: unknown,
): Promise<TableRuntime> {
  return startTableRuntime(await bundleTableRules(rulesPath, tempDir), declaredOptions);
}

export function tableShapeChange(
  running: Pick<GameDefinition, 'gameType' | 'minPlayers' | 'maxPlayers'>,
  edited: Pick<GameDefinition, 'gameType' | 'minPlayers' | 'maxPlayers'>,
): string | null {
  const changed: string[] = [];
  if (edited.gameType !== running.gameType) {
    changed.push(`gameType (from "${running.gameType}" to "${edited.gameType}")`);
  }
  if (edited.minPlayers !== running.minPlayers || edited.maxPlayers !== running.maxPlayers) {
    changed.push(
      `the seat range (from ${running.minPlayers}-${running.maxPlayers} to ${edited.minPlayers}-${edited.maxPlayers})`,
    );
  }
  if (changed.length === 0) return null;
  return (
    `This edit changes ${changed.join(' and ')}, which the running table was set up from, so it ` +
    'is still running the rules it had. Stop `boardsmith dev` and start it again to use them.'
  );
}

export function describeTableReload(outcome: RulesReload | null): string | null {
  if (outcome === null) return 'Reloaded. The next game starts on the edited rules.';
  switch (outcome.kind) {
    case 'restored':
      return 'Reloaded. The game goes on from where it was, on the edited rules.';
    case 'replayed':
      return (
        `Reloaded. The game's saved position does not fit the edited rules (${outcome.restoreError}), ` +
        `so it was rebuilt by replaying its ${outcome.moves} move${outcome.moves === 1 ? '' : 's'} on them. ` +
        'Any half-finished selection was dropped.'
      );
    case 'failed':
      return null;
  }
}

export function tableRulesReloadQueue(args: {
  host: Pick<MultiplayerHost, 'reloadRules' | 'tellRulesReload'>;
  running: TableRuntime;
  load: () => Promise<TableRuntime>;
}): RulesReloadQueue & {
  closeRules(): Promise<void>;
} {
  let running = args.running;
  const queue = createRulesReloadQueue<TableRuntime>({
    what: 'table',
    load: args.load,
    adopt: async (runtime) => {
      const refusal = tableShapeChange(args.running.gameDefinition, runtime.gameDefinition);
      if (refusal !== null) {
        await runtime.close();
        throw new Error(refusal);
      }
      let outcome: RulesReload | null;
      try {
        outcome = await args.host.reloadRules(runtime.rules);
      } finally {
        // The host swaps executeOp first, so it runs the edited rules from here even when carry failed, and the old worker can go.
        const replaced = running;
        running = runtime;
        await replaced.close();
      }
      const said = describeTableReload(outcome);
      if (said !== null) console.log(styleText('green', `  ${said}\n`));
    },
    tell: (notice) => args.host.tellRulesReload(notice),
  });
  return Object.assign(queue, { closeRules: () => running.close() });
}
