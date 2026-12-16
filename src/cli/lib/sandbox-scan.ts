import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { Linter } from 'eslint';
// Namespace import: @typescript-eslint/parser has no default export under native ESM.
import * as tsParser from '@typescript-eslint/parser';
import plugin from '../../eslint-plugin/index.js';
import { SOURCE_EXTENSIONS, collectSourceFiles } from './source-files.js';

export interface SandboxViolation {
  file: string;
  line: number;
  column: number;
  ruleId: string;
  message: string;
}

const PARSER_CONFIG: Linter.Config = {
  files: SOURCE_EXTENSIONS.map((ext) => `**/*.${ext}`),
  languageOptions: {
    // Passing the parser object means ESLint never loads it from disk, so this works from source and from the dist build.
    parser: tsParser as unknown as Linter.Parser,
    parserOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
  },
};

const TABLE_LINT_CONFIG: Linter.Config[] = [PARSER_CONFIG, ...plugin.configs.recommended];
const REALTIME_LINT_CONFIG: Linter.Config[] = [PARSER_CONFIG, ...plugin.configs.realtime];

// A real-time game's rules get the whole-number rules too, whatever ESLint config the game has (#1911).
export function sandboxLintConfig(realtime: boolean): Linter.Config[] {
  return realtime ? REALTIME_LINT_CONFIG : TABLE_LINT_CONFIG;
}

function extractVueScript(content: string): string {
  const lines = content.split('\n');
  const out: string[] = new Array(lines.length).fill('');

  const scriptBlock = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = scriptBlock.exec(content)) !== null) {
    const openTagEnd = match.index + match[0].indexOf('>') + 1;
    const startLine = content.slice(0, openTagEnd).split('\n').length - 1;
    const scriptLines = match[1].split('\n');
    for (let i = 0; i < scriptLines.length; i++) {
      out[startLine + i] = scriptLines[i];
    }
  }

  return out.join('\n');
}

// relPath must be project-relative: flat-config files globs, including the src/ui/** relaxation, never match an absolute path.
export function scanSourceForSandboxViolations(
  code: string,
  relPath: string,
  realtime: boolean,
  ruleIds?: readonly string[],
): SandboxViolation[] {
  const linter = new Linter();
  const violations: SandboxViolation[] = [];

  const messages = linter.verify(code, sandboxLintConfig(realtime), relPath);
  for (const m of messages) {
    if (m.fatal) {
      // A parser crash such as a stack overflow comes with no position.
      const where = m.line ? `${relPath}:${m.line}:${m.column}` : relPath;
      throw new Error(
        `${where} could not be checked for forbidden APIs: ${m.message.replace(/\.$/, '')}. Fix the file so it parses, then run this again.`,
      );
    }
    // `eslint-disable` comments (e.g. `@typescript-eslint/no-unused-vars`);
    if (!m.ruleId?.startsWith('boardsmith/')) continue;
    if (ruleIds && !ruleIds.includes(m.ruleId)) continue;
    violations.push({
      file: relPath,
      line: m.line,
      column: m.column,
      ruleId: m.ruleId,
      message: m.message,
    });
  }

  return violations;
}

export function scanSandboxViolations(cwd: string, realtime: boolean): SandboxViolation[] {
  const srcDir = join(cwd, 'src');
  if (!existsSync(srcDir)) return [];

  const violations: SandboxViolation[] = [];

  for (const filePath of collectSourceFiles(srcDir)) {
    const raw = readFileSync(filePath, 'utf-8');
    const code = filePath.endsWith('.vue') ? extractVueScript(raw) : raw;
    if (code.trim() === '') continue;

    const relPath = relative(cwd, filePath);
    violations.push(...scanSourceForSandboxViolations(code, relPath, realtime));
  }

  return violations;
}
