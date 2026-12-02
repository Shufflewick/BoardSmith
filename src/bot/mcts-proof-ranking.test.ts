import { describe, it, expect } from 'vitest';
import { newScoreRace, scoreRaceBot } from './score-race.test-helper.js';

const SEEDS = Array.from({ length: 20 }, (_, i) => `rank-${i}`);

describe('move choice in a game that does not end inside the search', () => {
  it('picks the scoring move for every seed, with default settings', async () => {
    const picks: string[] = [];
    for (const seed of SEEDS) {
      const move = await scoreRaceBot(newScoreRace(), seed).play();
      picks.push(String(move!.args.option));
    }
    expect(picks).toEqual(SEEDS.map(() => 'good'));
  });

  it('spends more visits on the scoring move than on any other', async () => {
    const { stats } = await scoreRaceBot(newScoreRace(), 'visits').playWithStats();
    const good = stats.find((s) => s.move.args.option === 'good')!;
    for (const other of stats.filter((s) => s !== good)) {
      expect(good.visits, `'good' vs '${other.move.args.option}'`).toBeGreaterThan(other.visits);
    }
  });
});
