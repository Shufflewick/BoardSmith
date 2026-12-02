import { blankComments } from './ledger-entries.js';
import { type LineRange, splitLineLocation } from './line-location.js';
import { CHUNKS_DIR, DESIGN_DIR } from './project-paths.js';

export const CHUNK_EVIDENCE_DIR = `${DESIGN_DIR}/${CHUNKS_DIR}/<slug>/evidence/`;

interface CitedPath {
  path: string;
  line: number;
  lines?: LineRange;
  commit?: string;
}

const EVIDENCE_EXTENSION = /\.(?:mjs|cjs|js|mts|cts|ts|sh|py|png|jpe?g|gif|webp|svg|webm|mp4)$/i;
const TOKEN = /[^\s`'"()[\],;]+/g;
const NOT_A_GAME_PATH = /[*{}<>$]/;
// A from counts only after import or export on the same line, so prose like `copied from "tests/x.test.ts"` is still a citation.
const MODULE_SPECIFIER =
  /\b(?:import|export)\b[^'"\n]*?\bfrom\s*(['"])[^'"\n]*\1|\b(?:import|require)\s*\(?\s*(['"])[^'"\n]*\2/g;

function asCitation(raw: string): Omit<CitedPath, 'line'> | undefined {
  const { path, lines, commit } = splitLineLocation(raw.replace(/[.,:;!?]+$/, ''));
  if (!path.includes('/') || !EVIDENCE_EXTENSION.test(path)) return undefined;
  if (NOT_A_GAME_PATH.test(path)) return undefined;
  // A colon before the first slash is a URL scheme or a `<repo>:` qualifier.
  if (/^[^/]*:/.test(path)) return undefined;
  return { path, ...(lines && { lines }), ...(commit !== undefined && { commit }) };
}

export function citedEvidencePaths(text: string): CitedPath[] {
  const cited: CitedPath[] = [];
  blankComments(text)
    .split('\n')
    .forEach((lineText, index) => {
      for (const [token] of lineText.replace(MODULE_SPECIFIER, ' ').matchAll(TOKEN)) {
        const citation = asCitation(token);
        if (citation) cited.push({ ...citation, line: index + 1 });
      }
    });
  return cited;
}
