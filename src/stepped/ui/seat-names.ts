export const byNumber = (seat: number): string => `Seat ${seat}`;

// The rules cannot know names, so they and a game's labels write "Seat 2": the page shows the player's name in its place. A seat with no name stays as written.
export const withNames = (text: string, nameOf: (seat: number) => string): string =>
  text.replace(/\bseat ([1-9]\d*)\b/gi, (written, number: string) => {
    const name = nameOf(Number(number));
    return name === byNumber(Number(number)) ? written : name;
  });
