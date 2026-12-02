// The one grammar for a path's line location, shared by claim Source lines and cited evidence so both read the same file (#414).

export type LineRange = readonly [from: number, to: number];

interface LineLocation {
  path: string;
  lines?: LineRange;
  column?: number;
  commit?: string;
}

const LOCATION = /^(.+?)(?:@([0-9a-f]{7,40}))?(?::(\d+)(?:-(\d+)|:(\d+))?)?$/i;

export function splitLineLocation(written: string): LineLocation {
  const m = LOCATION.exec(written);
  if (!m) return { path: written };
  const location: LineLocation = { path: m[1] };
  if (m[2] !== undefined) location.commit = m[2];
  if (m[3] === undefined) return location;
  const from = Number(m[3]);
  location.lines = [from, m[4] === undefined ? from : Number(m[4])];
  if (m[5] !== undefined) location.column = Number(m[5]);
  return location;
}

export function fileLines(text: string): string[] {
  const lines = text.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export function lineRangeProblem(range: LineRange, lineCount: number): 'invalid' | 'past-end' | undefined {
  const [from, to] = range;
  if (from < 1 || to < from) return 'invalid';
  return to > lineCount ? 'past-end' : undefined;
}

export const LINE_LOCATION_HINT = 'Write it as :N or :N-M with N <= M.';
