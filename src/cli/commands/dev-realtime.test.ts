import { describe, it, expect, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { WebSocket as WsClient } from 'ws';

import { endsWithTest, spawnDev } from './dev-project.test-helper.js';
import { freePort } from '../lib/free-port.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { REALTIME_RELAY_PATH, stateChecksum, type RelayMessage } from '../../realtime/index.js';

// Each run starts Vite. A hang guard, not a budget.
vi.setConfig({ testTimeout: 120_000 });

function realtimeProject(): string {
  const cwd = tempTree('bs-dev-realtime-');
  writeFileSync(join(cwd, 'boardsmith.json'), JSON.stringify({ name: 'dash', backend: 'realtime' }));
  writeFileSync(join(cwd, 'index.html'), '<!DOCTYPE html><html><body><canvas id="board"></canvas></body></html>\n');
  return cwd;
}

async function startedDev(cwd: string, flags: string[]) {
  const port = await freePort();
  const run = spawnDev(cwd, port, flags);
  endsWithTest(run.child);
  await new Promise<void>((resolve, reject) => {
    run.child.stdout.on('data', () => {
      if (run.output().includes('Ready!')) resolve();
    });
    run.child.on('exit', () => reject(new Error(`boardsmith dev exited before it was ready:\n${run.output()}`)));
  });
  return { run, port };
}

function page(port: number) {
  const socket = new WsClient(`ws://127.0.0.1:${port}${REALTIME_RELAY_PATH}`);
  const heard: RelayMessage<{ dx: number }>[] = [];
  const waiters: Array<() => void> = [];
  socket.on('message', (data) => {
    heard.push(JSON.parse(String(data)));
    for (const wake of waiters.splice(0)) wake();
  });
  const until = async (done: () => boolean) => {
    while (!done()) await new Promise<void>((wake) => waiters.push(wake));
  };
  return { socket, heard, until };
}

describe('boardsmith dev on a real-time project', () => {
  it('serves the game\'s own page and plays steps on a local relay that seats each page and carries its input', async () => {
    const cwd = realtimeProject();
    const { run, port } = await startedDev(cwd, ['--players', '2']);
    expect(run.output()).toContain('2 seat(s)');
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toContain('<canvas id="board">');

    const first = page(port);
    await first.until(() => first.heard.length >= 1);
    expect(first.heard[0]).toMatchObject({ type: 'start', seats: 2, seat: 1, steps: [] });
    first.socket.send(JSON.stringify({ type: 'input', step: 0, input: { dx: 1 } }));
    await first.until(() => first.heard.some((message) => message.type === 'step' && Object.keys(message.step.inputs).length > 0));
    const carried = first.heard.find((message) => message.type === 'step' && Object.keys(message.step.inputs).length > 0);
    expect(carried).toMatchObject({ type: 'step', step: { inputs: { 1: { dx: 1 } } } });

    const second = page(port);
    await second.until(() => second.heard.length >= 1);
    const start = second.heard[0];
    if (start.type !== 'start') throw new Error(`The relay's first message was ${JSON.stringify(start)}.`);
    expect(start.seat).toBe(2);
    expect(start.seed).toBe((first.heard[0] as typeof start).seed);
    expect(start.steps.length).toBeGreaterThan(0);
    first.socket.close();
    second.socket.close();
    run.child.kill('SIGINT');
    expect((await run.ended).code).toBe(0);
  });

  it('saves where two pages disagree, with the input log to play it again offline, and says where they first differ', async () => {
    const cwd = realtimeProject();
    const { run, port } = await startedDev(cwd, ['--players', '2']);
    const pages = [page(port), page(port)];
    for (const each of pages) await each.until(() => each.heard.some((message) => message.type === 'step'));
    const states = [{ pawns: [{ x: 1 }] }, { pawns: [{ x: 2 }] }];
    pages.forEach((each, index) => each.socket.send(JSON.stringify({ type: 'checksums', from: 0, checksums: [stateChecksum(states[index])] })));
    for (const [index, each] of pages.entries()) {
      await each.until(() => each.heard.some((message) => message.type === 'capture'));
      each.socket.send(JSON.stringify({ type: 'state', step: 0, state: states[index] }));
    }
    await new Promise<void>((resolve) => {
      const check = () => run.output().includes('Replay it offline') && resolve();
      run.child.stderr.on('data', check);
      check();
    });
    expect(run.output()).toContain('Pages disagree after step 0.\n  Page 2 (seat 2) first differs at state.pawns[0].x: 2 there, 1 on page 1.');
    const saved = JSON.parse(readFileSync(join(cwd, '.boardsmith', 'desyncs', 'step-0.json'), 'utf-8'));
    expect(saved).toMatchObject({ seats: 2, step: 0, steps: [{ inputs: {} }], pages: [{ page: 1, state: states[0] }, { page: 2, state: states[1] }] });
    expect(saved.seed).toBe((pages[0].heard[0] as { seed: string }).seed);
    for (const each of pages) each.socket.close();
    run.child.kill('SIGINT');
    expect((await run.ended).code).toBe(0);
  });

  it('refuses table-only flags, naming them, before reading any of them', async () => {
    const flags = ['--bot', '2', '--bot-level', 'nope', '--preset', 'quick', '--seed', 'missing.json'];
    const run = spawnDev(realtimeProject(), await freePort(), flags);
    endsWithTest(run.child);
    const ended = await run.ended;
    expect(ended.code).not.toBe(0);
    expect(ended.output).toContain('--bot, --bot-level, --preset, --seed do not apply to a real-time game');
  });
});
