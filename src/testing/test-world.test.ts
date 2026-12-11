import { describe, it, expect } from 'vitest';
import { createTestWorld, TestWorld } from './test-world.js';
import {
  codewordOf,
  SEATS,
  vaultBundle,
  vaultWorldBlock,
  VaultWorld,
  type Vault,
} from './test-world.test-helper.js';
import { worldAction, worldBudgets, worldClockAction, type WorldDefinition } from '../world/index.js';
import { leaveNothing } from '../world/departure.test-helper.js';

const bundle = (world?: WorldDefinition) => ({ ...vaultBundle(), ...(world ? { world } : {}) });

const bytesOf = (value: unknown): string => JSON.stringify(value);

describe('TestWorld: a resident world a test can construct', () => {
  it('is launched and seated by the time `createTestWorld` resolves', async () => {
    const world = await createTestWorld({ definition: bundle() });

    expect(world.seatCount).toBe(SEATS);
    const view = await world.getPlayerView(1);
    expect(bytesOf(view.state)).toContain('The commons is quiet.');
    for (let seat = 1; seat <= SEATS; seat++) {
      await expect(world.getPlayerView(seat)).resolves.toBeDefined();
    }
    await world.close();
  });

  it("builds its world with the key it is given, keeps the same ids for the same key, and sends the key to no seat (#482)", async () => {
    const key = '0a1b2c3d4e5f60718293a4b5';
    const one = await createTestWorld({ definition: bundle(), elementIdKey: key });
    const again = await createTestWorld({ definition: bundle(), elementIdKey: key });
    const other = await createTestWorld({ definition: bundle(), elementIdKey: 'b5a493827160f5e4d3c2b1a0' });

    const frame = await one.getPlayerView(1);
    expect(bytesOf(frame)).not.toContain(key);
    expect((await again.getPlayerView(1)).state.id).toBe(frame.state.id);
    expect((await other.getPlayerView(1)).state.id).not.toBe(frame.state.id);

    await Promise.all([one.close(), again.close(), other.close()]);
  });

  it('projects the pruned per-seat frame: my vault and the commons, nobody else’s', async () => {
    const world = await createTestWorld({ definition: bundle() });

    const mine = await world.getPlayerView(2);
    const bytes = bytesOf(mine.state);

    expect(bytes).toContain(codewordOf(2));
    expect(bytes).not.toContain(codewordOf(1));
    expect(bytes).not.toContain(codewordOf(3));
    expect(bytes).not.toContain('vault-1');

    await world.close();
  });

  it('drives the world forward: an offer taken moves that seat’s frame and no other', async () => {
    const world = await createTestWorld({ definition: bundle() });

    expect((await world.getPlayerView(1)).offers.map((offer) => offer.name)).toEqual(
      expect.arrayContaining(['stash', 'post']),
    );

    await world.take(1, 'stash');
    await world.take(1, 'stash');

    expect(coinsIn(await world.getPlayerView(1))).toBe(2);
    expect(coinsIn(await world.getPlayerView(2))).toBe(0);

    await world.take(3, 'post');
    expect(bytesOf((await world.getPlayerView(1)).state)).toContain('Seat 3 was here.');

    await world.close();
  });

  it('raises the world’s own refusal when a seat takes something it cannot', async () => {
    const world = await createTestWorld({ definition: bundle() });
    await expect(world.take(1, 'no-such-verb')).rejects.toThrow(/no-such-verb/);
    await world.close();
  });

  it('refuses a command missing a required pick as the caller’s, before a later round reads it (#1328)', async () => {
    const build = worldAction<VaultWorld>('build')
      .chooseFrom('plot', { choices: ['commons@1,1'] })
      .needs(({ args }) => [(args.plot as string).split('@')[0]!])
      .execute(() => {});
    const world = await createTestWorld({
      definition: bundle({ ...vaultWorldBlock(), actions: [build, leaveNothing] } as WorldDefinition),
    });
    await expect(world.take(1, 'build')).rejects.toMatchObject({
      code: 'missing-pick',
      message: 'Missing required selection: plot',
    });
    await world.close();
  });

  it('refuses a re-asked pick missing an earlier required pick as the caller’s, before its round reads it (#1338)', async () => {
    const build = worldAction<VaultWorld>('build')
      .chooseFrom('plot', { choices: ['commons@1,1'] })
      .chooseFrom('size', {
        choices: ['small'],
        needs: ({ args }) => [(args.plot as string).split('@')[0]!],
      })
      .execute(() => {});
    const world = await createTestWorld({
      definition: bundle({ ...vaultWorldBlock(), actions: [build, leaveNothing] } as WorldDefinition),
    });
    await expect(world.resolvePick(1, 'build', 'size', {})).rejects.toMatchObject({
      code: 'missing-pick',
      message: 'Missing required selection: plot',
    });
    await world.close();
  });

  it('offers a pick past the first required one by its shape, and runs its round on the re-ask (#1345)', async () => {
    const build = worldAction<VaultWorld>('build')
      .chooseFrom('plot', { choices: ['commons@1,1'] })
      .chooseFrom('size', {
        choices: ['small'],
        needs: ({ args }) => [(args.plot as string).split('@')[0]!],
      })
      .execute(() => {});
    const world = await createTestWorld({
      definition: bundle({ ...vaultWorldBlock(), actions: [build, leaveNothing] } as WorldDefinition),
    });
    const offer = (await world.offersFor(1)).find((candidate) => candidate.name === 'build')!;
    expect(offer.selections.map((pick) => [pick.name, pick.choices?.length])).toEqual([
      ['plot', 1],
      ['size', undefined],
    ]);
    const size = await world.resolvePick(1, 'build', 'size', { plot: 'commons@1,1' });
    expect(size.choices?.map((choice) => choice.value)).toEqual(['small']);
    await world.close();
  });

  it('offers a required pick after an optional first one by its shape, and runs its round on the re-ask (#1355)', async () => {
    const plots: Record<string, string[]> = { quick: ['commons@1,1'] };
    const build = worldAction<VaultWorld>('build')
      .chooseFrom('note', { choices: ['quick'], optional: true })
      .chooseFrom('plot', {
        choices: ({ args }) => plots[args.note as string]!,
        needs: ({ args }) => [plots[args.note as string]![0]!.split('@')[0]!],
      })
      .execute(() => {});
    const world = await createTestWorld({
      definition: bundle({ ...vaultWorldBlock(), actions: [build, leaveNothing] } as WorldDefinition),
    });
    const offer = (await world.offersFor(1)).find((candidate) => candidate.name === 'build')!;
    expect(offer.selections.map((pick) => [pick.name, pick.choices?.length])).toEqual([
      ['note', 1],
      ['plot', undefined],
    ]);
    const plot = await world.resolvePick(1, 'build', 'plot', { note: 'quick' });
    expect(plot.choices?.map((choice) => choice.value)).toEqual(['commons@1,1']);
    await world.close();
  });

  it("defers a later pick's optional callback to the re-ask, and the command is checked against it (#1986)", async () => {
    const build = worldAction<VaultWorld>('build')
      .chooseFrom('plot', { choices: ['commons@1,1', 'vault@2,2'] })
      .chooseFrom('size', {
        choices: ['small', 'large'],
        optional: ({ args }) => args.plot === 'commons@1,1',
      })
      .execute(() => {});
    const world = await createTestWorld({
      definition: bundle({ ...vaultWorldBlock(), actions: [build, leaveNothing] } as WorldDefinition),
    });
    const offer = (await world.offersFor(1)).find((candidate) => candidate.name === 'build')!;
    expect(offer.selections[1]).toEqual({ name: 'size', type: 'choice', optionalFollowsAnswers: true });
    expect((await world.resolvePick(1, 'build', 'size', { plot: 'commons@1,1' })).optional).toBe(true);
    expect((await world.resolvePick(1, 'build', 'size', { plot: 'vault@2,2' })).optional).toBe(false);
    await expect(world.take(1, 'build', { plot: 'vault@2,2' })).rejects.toThrow(/size/);
    await world.close();
  });

  it("defers a later pick's prompt, multiSelect and orderedList callbacks to the re-ask (#1350)", async () => {
    const plotName = (args: Record<string, unknown>) => (args.plot as string).split('@')[0]!;
    const build = worldAction<VaultWorld>('build')
      .chooseFrom('plot', { choices: ['commons@1,1'] })
      .chooseFrom('size', {
        choices: ['small', 'large'],
        prompt: ({ args }) => `Size for ${plotName(args)}`,
        multiSelect: ({ args }) => ({ min: 1, max: plotName(args).length }),
      })
      .chooseFrom('route', {
        choices: ['north', 'south'],
        prompt: 'Route',
        orderedList: ({ args }) => ({ min: 1, max: plotName(args).length }),
      })
      .execute(() => {});
    const world = await createTestWorld({
      definition: bundle({ ...vaultWorldBlock(), actions: [build, leaveNothing] } as WorldDefinition),
    });
    const offer = (await world.offersFor(1)).find((candidate) => candidate.name === 'build')!;
    expect(offer.selections.slice(1)).toEqual([
      { name: 'size', type: 'choice' },
      { name: 'route', type: 'choice', prompt: 'Route' },
    ]);
    const size = await world.resolvePick(1, 'build', 'size', { plot: 'commons@1,1' });
    expect([size.prompt, size.multiSelect]).toEqual(['Size for commons', { min: 1, max: 7 }]);
    const route = await world.resolvePick(1, 'build', 'route', { plot: 'commons@1,1', size: ['small'] });
    expect(route.orderedList).toEqual({ min: 1, max: 7 });
    await world.close();
  });

  it('moves the revision when a command commits, so a frame can be placed in time', async () => {
    const world = await createTestWorld({ definition: bundle() });
    const before = (await world.getPlayerView(1)).revision;
    await world.take(1, 'stash');
    expect((await world.getPlayerView(1)).revision).toBe(before + 1);
    await world.close();
  });

  it('reports a disabled offer the way the world shell does: on the panel, with its reason', async () => {
    const locked = worldAction<VaultWorld>('locked')
      .prompt('A verb nobody may take yet')
      .needs(() => ['commons'])
      .disabled(() => 'The vault door is shut.')
      .execute(() => {});
    const world = await createTestWorld({
      definition: bundle({ ...vaultWorldBlock(), actions: [locked, leaveNothing] } as WorldDefinition),
    });

    const view = await world.getPlayerView(1);
    expect(view.offers.map((offer) => offer.name)).toEqual(['locked']);
    expect(view.availableActions).toEqual(['locked']);
    expect(view.disabledActions).toEqual({ locked: 'The vault door is shut.' });
    expect(view.canAct).toBe(false);
    expect(view.isMyTurn).toBe(true);

    await world.close();
  });

  it('runs what falls due when the test moves the clock, at its own due time', async () => {
    let ranAt: number[] = [];
    const tickWorld = timedVaultWorld(() => ranAt);
    const world = await createTestWorld({ definition: bundle(tickWorld), now: 1_000 });

    await world.take(1, 'arm');
    ranAt = [];
    expect(ranAt).toEqual([]);

    await world.advanceClock(4_000);
    expect(ranAt).toEqual([]);

    await world.advanceClock(2_000);
    expect(ranAt).toEqual([1_000 + 5_000]);

    await world.close();
  });

  it('runs every due event in one advance, however many drain batches that takes (#912)', async () => {
    const ranAt: number[] = [];
    const world = await createTestWorld({
      definition: bundle(burstVaultWorld(ranAt)),
      budgets: worldBudgets({ drainBatch: 1 }),
      now: 0,
    });

    await world.take(1, 'burst');
    await world.advanceClock(60_000);

    expect(ranAt).toEqual([1_000, 2_000, 3_000]);
    await world.close();
  });

  it('refuses to spin when a handler keeps re-arming the clock at zero delay (#912)', async () => {
    const world = await createTestWorld({
      definition: bundle(spinningVaultWorld()),
      budgets: worldBudgets({ drainBatch: 1 }),
      now: 0,
    });

    await world.take(1, 'spin');

    await expect(world.advanceClock(1_000)).rejects.toThrow(/still due after .* rounds.*zero delay/is);
    await world.close();
  });

  it('answers the whole world for `unredactedElements`, which no single seat can see', async () => {
    const world = await createTestWorld({ definition: bundle() });
    const bytes = bytesOf(await world.unredactedElements());

    for (let seat = 1; seat <= SEATS; seat++) expect(bytes).toContain(codewordOf(seat));

    await world.close();
  });

  it('survives a wake: everything on the next frame came back out of the store', async () => {
    const world = await createTestWorld({ definition: bundle() });
    await world.take(2, 'stash');
    await world.wake();

    const view = await world.getPlayerView(2);
    expect(coinsIn(view)).toBe(1);
    expect(bytesOf(view.state)).toContain(codewordOf(2));

    await world.close();
  });
});

