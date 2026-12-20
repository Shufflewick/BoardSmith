// The rebuild is held until the command reaches the host, so sending during the build is a fact, not a race.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { buildFailure, rulesProject } from '../dev-host/rules-project.test-helper.js';
import { openSocketPage, serveSockets } from '../dev-host/socket-page.test-helper.js';
import { takeWorldLock, worldStorePath } from '../dev-host/world-store.js';
import { bundleWorldRules, loadWorldRuntime, openWorldRun, startWorldRuntime, type WorldRuntime } from './dev-world.js';

// The bundle runs the rules worker by its path; this links these tests to it, loading nothing (#1415).
import.meta.glob('../dev-host/world-rules-worker.ts');

function rulesSource(step: number, stateVersion = 0): string {
  return [
    "import { Game, Space } from 'boardsmith';",
    "import { worldAction, worldClockAction } from 'boardsmith/world';",
    'class Fire extends Space { logs = 0; }',
    'class Camp extends Game {',
    '  constructor(options: ConstructorParameters<typeof Game>[0]) {',
    '    super(options);',
    '    this.registerElements([Fire]);',
    '  }',
    '}',
    'export const gameDefinition = {',
    '  gameClass: Camp,',
    "  gameType: 'world-rules-reload',",
    '  world: {',
    '    maxPlayers: 2,',
    `    stateVersion: ${stateVersion},`,
    "    actions: [worldAction('stoke').needs(() => ['fire'])",
    `      .execute((_args: unknown, ctx: { world: { partition(name: string): unknown } }) => { (ctx.world.partition('fire') as Fire).logs += ${step}; }),`,
    "      worldAction('kindle').needs(() => ['fire'])",
    "      .execute((_args: unknown, ctx: { world: { schedule(event: object): void } }) => { ctx.world.schedule({ delayMs: 1_000, action: 'burn', args: {} }); }),",
    "      worldClockAction('burn').needs(() => ['fire'])",
    `      .execute((_args: unknown, ctx: { world: { partition(name: string): unknown } }) => { (ctx.world.partition('fire') as Fire).logs += ${step}; }), worldAction('leave').needs(() => []).execute(() => {})],`,
    "    vacate: 'leave',",
    "    view: () => ['fire'],",
    "    genesis: (game: Camp) => ({ fire: game.create(Fire, 'fire') }),",
    '  },',
    '};',
  ].join('\n');
}

type Rules = () => Promise<WorldRuntime>;

// Each start is a fresh worker on the bundle, since a reload stops the worker of the rules it replaces (#885).
async function worldRules(source: string): Promise<Rules> {
  const { rulesPath, tempDir } = rulesProject('bs-world-rules-reload-', source);
  const bundlePath = await bundleWorldRules(rulesPath, tempDir);
  return () => startWorldRuntime(bundlePath);
}

// Bundling is slow, so it happens while the file is collected and no test timeout applies (#363).
const beforeEdit = await worldRules(rulesSource(1));
const afterEdit = await worldRules(rulesSource(10));
// Builds, but cannot open a world written under stateVersion 0: it bumps the version with no migration (#381).
const unopenableEdit = await worldRules(rulesSource(10, 1));
const broken = rulesProject('bs-world-rules-reload-', 'export const gameDefinition = ;');
const brokenEdit = await buildFailure(() => loadWorldRuntime(broken.rulesPath, broken.tempDir));

const closing: Array<() => Promise<void>> = [];
beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
  vi.restoreAllMocks();
});

async function serveWorld(edit: Rules | Error) {
  let rebuildWaitsFor: Promise<void> = Promise.resolve();
  const cwd = tempTree('bs-world-rules-reload-run-');
  const run = await openWorldRun({
    cwd,
    displayName: 'Camp',
    port: 5173,
    runtime: await beforeEdit(),
    reloadRules: async () => {
      await rebuildWaitsFor;
      if (edit instanceof Error) throw edit;
      return edit();
    },
  });
  const server = await serveSockets(run.connections.accept);
  closing.push(async () => {
    run.connections.forgetAll();
    await server.close();
    await run.close();
  });
  const page = await openSocketPage(server.port, 'p1', (f) => f.type === 'world_offers');
  let request = 0;
  const act = (action: string) => {
    const requestId = `${action}-${++request}`;
    const answer = page.next((f) => f.type === 'world_response' && f.requestId === requestId);
    page.send({ type: 'action', requestId, order: { id: `order-${request}`, at: Date.now() }, action, args: {} });
    return answer;
  };
  const stoke = () => act('stoke');
  const logs = () => {
    const view = JSON.stringify(page.frames.filter((f) => f.type === 'world_state').at(-1)?.view);
    return Number(/"logs":(\d+)/.exec(view)?.[1]);
  };
  const saveHeldUntil = (until: Promise<void>) => {
    rebuildWaitsFor = until;
    return run.queue.saved('src/rules/index.ts');
  };
  const stokeDuringRebuild = async () => {
    const reloaded = saveHeldUntil(server.received((m) => m.type === 'action'));
    const answer = stoke();
    await reloaded;
    return answer;
  };
  const refusedDuringRebuild = async (reason: string) => {
    const refused = await stokeDuringRebuild();
    expect(refused.ok).toBe(false);
    expect(refused.message).toContain(reason);
    expect(page.frames.some((f) => f.type === 'world_reload')).toBe(false);
    expect(await stoke()).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(logs()).toBe(2));
    return refused;
  };
  expect(await stoke()).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(logs()).toBe(1));
  return { run, server, page, act, saveHeldUntil, stokeDuringRebuild, refusedDuringRebuild, logs };
}

