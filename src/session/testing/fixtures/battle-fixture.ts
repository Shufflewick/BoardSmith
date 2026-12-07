import {
  Game,
  Player,
  Action,
  loop,
  sequence,
  simultaneousActionStep,
  externalResult,
  type GameOptions,
} from '../../../engine/index.js';
import type { GameDefinitionLike } from '../../stateless-ops.js';

export type BattleInput = { round: number; strengths: number[] };
export type BattleResult = { winner: number; ticks: number };
type BattleProgress = { ticks: number; health: number[] };

const START_HEALTH = 10;

function fight(input: BattleInput, progress: BattleProgress | undefined): { progress: BattleProgress } | { result: BattleResult } {
  const health = progress?.health ?? input.strengths.map(() => START_HEALTH);
  const ticks = (progress?.ticks ?? 0) + 1;
  const next = health.map((hp, i) => hp - input.strengths[1 - i]);
  const standing = next.map((hp) => hp > 0);
  if (standing[0] && standing[1]) return { progress: { ticks, health: next } };
  const winner = standing[0] ? 1 : standing[1] ? 2 : 0;
  return { result: { winner, ticks } };
}

/** A browser's report of the battle: the result, and the frames it animated, which the game checks and drops. */
export type BattleReport = BattleResult & { frames: number[] };

/** The whole battle at once, as a browser worker would compute it. */
export function battleOutcome(input: BattleInput): BattleReport {
  let progress: BattleProgress | undefined;
  for (;;) {
    const step = fight(input, progress);
    if ('result' in step) return { ...step.result, frames: Array.from({ length: step.result.ticks }, (_, i) => i + 1) };
    progress = step.progress;
  }
}

/** Two seats deploy a strength at once, then a battle no seat takes part in decides the round. */
export class BattleGame extends Game<BattleGame, Player> {
  round = 1;
  deployed: Record<string, number> = {};
  wins: number[] = [0, 0, 0];
  battles: BattleResult[] = [];

  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create<BattleGame>('deploy')
        .chooseFrom('strength', { choices: [1, 2, 3, 4, 5] })
        .execute((args, ctx) => {
          ctx.game.deployed = { ...ctx.game.deployed, [ctx.player.seat]: args.strength as number };
        }),
    );
    this.setFlow({
      root: loop<BattleGame>({
        name: 'rounds',
        maxIterations: 3,
        while: (ctx) => ctx.game.round <= 2,
        do: sequence<BattleGame>(
          simultaneousActionStep<BattleGame>({
            name: 'deployment',
            actions: ['deploy'],
            playerDone: (ctx, player) => ctx.game.deployed[player.seat] !== undefined,
          }),
          externalResult<BattleGame, BattleInput, BattleResult, BattleProgress>({
            name: 'battle',
            version: 1,
            input: (ctx) => ({ round: ctx.game.round, strengths: [ctx.game.deployed[1], ctx.game.deployed[2]] }),
            validate: (report) => {
              const { winner, ticks, frames } = report as Partial<BattleReport>;
              if (winner !== 0 && winner !== 1 && winner !== 2) return { refused: 'winner must be 0, 1 or 2' };
              if (!Number.isInteger(ticks) || ticks! < 1) return { refused: 'ticks must be a whole number above 0' };
              if (frames?.length !== ticks) return { refused: 'the report must carry one frame per tick' };
              return { result: { winner, ticks: ticks! } };
            },
            advance: fight,
            apply: (ctx, result) => {
              ctx.game.wins[result.winner] += 1;
              ctx.game.battles.push(result);
              ctx.game.deployed = {};
              ctx.game.round += 1;
            },
          }),
        ),
      }),
    });
  }
}

export const battleDefinition: GameDefinitionLike = { gameClass: BattleGame, gameType: 'battle', minPlayers: 2, maxPlayers: 2 };