describe('TestWorld: arrivals and re-asked picks, as a host drives them', () => {
  it('announces an arrival through the bundle’s own `onArrive` verb, as the clock', async () => {
    const world = await createTestWorld({ definition: bundle(greetedVaultWorld()) });

    await world.arrive(2);

    expect(bytesOf((await world.getPlayerView(1)).state)).toContain('Seat 2 arrived.');
    await world.close();
  });

  it('arms the timer for an event the arrival verb schedules, so it fires on time (#327)', async () => {
    const ran: number[] = [];
    const world = await createTestWorld({ definition: bundle(welcomingVaultWorld(ran)), now: 0 });

    await world.arrive(1);
    await world.advanceClock(5_000);

    expect(ran).toEqual([1_000]);
    await world.close();
  });

  it('refuses an arrival for a seat that is not watching, and says how to make it one', async () => {
    const world = await createTestWorld({ definition: bundle(greetedVaultWorld()), watching: [1] });

    await expect(world.arrive(3)).rejects.toThrow(/seat 3 is not watching.*watching/is);
    await world.close();
  });

  it('changes nothing when the bundle declares no `onArrive`, exactly as a host does', async () => {
    const world = await createTestWorld({ definition: bundle() });
    const before = world.revision;

    await world.arrive(1);

    expect(world.revision).toBe(before);
    await world.close();
  });

  it('re-asks a later pick with the earlier answers bound', async () => {
    const pair = worldAction<VaultWorld>('pair')
      .prompt('Pair two things')
      .needs(() => ['commons'])
      .chooseFrom('first', { choices: ['a', 'b'] })
      .chooseFrom('second', {
        choices: ({ args }) => (args.first === undefined ? [] : [`${String(args.first)}-1`, `${String(args.first)}-2`]),
      })
      .execute(() => {});
    const world = await createTestWorld({
      definition: bundle({ ...vaultWorldBlock(), actions: [pair, leaveNothing] } as WorldDefinition),
    });

    const pick = await world.resolvePick(1, 'pair', 'second', { first: 'b' });

    expect(pick.choices?.map((choice) => choice.value)).toEqual(['b-1', 'b-2']);
    await world.close();
  });
});