describe('#379: a world command sent while the edited rules are still building', () => {
  it('waits for the edited rules and runs on them', async () => {
    const world = await serveWorld(afterEdit);
    const reloadNow = world.page.next((f) => f.type === 'world_reload');
    expect(await world.stokeDuringRebuild()).toMatchObject({ ok: true });
    await reloadNow;
    expect(world.logs()).toBe(11);
    const told = world.page.frames
      .filter((f) => f.type === 'world_rules_reload' || f.type === 'world_reload')
      .map((f) => f.state ?? f.type);
    expect(told).toEqual(['reloading', 'world_reload']);
  }, 30_000);

  it('refuses the command with the rebuild error when the edit does not build, and stays on the old rules', async () => {
    const world = await serveWorld(brokenEdit);
    const refused = await world.refusedDuringRebuild(
      'Your edited rules did not load, so this world is still running the ones it had',
    );
    expect(refused.message).toContain(brokenEdit.message);
    await vi.waitFor(() =>
      expect(world.page.frames.filter((f) => f.type === 'world_rules_reload').at(-1)).toMatchObject({
        state: 'failed',
        message: refused.message,
      }),
    );
  }, 30_000);
});

describe('#381: an edit that builds but cannot open the world', () => {
  it('refuses the held command, and the world goes on, on the rules it had', async () => {
    const world = await serveWorld(unopenableEdit);
    const refused = await world.refusedDuringRebuild(
      'Those rules cannot run this world, so it is still running the ones it had',
    );
    expect(refused.message).toContain('stateVersion');
  }, 30_000);
});

// The world's clock is its worker's (#885), so the test orders events instead of driving time.
async function burnDuringRebuild(edit: Rules | Error) {
  const world = await serveWorld(edit);
  const queue = world.run.queue;
  const hold = queue.hold.bind(queue);
  const alarmHeld = new Promise<void>((resolve) => {
    vi.spyOn(queue, 'hold').mockImplementation((work) => {
      resolve();
      hold(work);
    });
  });
  const kindled = world.server.received((m) => m.type === 'action' && m.action === 'kindle');
  const answered = world.act('kindle');
  await kindled;
  const reloaded = world.saveHeldUntil(alarmHeld);
  expect(await answered).toMatchObject({ ok: true });
  await reloaded;
  return world;
}

describe('#387: a scheduled event that comes due while the edited rules are still building', () => {
  it('runs on the edited rules once they are in place', async () => {
    const world = await burnDuringRebuild(afterEdit);
    await vi.waitFor(() => expect(world.page.frames.some((f) => f.type === 'world_reload')).toBe(true));
    const greeted = world.page.next((f) => f.type === 'world_offers');
    world.page.send({ type: 'hello', clientId: 'p1' });
    await greeted;
    await vi.waitFor(() => expect(world.logs()).toBe(11));
  }, 30_000);

  it('runs on the old rules when the edit does not build', async () => {
    const world = await burnDuringRebuild(brokenEdit);
    await vi.waitFor(() => expect(world.logs()).toBe(2));
  }, 30_000);
});

function intercepted(
  runtime: WorldRuntime,
  around: (type: string, payload: unknown, call: (type: string, payload: unknown) => Promise<unknown>) => Promise<unknown>,
): WorldRuntime {
  const call = runtime.worker.call.bind(runtime.worker);
  vi.spyOn(runtime.worker, 'call').mockImplementation(((type: string, payload: unknown) =>
    around(type, payload, call)) as typeof runtime.worker.call);
  return runtime;
}

