import type { ObjectiveWeight } from './types.js';

function gaussian(rng: () => number): number {
  const u1 = rng();
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1 || 0.0001)) * Math.cos(2 * Math.PI * u2);
}

const SIGN_FLIP_PROBABILITY = 0.1;

// A weight below 1 moves by a fixed sigma, not in proportion, so a zero weight can still move.
const NUDGE_FLOOR = 1;

const CROSSOVER_PROBABILITY = 0.2;

export function mutateWeights(
  objectives: ObjectiveWeight[],
  sigma: number,
  rng: () => number
): ObjectiveWeight[] {
  return objectives.map(obj => {
    let newWeight = obj.weight;

    if (sigma > 0) {
      newWeight = obj.weight + gaussian(rng) * sigma * Math.max(Math.abs(obj.weight), NUDGE_FLOOR);

      if (rng() < SIGN_FLIP_PROBABILITY) {
        newWeight = -newWeight;
      }
    }

    return {
      ...obj,
      weight: newWeight,
    };
  });
}

export function crossoverWeights(
  parent1: ObjectiveWeight[],
  parent2: ObjectiveWeight[],
  rng: () => number
): ObjectiveWeight[] {
  const byId = new Map(parent2.map(o => [o.id, o]));
  const ids1 = new Set(parent1.map(o => o.id));
  const unmatched = [
    ...parent1.filter(o => !byId.has(o.id)),
    ...parent2.filter(o => !ids1.has(o.id)),
  ].map(o => o.id);
  if (unmatched.length > 0) {
    throw new Error(
      `Cannot cross over two objective sets that hold different objectives. Only one parent has: ${unmatched.join(', ')}. `
      + 'Both parents must descend from the same objective set.',
    );
  }
  return parent1.map(o => ({ ...(rng() < 0.5 ? o : byId.get(o.id)!) }));
}

export function selectBest(
  population: ObjectiveWeight[][],
  fitnesses: number[],
  mu: number
): ObjectiveWeight[][] {
  const paired = population.map((individual, i) => ({
    individual,
    fitness: fitnesses[i],
  }));

  paired.sort((a, b) => b.fitness - a.fitness);

  return paired.slice(0, mu).map(p => p.individual);
}

export function generateOffspring(
  parents: ObjectiveWeight[][],
  lambda: number,
  sigma: number,
  rng: () => number
): ObjectiveWeight[][] {
  if (parents.length === 0) {
    return [];
  }

  const offspring: ObjectiveWeight[][] = [];

  for (let i = 0; i < lambda; i++) {
    let child: ObjectiveWeight[];

    if (parents.length > 1 && rng() < CROSSOVER_PROBABILITY) {
      const idx1 = Math.floor(rng() * parents.length);
      let idx2 = Math.floor(rng() * parents.length);
      if (idx2 === idx1) {
        idx2 = (idx2 + 1) % parents.length;
      }
      child = crossoverWeights(parents[idx1], parents[idx2], rng);
      child = mutateWeights(child, sigma, rng);
    } else {
      const parentIdx = Math.floor(rng() * parents.length);
      child = mutateWeights(parents[parentIdx], sigma, rng);
    }

    offspring.push(child);
  }

  return offspring;
}
