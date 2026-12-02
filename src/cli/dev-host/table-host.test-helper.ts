import { bundleTableRules, loadTableRuntime, startTableRuntime, type TableRuntime } from '../commands/dev-table-runtime.js';
import { MultiplayerHost, type GameStateFrame, type HostOutbound, type MultiplayerHostOptions } from './multiplayer-host.js';
import { pageFrames } from './page-frames.test-helper.js';
import { rulesProject } from './rules-project.test-helper.js';
import type { createDevHostClientMemory } from './test-client-memory.js';

// The bundle runs the rules worker by its path; this links the tests that use this to it, loading nothing (#1415).
import.meta.glob('./table-rules-worker.ts');

export function tableProject(prefix: string, source: string) {
  const { rulesPath, tempDir, save } = rulesProject(prefix, source);
  const load = (): Promise<TableRuntime> => loadTableRuntime(rulesPath, tempDir, undefined);
  return { save, load };
}

export async function bundledTable(prefix: string, source: string): Promise<() => Promise<TableRuntime>> {
  const { rulesPath, tempDir } = rulesProject(prefix, source);
  const bundlePath = await bundleTableRules(rulesPath, tempDir);
  return () => startTableRuntime(bundlePath, undefined);
}

type OpResponse = { success: boolean; error?: string };

export async function openTable(
  runtime: TableRuntime,
  clients: ReturnType<typeof createDevHostClientMemory>,
  options: Pick<MultiplayerHostOptions, 'makeSeed' | 'clock' | 'idleAction' | 'hostWork'>,
) {
  const sent: Array<{ clientId: string; msg: HostOutbound }> = [];
  const host = new MultiplayerHost({
    ...options,
    playerCount: 1,
    minPlayers: 1,
    maxPlayers: 1,
    executeOp: runtime.rules.executeOp,
    send: (clientId, msg) => {
      sent.push({ clientId, msg });
      clients.remember(clientId, msg);
    },
  });
  await host.handleMessage('dev', { type: 'hello' });
  const frames = (): GameStateFrame[] => pageFrames(sent, 'dev');
  const errors = () =>
    sent.filter((e) => e.msg.type === 'error').map((e) => ({ to: e.clientId, message: (e.msg as { message: string }).message }));
  let request = 0;
  const ask = async (op: string, payload: Record<string, unknown>): Promise<OpResponse | undefined> => {
    const requestId = `${op}-${++request}`;
    await host.handleMessage('dev', { type: 'server_request', requestId, op, payload });
    const response = sent
      .filter((e) => e.msg.type === 'server_response')
      .map((e) => e.msg as Extract<HostOutbound, { type: 'server_response' }>)
      .find((m) => m.requestId === requestId);
    return response?.result as OpResponse | undefined;
  };
  const act = (actionName: string) => ask('action', { actionName, args: {}, boundaryKey: clients.key('dev') });
  return { host, sent, frames, errors, ask, act };
}
