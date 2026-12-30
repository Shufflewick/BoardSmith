// What stands for a name where a cell is too small for it: its initials, spelled out further wherever two names would share them. Numbers stay whole.
const markOf = (name: string, letters: number): string => name.split(/\s+/).map((word) => (/^\d+$/.test(word) ? word : [...word].slice(0, letters).join('').toUpperCase())).join('');

// A mark for each name, no two alike. A name of up to three letters is its own.
export function marksOf(names: Iterable<string>): ReadonlyMap<string, string> {
  const marks = new Map([...new Set(names)].map((name) => [name, [...name].length <= 3 ? name : markOf(name, 1)]));
  const longest = Math.max(0, ...[...marks.keys()].map((name) => name.length));
  for (let letters = 2; letters <= longest + 1; letters += 1) {
    const taken = [...marks.values()];
    const shared = [...marks].filter(([name, mark]) => name !== mark && taken.filter((one) => one === mark).length > 1);
    if (shared.length === 0) break;
    // Past the longest word only spacing or case tells two names apart, so they are given whole.
    for (const [name] of shared) marks.set(name, letters > longest ? name : markOf(name, letters));
  }
  return marks;
}
