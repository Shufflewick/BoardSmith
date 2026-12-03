interface ReplayableGame {
  seed: string;
  playerCount: number;
}

export function shellArg(arg: string): string {
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function simulateReplayCommand(
  game: ReplayableGame,
  gameOptions: Record<string, unknown>,
  policies: readonly string[],
  data: Record<string, string> = {},
): string {
  const args = ['--replay', game.seed, '--players', String(game.playerCount)];
  for (const [key, value] of Object.entries(gameOptions)) {
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      throw new Error(
        `Cannot write a replay command: game option "${key}" is ${JSON.stringify(value)}, ` +
          `and --game-option only takes a string, number or true/false.`,
      );
    }
    args.push('--game-option', `${key}=${String(value)}`);
  }
  for (const policy of policies) args.push('--policy', policy);
  for (const [file, replacement] of Object.entries(data)) args.push('--compare', `${file}=${replacement}`);
  return ['boardsmith', 'simulate', ...args.map(shellArg)].join(' ');
}
