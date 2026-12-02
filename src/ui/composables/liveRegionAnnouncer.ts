export const YOUR_MOVE = 'Your move';

export function announceTurnChange(newIsMyTurn: boolean): string {
  return newIsMyTurn ? YOUR_MOVE : '';
}

export function announceGameOver(winnerNames: string[], isDraw = false): string {
  if (winnerNames.length === 0) return isDraw ? 'Game over — Draw' : 'Game over';
  if (winnerNames.length === 1) return `Game over — ${winnerNames[0]} wins`;
  return `Game over — ${winnerNames.join(' and ')} win`;
}

export function describePlaying(names: readonly string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return `${names[0]} is playing`;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} are playing`;
}
