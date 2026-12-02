import type { EngineContractRevision } from '../../contract/index.js';

interface EngineChangeHintInput {
  diagnostics: readonly string[];
  sourceLine: (file: string, line: number) => string | undefined;
  builtRevision: number;
  history: readonly EngineContractRevision[];
}

const DIAGNOSTIC = /^(.+?)\((\d+),\d+\): error TS\d+: (.*)$/;

// Requires an inner capital because plain words like "Type" or "arguments" would match every summary.
const CODE_NAME = /\b(?:[a-z][a-z0-9]*[A-Z]|[A-Z][a-z0-9]+[A-Z])[A-Za-z0-9]*\b/g;

const mentions = (summary: string, name: string) => new RegExp(`\\b${name}\\b`).test(summary);

function erroringPlaces(input: EngineChangeHintInput): Array<{ file: string; line: number; names: string[] }> {
  return input.diagnostics.flatMap((diagnostic) => {
    const match = DIAGNOSTIC.exec(diagnostic.trim());
    if (!match) return [];
    const [, file, lineText, message] = match;
    const line = Number(lineText);
    const text = `${input.sourceLine(file, line) ?? ''} ${message}`;
    return [{ file, line, names: [...new Set(text.match(CODE_NAME) ?? [])] }];
  });
}

function placesText(places: Array<{ file: string; line: number }>): string {
  const byFile = new Map<string, number[]>();
  for (const { file, line } of places) {
    const lines = byFile.get(file) ?? [];
    if (!lines.includes(line)) lines.push(line);
    byFile.set(file, lines);
  }
  return [...byFile].map(([file, lines]) => `${file}:${lines.join(', ')}`).join('; ');
}

export function engineChangeHint(input: EngineChangeHintInput): string[] | null {
  const current = input.history[input.history.length - 1].revision;
  const places = erroringPlaces(input);
  const changes = input.history
    .filter((r) => r.revision > input.builtRevision)
    .flatMap((r) => {
      const hit = places.filter((p) => p.names.some((name) => mentions(r.summary, name)));
      if (hit.length === 0) return [];
      const names = [...new Set(hit.flatMap((p) => p.names.filter((name) => mentions(r.summary, name))))];
      names.sort((a, b) => r.summary.search(new RegExp(`\\b${a}\\b`)) - r.summary.search(new RegExp(`\\b${b}\\b`)));
      return [`Engine revision ${r.revision} (${r.date}) changed ${names.join(', ')}, used at ${placesText(hit)}: ${r.summary}`];
    });
  if (changes.length === 0) return null;
  return [
    `BoardSmith changed something this code uses after this game was last built (engine revision ${input.builtRevision}; ` +
      `this BoardSmith is revision ${current}). Change the code the way the revision${changes.length === 1 ? '' : 's'} below ` +
      `say${changes.length === 1 ? 's' : ''}, then run \`boardsmith validate\` again.`,
    ...changes,
  ];
}
