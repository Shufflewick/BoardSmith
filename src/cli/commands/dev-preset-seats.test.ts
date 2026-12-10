import { describe, it, expect, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { devProject, endsWithTest, spawnDev } from './dev-project.test-helper.js';
import { freePort } from '../lib/free-port.js';
import { createDevHostClient } from '../../client/dev-host-client.js';
import { openSocketPage } from '../dev-host/socket-page.test-helper.js';

// Each run bundles the rules and starts Vite. A hang guard, not a budget.
vi.setConfig({ testTimeout: 120_000 });

const ROLE = { id: 'role', type: 'exclusive', label: 'Sheriff', default: 'last', choices: [{ value: 'sheriff', label: 'Sheriff' }] };
const PALETTE = [
  { id: 'red', hex: '#e74c3c', label: 'Red' },
  { id: 'blue', hex: '#3498db', label: 'Blue' },
  { id: 'grey', hex: '#95a5a6', label: 'Grey' },
];

async function projectWithPresets(presets: string): Promise<string> {
  const cwd = await devProject(false);
  const rules = join(cwd, 'src', 'rules', 'index.ts');
  const source = readFileSync(rules, 'utf-8');
  const anchor = '  metrics,\n} as const;';
  expect(source).toContain(anchor);
  writeFileSync(rules, source.replace(anchor, `  metrics,\n  presets: ${presets},\n} as const;`));
  const configPath = join(cwd, 'boardsmith.json');
  const config = JSON.parse(readFileSync(configPath, 'utf-8'));
  writeFileSync(configPath, JSON.stringify({ ...config, playerOptions: [ROLE], colorPalette: PALETTE }, null, 2));
  return cwd;
}

type Seat = { seat: number; bot: boolean; playerOptions: Record<string, unknown> };
type Started = { view: { state: { players: Array<{ seat: number; color: string }> } } };

async function openTable(cwd: string, flags: string[]) {
  const port = await freePort();
  const run = spawnDev(cwd, port, flags);
  endsWithTest(run.child);
  const ready = await new Promise<boolean>((resolve) => {
    run.child.stdout.on('data', () => {
      if (run.output().includes('Ready!')) resolve(true);
    });
    run.child.on('exit', () => resolve(false));
  });
  expect(ready, run.output()).toBe(true);
  return { run, address: `ws://127.0.0.1:${port}/__boardsmith/ws` };
}

async function tableOf(cwd: string, flags: string[]): Promise<{ started: Started; seats: Seat[]; output: string }> {
  const { run, address } = await openTable(cwd, flags);
  try {
    const client = createDevHostClient(address);
    await client.opened;
    const firstGame = new Promise<Started>((resolve) => {
      client.onMessage((msg) => {
        if (msg.type === 'game_state') resolve(msg as unknown as Started);
      });
    });
    client.hello();
    const started = await firstGame;
    const lobby = await client.getLobby();
    client.close();
    // The wire's seat carries bot and playerOptions, which the client's reply type leaves out.
    return { started, seats: lobby.seats as unknown as Seat[], output: run.output() };
  } finally {
    run.child.kill('SIGINT');
    await run.ended;
  }
}

describe('boardsmith dev --preset sets up each seat (#1544)', () => {
  it('gives the exclusive option, colours and bots to the seats the preset names', async () => {
    const cwd = await projectWithPresets(
      `[{ name: 'Play as Sheriff', players: [{ color: '#95a5a6', playerOptions: { role: 'sheriff' } }, { color: '#e74c3c', isBot: true, botLevel: 'easy' }] }]`,
    );

    const { started, seats, output } = await tableOf(cwd, ['--preset', 'Play as Sheriff']);

    expect(output).toContain('Seats: 2 (open seats play as bot, level medium; seats left to bots: 2 at easy).');

    expect(started.view.state.players.map(({ seat, color }) => ({ seat, color }))).toEqual([
      { seat: 1, color: '#95a5a6' },
      { seat: 2, color: '#e74c3c' },
    ]);
    expect(seats.map(({ seat, bot, playerOptions }) => ({ seat, bot, playerOptions }))).toEqual([
      { seat: 1, bot: false, playerOptions: { role: 'sheriff' } },
      { seat: 2, bot: true, playerOptions: {} },
    ]);
  });

  it('keeps every preset seat in a lobby, counting bots and letting people take those seats after Start', async () => {
    const cwd = await projectWithPresets(
      `[{ name: 'Three seats', players: [{}, { isBot: true, botLevel: 'easy' }, {}] }]`,
    );
    const { run, address } = await openTable(cwd, ['--lobby', '--preset', 'Three seats']);
    const waiting = (frame: { type: string; stage?: string }) => frame.type === 'lobby' && frame.stage === 'check-in';
    try {
      const host = await openSocketPage(address, 'host', waiting);
      expect(host.frames.find(waiting)).toMatchObject({ host: true, missing: 1, bots: [2] });
      const premature = host.next((frame) => frame.type === 'error' || waiting(frame));
      host.send({ type: 'start' });
      host.send({ type: 'hello', clientId: 'host' });
      expect(await premature).toMatchObject({ type: 'error', message: 'Wait for every required player to check in.' });

      const guest = await openSocketPage(address, 'guest', waiting);
      expect(guest.frames.find(waiting)).toMatchObject({ host: false, missing: 0, bots: [2] });
      const unauthorized = guest.next((frame) => frame.type === 'error' || waiting(frame));
      guest.send({ type: 'start' });
      guest.send({ type: 'hello', clientId: 'guest' });
      expect(await unauthorized).toMatchObject({ type: 'error', message: 'Only the lobby host can start the game.' });

      const roster = host.next((frame) => frame.type === 'lobby' && frame.phase === 'playing');
      const guestSeat = guest.next((frame) => frame.type === 'init');
      host.send({ type: 'start' });
      expect(await roster).toMatchObject({ playerCount: 3, seats: [{ seat: 1, mine: true }, { seat: 2, bot: true }, { seat: 3, held: true }] });
      expect(await guestSeat).toMatchObject({ seat: 3 });

      const late = await openSocketPage(address, 'late', (frame) => frame.type === 'lobby');
      const tookBotSeat = late.next((frame) => frame.type === 'init');
      late.send({ type: 'join', seat: 2 });
      expect(await tookBotSeat).toMatchObject({ seat: 2 });
      for (const { socket } of [host, guest, late]) socket.close();
    } finally {
      run.child.kill('SIGINT');
      await run.ended;
    }
  });

  it('refuses to start a game whose preset seat sets a player option outside playerOptions, naming the preset', async () => {
    const cwd = await projectWithPresets(`[{ name: 'Old shape', players: [{ role: true }, { role: false }] }]`);

    const ended = await spawnDev(cwd, await freePort()).ended;

    expect(ended.code, ended.output).toBe(1);
    expect(ended.output).toContain('This game\'s preset "Old shape" cannot be used: seat 1 sets "role", which a preset seat does not take.');
  });
});