function greetedVaultWorld(): WorldDefinition {
  const base = vaultWorldBlock();
  const greet = worldClockAction<VaultWorld>('greet')
    .prompt('The platform: a seat arriving')
    .needs(() => ['commons'])
    .execute((args, ctx) => {
      const commons = ctx.world.partition('commons') as unknown as { notice: string };
      commons.notice = `Seat ${String(args.seat)} arrived.`;
    });
  return {
    ...base,
    actions: [...base.actions, greet],
    presence: { onArrive: 'greet' },
  } as WorldDefinition;
}

function welcomingVaultWorld(ran: number[]): WorldDefinition {
  const base = vaultWorldBlock();
  const hello = worldClockAction<VaultWorld>('hello')
    .prompt('The platform: a seat arriving')
    .needs(() => ['commons'])
    .execute((_args, ctx) => {
      ctx.world.schedule({ delayMs: 1_000, action: 'welcome', args: {} });
    });
  const welcome = worldClockAction<VaultWorld>('welcome')
    .prompt('The welcome')
    .needs(() => ['commons'])
    .execute((_args, ctx) => {
      ran.push(ctx.world.now);
    });
  return {
    ...base,
    actions: [...base.actions, hello, welcome],
    presence: { onArrive: 'hello' },
  } as WorldDefinition;
}

