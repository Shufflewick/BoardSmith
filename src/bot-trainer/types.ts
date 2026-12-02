import type { Game, GameClass } from '../engine/index.js';
import type { BotStrategy } from '../bot/index.js';
import type { benchmarkBot, weightedBot } from './benchmark.js';

export interface ObjectiveWeight {
  id: string;
  weight: number;
}

// Built as one module so bot and game share one engine copy; from a separate copy the bot misses the game's own errors and every game fails (#697).
export interface TrainingBundle {
  gameDefinition: { gameClass: GameClass<Game>; bot?: BotStrategy };
  benchmarkBot: typeof benchmarkBot;
  weightedBot: typeof weightedBot;
}