describe('#1040: a second run started during a reload', () => {
  it('is refused, naming the run that holds the world, and the reload goes on', async () => {
    const cwd = tempTree('bs-world-reload-lock-');
    const runOn = async (port: number, reloadRules: () => Promise<WorldRuntime>) => {
      const runtime = await beforeEdit();
      closing.push(() => runtime.worker.close());
      return openWorldRun({ cwd, displayName: 'Camp', port, runtime, reloadRules });
    };
    let second: ReturnType<typeof runOn> | undefined;
    const reopened = async () =>
      intercepted(await afterEdit(), async (type, payload, call) => {
        // The old worker has closed the store and this one has not opened it: the gap a second run used to take.
        if (type === 'open') {
          second ??= runOn(5174, beforeEdit);
          await second.catch(() => {});
        }
        return call(type, payload);
      });
    const first = await runOn(5173, reopened);
    closing.push(() => first.close());
    await first.queue.saved('src/rules/index.ts');
    const outcome = await second!.then(
      (run) => {
        closing.push(() => run.close());
        return run;
      },
      (error: Error) => error,
    );
    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as Error).message).toContain(`(pid ${process.pid}, port 5173)`);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Reloaded. The world is durable'));
  }, 30_000);

  it('lets go of the world when it fails to start', async () => {
    const cwd = tempTree('bs-world-start-lock-');
    const launched = await openWorldRun({ cwd, displayName: 'Camp', port: 5173, runtime: await beforeEdit(), reloadRules: beforeEdit });
    await launched.close();
    const unopenable = await unopenableEdit();
    closing.push(() => unopenable.worker.close());

    await expect(
      openWorldRun({ cwd, displayName: 'Camp', port: 5173, runtime: unopenable, reloadRules: unopenableEdit }),
    ).rejects.toThrow('stateVersion');
    takeWorldLock(worldStorePath(cwd)).release();
  }, 30_000);

  it('lets go of the world when closing it fails', async () => {
    const cwd = tempTree('bs-world-close-lock-');
    const failingClose = intercepted(await beforeEdit(), async (type, payload, call) => {
      const answer = await call(type, payload);
      if (type === 'close') throw new Error('the disk went away');
      return answer;
    });
    const run = await openWorldRun({ cwd, displayName: 'Camp', port: 5173, runtime: failingClose, reloadRules: beforeEdit });
    await expect(run.close()).rejects.toThrow('the disk went away');
    takeWorldLock(worldStorePath(cwd)).release();
  }, 30_000);
});

type WorldRun = Awaited<ReturnType<typeof openWorldRun>>;

describe('#1490: reading the world while its rules reload', () => {
  it('waits for the reload and reads the reopened world, not the closed one', async () => {
    let readDuringReload: ReturnType<WorldRun['read']> | undefined;
    const run: WorldRun = await openWorldRun({
      cwd: tempTree('bs-world-rules-reload-run-'),
      displayName: 'Camp',
      port: 5173,
      runtime: await beforeEdit(),
      reloadRules: async () => {
        const rules = await afterEdit();
        const call = <T,>(type: string, payload?: unknown): Promise<T> => {
          if (type === 'open') readDuringReload = run.read();
          return rules.worker.call<T>(type, payload);
        };
        return { ...rules, worker: Object.create(rules.worker, { call: { value: call } }) as typeof rules.worker };
      },
    });
    closing.push(() => run.close());

    await run.queue.saved('src/rules/index.ts');

    expect((await readDuringReload!).partitions.map((partition) => partition.name)).toEqual(['fire']);
  }, 30_000);
});

describe('#2103: a reload that lands while the world is closing', () => {
  async function runReloadingTo(cwd: string, edit: () => Promise<WorldRuntime>): Promise<WorldRun> {
    return openWorldRun({ cwd, displayName: 'Camp', port: 5173, runtime: await beforeEdit(), reloadRules: edit });
  }

  it('stops rules that finish loading after the world closed, and opens nothing on them', async () => {
    const cwd = tempTree('bs-world-late-reload-');
    let rebuilt!: () => void;
    const rebuilding = new Promise<void>((resolve) => (rebuilt = resolve));
    const opened: string[] = [];
    let late: WorldRuntime | undefined;
    const run = await runReloadingTo(cwd, async () => {
      await rebuilding;
      late = intercepted(await afterEdit(), (type, payload, call) => {
        opened.push(type);
        return call(type, payload);
      });
      return late;
    });

    const reloaded = run.queue.saved('src/rules/index.ts');
    await run.close();
    rebuilt();
    await reloaded;

    expect(opened).toEqual([]);
    expect(late!.worker.alive).toBe(false);
    takeWorldLock(worldStorePath(cwd)).release();
  }, 30_000);

  it('closes the world the reload opened when the close came while it was opening', async () => {
    const cwd = tempTree('bs-world-closing-reload-');
    let closedDuringOpen: Promise<void> | undefined;
    let swapped: WorldRuntime | undefined;
    const run: WorldRun = await runReloadingTo(cwd, async () => {
      swapped = intercepted(await afterEdit(), (type, payload, call) => {
        // Not awaited: the close waits for this open to finish.
        if (type === 'open') closedDuringOpen ??= run.close();
        return call(type, payload);
      });
      return swapped;
    });

    await run.queue.saved('src/rules/index.ts');
    await closedDuringOpen;

    expect(swapped!.worker.alive).toBe(false);
    expect(console.log).not.toHaveBeenCalledWith(expect.stringContaining('Reloaded. The world is durable'));
    takeWorldLock(worldStorePath(cwd)).release();
  }, 30_000);
});