function coinsIn(view: { state: unknown }): number {
  const found = JSON.stringify(view.state).match(/"tally":"(\**)"/);
  return found === null ? -1 : found[1]!.length;
}

function timedVaultWorld(ranAt: () => number[]): WorldDefinition {
  const base = vaultWorldBlock();
  const arm = worldAction<VaultWorld>('arm')
    .prompt('Arm a beat')
    .needs(() => ['commons'])
    .execute((_args, ctx) => {
      ctx.world.schedule({ delayMs: 5_000, action: 'tick', args: {} });
    });
  const tick = worldClockAction<VaultWorld>('tick')
    .prompt('The beat')
    .needs(() => ['commons'])
    .execute((_args, ctx) => {
      ranAt().push(ctx.world.now);
    });
  return { ...base, actions: [...base.actions, arm, tick] } as WorldDefinition;
}

function burstVaultWorld(ranAt: number[]): WorldDefinition {
  const base = vaultWorldBlock();
  const burst = worldAction<VaultWorld>('burst')
    .prompt('Arm three beats')
    .needs(() => ['commons'])
    .execute((_args, ctx) => {
      for (const delayMs of [1_000, 2_000, 3_000]) ctx.world.schedule({ delayMs, action: 'tick', args: {} });
    });
  const tick = worldClockAction<VaultWorld>('tick')
    .prompt('The beat')
    .needs(() => ['commons'])
    .execute((_args, ctx) => {
      ranAt.push(ctx.world.now);
    });
  return { ...base, actions: [...base.actions, burst, tick] } as WorldDefinition;
}

function spinningVaultWorld(): WorldDefinition {
  const base = vaultWorldBlock();
  const spin = worldAction<VaultWorld>('spin')
    .prompt('Start the whirl')
    .needs(() => ['commons'])
    .execute((_args, ctx) => {
      ctx.world.schedule({ delayMs: 0, action: 'whirl', args: {} });
    });
  const whirl = worldClockAction<VaultWorld>('whirl')
    .prompt('The whirl')
    .needs(() => ['commons'])
    .execute((_args, ctx) => {
      ctx.world.schedule({ delayMs: 0, action: 'whirl', args: {} });
    });
  return { ...base, actions: [...base.actions, spin, whirl] } as WorldDefinition;
}

export type { TestWorld, Vault };
