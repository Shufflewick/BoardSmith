export const byNumber = (seat: number): string => `Seat ${seat}`;

// The rules cannot know names, so they and a game's labels write "Seat 2": the page shows the player's name in its place. A seat with no name stays as written.
// Words in quotes may be a player's own, so they are left alone.
export const withNames = (text: string, nameOf: (seat: number) => string): string =>
  text.replace(/"[^"]*"|“[^”]*”|\bseat ([1-9]\d*)\b/gi, (written, number?: string) => {
    if (number === undefined) return written;
    const name = nameOf(Number(number));
    return name === byNumber(Number(number)) ? written : name;
  });
