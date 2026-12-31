export const byNumber = (seat: number): string => `Seat ${seat}`;

// The rules know no names and write "Seat 2", which becomes the player's name if it has one; words in quotes may be a player's own, so they stay.
export const withNames = (text: string, nameOf: (seat: number) => string): string =>
  text.replace(/"[^"]*"|“[^”]*”|\bseat ([1-9]\d*)\b/gi, (written, number?: string) => {
    if (number === undefined) return written;
    const name = nameOf(Number(number));
    return name === byNumber(Number(number)) ? written : name;
  });
