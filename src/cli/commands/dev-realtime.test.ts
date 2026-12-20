import { describe, it, expect, vi } from 'vitest';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { WebSocket as WsClient } from 'ws';

import { endsWithTest, spawnDev } from './dev-project.test-helper.js';
import { freePort } from '../lib/free-port.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { REALTIME_PROTOCOL_VERSION, stateChecksum, REALTIME_RELAY_PATH, type PageMessage, type RelayMessage } from '../../realtime/protocol.js';

// Each run starts Vite. A hang guard, not a budget.
vi.setConfig({ testTimeout: 120_000 });

const BOT_RULES =
  'export const realtimeGame = { seats: { min: 2, max: 3 }, setup: () => ({ steps: 0 }), step: (state: { steps: number }) => ({ steps: state.steps + 1 }), ' +
  'outcome: () => null, botInput: () => ({ dx: 1 }) };\n';

function realtimeProject(rules?: string): string {
  const cwd = tempTree('bs-dev-realtime-');
  writeFileSync(join(cwd, 'boardsmith.json'), JSON.stringify({ name: 'dash', backend: 'realtime' }));
  writeFileSync(join(cwd, 'index.html'), '<!DOCTYPE html><html><body><canvas id="board"></canvas></body></html>\n');
  mkdirSync(join(cwd, 'src', 'rules'), { recursive: true });
  writeFileSync(
    join(cwd, 'src', 'rules', 'index.ts'),
    rules ?? 'export const realtimeGame = { seats: { min: 1, max: 3 }, setup: () => ({ steps: 0 }), step: (state: { steps: number }) => ({ steps: state.steps + 1 }), outcome: () => null };\n',
  );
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

type HeldMatch = Pick<Extract<PageMessage<null>, { type: 'hello' }>, 'match' | 'seat' | 'held'>;

function page(port: number, player?: string, holding?: HeldMatch) {
  const url = new URL(`ws://127.0.0.1:${port}${REALTIME_RELAY_PATH}`);
  if (player !== undefined) url.searchParams.set('play', player);
  const socket = new WsClient(url);
  socket.on('open', () => socket.send(JSON.stringify({ type: 'hello', version: REALTIME_PROTOCOL_VERSION, match: null, seat: null, held: null, ...holding })));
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
  it('serves the dev host at / and the game\'s own page at /index.html, and plays steps on a local relay that seats each page and carries its input', async () => {
    const cwd = realtimeProject();
    const { run, port } = await startedDev(cwd, ['--players', '2']);
    expect(run.output()).toContain('2 seat(s)');
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toContain('realtime-host-main.ts');
    expect(await (await fetch(`http://127.0.0.1:${port}/index.html`)).text()).toContain('<canvas id="board">');

    const first = page(port);
    await first.until(() => first.heard.length >= 1);
    expect(first.heard[0]).toMatchObject({ type: 'snapshot', match: { seats: 2 }, seat: 1, base: { from: 'setup' }, steps: [] });
    first.socket.send(JSON.stringify({ type: 'input', step: 0, input: { dx: 1 } }));
    await first.until(() => first.heard.some((message) => message.type === 'step' && Object.keys(message.step.inputs).length > 0));
    const carried = first.heard.find((message) => message.type === 'step' && Object.keys(message.step.inputs).length > 0);
    expect(carried).toMatchObject({ type: 'step', step: { inputs: { 1: { dx: 1 } } } });

    const second = page(port);
    await second.until(() => second.heard.length >= 1);
    const [snapshot] = second.heard;
    if (snapshot.type !== 'snapshot') throw new Error(`The relay's first message was ${JSON.stringify(snapshot)}.`);
    expect(snapshot.seat).toBe(2);
    expect(snapshot.match).toEqual((first.heard[0] as typeof snapshot).match);
    expect(snapshot.steps.length).toBeGreaterThan(0);
    first.socket.close();
    second.socket.close();
    run.stop('SIGINT');
    expect((await run.ended).code).toBe(0);
  });

  it('starts a new match at the checked-in count even if a page tries to recover an older match', async () => {
    const { run, port } = await startedDev(realtimeProject(), ['--lobby']);
    const host = new WsClient(`ws://127.0.0.1:${port}${REALTIME_RELAY_PATH}?check-in=browser.host`);
    try {
      await once(host, 'message');
      const combined = once(host, 'message');
      const guest = new WsClient(`ws://127.0.0.1:${port}${REALTIME_RELAY_PATH}?check-in=guest`);
      expect(JSON.parse(String((await combined)[0]))).toMatchObject({ type: 'lobby', stage: 'check-in', missing: 0, players: [{ name: 'Player 1' }, { name: 'Player 2' }] });
      const started = once(host, 'message');
      host.send(JSON.stringify({ type: 'start' }));
      expect(JSON.parse(String((await started)[0]))).toEqual({ type: 'lobby_started' });

      const stale = page(port, 'watcher', { match: { id: 'previous', seed: 'old', seats: 1 }, seat: 1, held: { step: 0, checksum: 0 } });
      await stale.until(() => stale.heard.length > 0);
      expect(stale.heard[0]).toMatchObject({ type: 'refused' });

      const extra = page(port, 'browser.extra');
      await extra.until(() => extra.heard.length > 0);
      expect(extra.heard[0]).toMatchObject({ type: 'snapshot', seat: null });
      extra.socket.close();

      const players = [page(port, 'browser.host'), page(port, 'guest')];
      for (const [index, each] of players.entries()) {
        await each.until(() => each.heard.length > 0);
        expect(each.heard[0]).toMatchObject({ type: 'snapshot', match: { seats: 2 }, seat: index + 1 });
        each.socket.close();
      }
      stale.socket.close();
      guest.close();
    } finally {
      host.close();
      run.stop('SIGINT');
      await run.ended;
    }
  });

  it('saves where two pages disagree, with the input log to play it again offline, and says where they first differ', async () => {
    const cwd = realtimeProject();
    const { run, port } = await startedDev(cwd, ['--players', '2']);
    const pages = [page(port), page(port)];
    for (const each of pages) await each.until(() => each.heard.some((message) => message.type === 'step'));
    const states = [{ pawns: [{ x: 1 }] }, { pawns: [{ x: 2 }] }];
    pages.forEach((each, index) => each.socket.send(JSON.stringify({ type: 'checksums', snapshot: 1, from: 0, checksums: [stateChecksum(states[index])] })));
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
    const [snapshot] = pages[0].heard;
    if (snapshot.type !== 'snapshot') throw new Error(`The relay's first message was ${JSON.stringify(snapshot)}.`);
    const saved = JSON.parse(readFileSync(join(cwd, '.boardsmith', 'desyncs', `${snapshot.match.seed}-step-0.json`), 'utf-8'));
    expect(saved).toMatchObject({ seats: 2, step: 0, steps: [{ inputs: {} }], pages: [{ page: 1, state: states[0] }, { page: 2, state: states[1] }] });
    for (const each of pages) each.socket.close();
    run.stop('SIGINT');
    expect((await run.ended).code).toBe(0);
  });

  it('seats the game at its fewest seats unless told otherwise, and refuses a seat count outside its range', async () => {
    const cwd = realtimeProject();
    const { run } = await startedDev(cwd, []);
    expect(run.output()).toContain('1 seat(s)');
    run.stop('SIGINT');
    expect((await run.ended).code).toBe(0);
    const refused = spawnDev(cwd, await freePort(), ['--players', '4']);
    endsWithTest(refused.child);
    const ended = await refused.ended;
    expect(ended.code).not.toBe(0);
    expect(ended.output).toContain('--players takes a whole number from 1 to 3 for this game, got "4".');
  });

  it('refuses table-only flags, naming them, before reading any of them', async () => {
    const flags = ['--bot', 'x', '--bot-level', 'nope', '--preset', 'quick', '--seed', 'missing.json'];
    const run = spawnDev(realtimeProject(), await freePort(), flags);
    endsWithTest(run.child);
    const ended = await run.ended;
    expect(ended.code).not.toBe(0);
    expect(ended.output).toContain('--bot-level, --preset, --seed do not apply to a real-time game');
  });

  it('gives the seats --bot names to the game\'s bots on every step, so a page takes the next seat and one past the last watches', async () => {
    const { run, port } = await startedDev(realtimeProject(BOT_RULES), ['--players', '2', '--bot', '2']);
    try {
      expect(run.output()).toContain('Bots play seat 2.');
      const first = page(port);
      // Seated before the second page connects, since seats go in the order hellos arrive.
      await first.until(() => first.heard.length > 0);
      const second = page(port);
      await first.until(() => first.heard.some((message) => message.type === 'step'));
      await second.until(() => second.heard.length > 0);
      expect(first.heard[0]).toMatchObject({ type: 'snapshot', seat: 1 });
      expect(second.heard[0]).toMatchObject({ type: 'snapshot', seat: null });
      expect(first.heard.find((message) => message.type === 'step')).toMatchObject({ step: { inputs: {}, bots: [2] } });
      first.socket.close();
      second.socket.close();
    } finally {
      run.stop('SIGINT');
      await run.ended;
    }
  });

  it('refuses --bot for a game without botInput, and a bot seat past the seats it plays at', async () => {
    const noBots = spawnDev(realtimeProject(), await freePort(), ['--bot', '1']);
    endsWithTest(noBots.child);
    expect((await noBots.ended).output).toContain('--bot gives seats to the game\'s bots, but its realtimeGame defines no botInput.');
    const past = spawnDev(realtimeProject(BOT_RULES), await freePort(), ['--bot', '3']);
    endsWithTest(past.child);
    expect((await past.ended).output).toContain('--bot takes seats from 1 to 2 for this game, got "3".');
  });

  it('lets one browser start a lobby alone, the game\'s bots filling the seats no player checked in for', async () => {
    const { run, port } = await startedDev(realtimeProject(BOT_RULES), ['--lobby']);
    const host = new WsClient(`ws://127.0.0.1:${port}${REALTIME_RELAY_PATH}?check-in=browser.host`);
    try {
      const [roster] = await once(host, 'message');
      expect(JSON.parse(String(roster))).toMatchObject({ stage: 'check-in', missing: 0, players: [{ name: 'Player 1' }], bots: [2] });
      const started = once(host, 'message');
      host.send(JSON.stringify({ type: 'start' }));
      await started;
      const player = page(port, 'browser.host');
      await player.until(() => player.heard.some((message) => message.type === 'step'));
      expect(player.heard[0]).toMatchObject({ type: 'snapshot', match: { seats: 2 }, seat: 1 });
      expect(player.heard.find((message) => message.type === 'step')).toMatchObject({ step: { bots: [2] } });
      player.socket.close();
    } finally {
      host.close();
      run.stop('SIGINT');
      await run.ended;
    }
  });

  it('seats the players who check in before the bots --bot does not name, around the seats it does', async () => {
    const { run, port } = await startedDev(realtimeProject(BOT_RULES), ['--lobby', '--bot', '1']);
    const host = new WsClient(`ws://127.0.0.1:${port}${REALTIME_RELAY_PATH}?check-in=browser.host`);
    try {
      await once(host, 'message');
      const combined = once(host, 'message');
      const guest = new WsClient(`ws://127.0.0.1:${port}${REALTIME_RELAY_PATH}?check-in=guest`);
      expect(JSON.parse(String((await combined)[0]))).toMatchObject({ missing: 0, players: [{ name: 'Player 1' }, { name: 'Player 2' }], bots: [1] });
      const started = once(host, 'message');
      host.send(JSON.stringify({ type: 'start' }));
      await started;
      const players = [page(port, 'browser.host'), page(port, 'guest')];
      for (const [index, each] of players.entries()) {
        await each.until(() => each.heard.length > 0);
        expect(each.heard[0]).toMatchObject({ type: 'snapshot', match: { seats: 3 }, seat: index + 2 });
        each.socket.close();
      }
      guest.close();
    } finally {
      host.close();
      run.stop('SIGINT');
      await run.ended;
    }
  });
});
