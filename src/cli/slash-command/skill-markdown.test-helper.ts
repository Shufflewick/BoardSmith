/**
 * THE SKILL MARKDOWN, IMPORTED (#1370).
 *
 * A test that reads a skill file from disk is not linked to it, so `vitest run
 * --changed` (what `agent-policy verify` runs) skips that test when only the
 * skill changed. Imported here, every skill file is a dependency of the tests
 * that read it.
 */
import { posix } from 'node:path';
import { expect } from 'vitest';
import { escapeRegExp } from '../../utils/regexp.js';

const SKILLS = import.meta.glob<string>('/src/cli/slash-command/**/*.md', { eager: true, import: 'default' });
const PREFIX = '/src/cli/slash-command/';

/** Every skill Markdown file, by its path from `src/cli/slash-command/` (`bs/build/build.md`). */
export const SKILL_FILES = Object.keys(SKILLS).map((key) => key.slice(PREFIX.length));

/** The text of the skill file at `path`, from `src/cli/slash-command/`. Throws when there is none. */
export function skillMarkdown(path: string): string {
  const text = SKILLS[posix.join(PREFIX, path)];
  if (text === undefined) throw new Error(`src/cli/slash-command/${path} is not a skill Markdown file.`);
  return text;
}

/** `text` with every run of whitespace, line breaks included, collapsed to one space. */
export function flat(text: string): string {
  return text.replace(/\s+/g, ' ');
}

/** The body of the heading that starts with `heading` (any level), up to the next heading of that level or higher, flattened. */
export function section(text: string, heading: string): string {
  const match = new RegExp(`^(#+) ${escapeRegExp(heading)}`, 'm').exec(text);
  if (!match) return '';
  const rest = text.slice(match.index + match[0].length);
  const next = new RegExp(`^#{1,${match[1].length}} `, 'm').exec(rest);
  return flat(match[0] + (next ? rest.slice(0, next.index) : rest));
}

/** Asserts `text` contains every one of `parts`. */
export function says(text: string, ...parts: string[]): void {
  for (const part of parts) expect(text).toContain(part);
}
