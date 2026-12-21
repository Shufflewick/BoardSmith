// Imported, not read from disk, so `vitest run --changed` links each test to the skills it reads (#1370).
import { posix } from 'node:path';
import { expect } from 'vitest';
import { escapeRegExp } from '../../utils/regexp.js';

const SKILLS = import.meta.glob<string>('/src/cli/slash-command/**/*.md', { query: '?raw', eager: true, import: 'default' });
const PREFIX = '/src/cli/slash-command/';

export const SKILL_FILES = Object.keys(SKILLS).map((key) => key.slice(PREFIX.length));

export function skillMarkdown(path: string): string {
  const text = SKILLS[posix.join(PREFIX, path)];
  if (text === undefined) throw new Error(`src/cli/slash-command/${path} is not a skill Markdown file.`);
  return text;
}

export function flat(text: string): string {
  return text.replace(/\s+/g, ' ');
}

export function section(text: string, heading: string): string {
  const match = new RegExp(`^(#+) ${escapeRegExp(heading)}`, 'm').exec(text);
  if (!match) return '';
  const rest = text.slice(match.index + match[0].length);
  const next = new RegExp(`^#{1,${match[1].length}} `, 'm').exec(rest);
  return flat(match[0] + (next ? rest.slice(0, next.index) : rest));
}

export function says(text: string, ...parts: string[]): void {
  for (const part of parts) expect(text).toContain(part);
}
