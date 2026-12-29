import { describe, expect, expectTypeOf, it } from 'vitest';
import { addressedTo, defineSchema, rulesFor, value, worldRulesFor } from '../index.js';
import { checkHostedWorld, world } from '../testing.js';
import { frontier, PLOTS_APART } from './frontier.js';
import { notes } from './notes.js';

const grant = { id: 'grant-1', ordinal: 1, claimedAt: 0 };

describe('a frontier world that takes referrals', () => {
  it('runs onJoin with the inviter seat, so a referred seat settles beside the one who invited it', () => {
    const run = world(frontier);
    run.play(1, 'settle');
    run.join(3, 1);
    const settled = run.play(3, 'settle');
    expect(addressedTo(settled.log, 3)).toEqual([`Seat 3 settles plot ${PLOTS_APART + 1}.`]);
  });

  it("runs onGrant for the inviter's seat with the platform's grant, which the world takes once per grant id", () => {
    const run = world(frontier, { now: 1_000 });
    const first = run.grant(1, grant);
    expect(addressedTo(first.log, 1)).toEqual(['Your referral number 1 earned you a star.']);
    expect(addressedTo(first.log, 2)).toEqual([]);
    run.grant(1, grant);
    run.grant(1, { id: 'grant-2', ordinal: 2, claimedAt: 1_000 });
    expect(run.partitions['rewards/1']).toEqual({ grants: ['grant-1', 'grant-2'], stars: 2 });
  });

  it('refuses a join whose seats are not two different seats of the world', () => {
    const run = world(frontier);
    expect(() => run.join(9, 1)).toThrow("Seat 9's join was refused: There is no seat 9 in this world.");
    expect(() => run.join(2, 9)).toThrow("Seat 2's join was refused: Seat 2 was referred by seat 9, which is not a seat in this world. Give the inviter's seat from 1 to 4.");
    expect(() => run.join(2, 2)).toThrow("Seat 2's join was refused: Seat 2 cannot have referred itself. Give the seat of the player who invited it.");
  });

  it("refuses a grant that is not the platform's: no id, an ordinal that is no count, or a claim time that is no time", () => {
    const run = world(frontier, { now: 1_000 });
    expect(() => run.grant(1, { ...grant, id: '' })).toThrow("Seat 1's grant was refused: A referral grant's id is a string of 1 to 128 characters; this one gives \"\".");
    expect(() => run.grant(1, { ...grant, ordinal: 0 })).toThrow("Seat 1's grant was refused: A referral grant's ordinal counts the inviter's referrals from 1; this one gives 0.");
    expect(() => run.grant(1, { ...grant, claimedAt: -1 })).toThrow("Seat 1's grant was refused: A referral grant's claim time is a whole number of ms, 0 or more; this one gives -1.");
    expect(() => run.grant(1, { ...grant, claimedAt: 1.5 })).toThrow("Seat 1's grant was refused: A referral grant's claim time is a whole number of ms, 0 or more; this one gives 1.5.");
    expect(run.partitions).not.toHaveProperty('rewards/1');
  });

  it("takes a grant the platform claimed after the host's clock, as the two clocks are not the same", () => {
    const run = world(frontier, { now: 1_000 });
    run.grant(1, { ...grant, claimedAt: 1_001 });
    expect(run.partitions['rewards/1']).toEqual({ grants: ['grant-1'], stars: 1 });
  });

  it('refuses a join and a grant in a world that declares no referral', () => {
    const run = world(notes);
    expect(() => run.join(2, 1)).toThrow("Seat 2's join was refused: Notes takes no referrals: it declares no referral.");
    expect(() => run.grant(1, grant)).toThrow("Seat 1's grant was refused: Notes takes no referrals: it declares no referral.");
  });

  it("passes boardsmith test's own world checks", () => {
    expect(checkHostedWorld(frontier, { games: 1, moves: 20 }).positions).toBeGreaterThan(0);
  });
});

describe('declaring a referral', () => {
  const schema = defineSchema({ note: value<string>() });
  const rules = worldRulesFor(schema);
  const write = rules.move({ label: 'Write', who: () => [1] }).apply(({ draft }) => {
    draft.note = 'x';
  });

  it('names one of the world\'s own moves as the founding move', () => {
    expect(() =>
      rules.world({
        name: 'Unfounded',
        seats: 2,
        setup: () => ({ note: '' }),
        moves: { write },
        // @ts-expect-error founding names one of the world's moves
        referral: { founding: 'found', onGrant: () => {} },
      }),
    ).toThrow('Unfounded names found as its founding move, which is not one of its moves. Name one of: write.');
  });

  it("is a world's only", () => {
    const table = rulesFor(schema);
    expectTypeOf<Parameters<typeof table.game>[0]>().not.toHaveProperty('referral');
  });
});
