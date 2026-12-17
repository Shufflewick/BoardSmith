export const YOUR_MOVE = 'Your move';

export function announceTurnChange(newIsMyTurn: boolean): string {
  return newIsMyTurn ? YOUR_MOVE : '';
}

export function announceGameOver(winnerNames: string[], isDraw = false, summary?: string): string {
  const base = winnerNames.length === 0
    ? (isDraw ? 'Game over — Draw' : 'Game over')
    : winnerNames.length === 1
      ? `Game over — ${winnerNames[0]} wins`
      : `Game over — ${winnerNames.join(' and ')} win`;
  return summary ? `${base} — ${summary}` : base;
}

export function describePlaying(names: readonly string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return `${names[0]} is playing`;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} are playing`;
}
