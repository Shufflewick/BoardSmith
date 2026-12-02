import { existsSync, promises as fs, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { styleText } from 'node:util';
import { ESLint } from 'eslint';
import { scanSandboxViolations } from '../lib/sandbox-scan.js';
import { SOURCE_EXTENSIONS, collectSourceFiles } from '../lib/source-files.js';
import { readProjectConfig } from '../lib/agent-roles.js';
import { requireBoardsmithWorkspace } from '../lib/project-context.js';
import { readIfExists } from '../lib/read-if-exists.js';
import { runTool } from '../lib/run-tool.js';
import { resolveRealtimeMode } from '../lib/world-project.js';

export interface LintOptions {
  fix?: boolean;
}

interface LintIssue {
  file: string;
  line: number;
  column?: number;
  severity: 'error' | 'warning' | 'info';
  rule: string;
  message: string;
  suggestion?: string;
}

interface LintResult {
  issues: LintIssue[];
  filesChecked: number;
  errorCount: number;
  warningCount: number;
}

const ENGINE_ELEMENT_CLASSES = ['GameElement', 'Piece', 'Card', 'Die', 'Space', 'Deck', 'Hand', 'DicePool', 'Grid', 'GridCell', 'HexGrid', 'HexCell'];

function gameElementClasses(contents: Iterable<string>): string[] {
  // Pairs, not a map: two files may declare the same name, and either declaring it an element counts.
  const parents: Array<[string, string]> = [];
  for (const content of contents) {
    for (const [, name, parent] of content.matchAll(/class\s+(\w+)(?:\s*<[^{]*?>)?\s+extends\s+(?:\w+\.)*(\w+)/g)) {
      parents.push([name, parent]);
    }
  }
  const known = new Set(ENGINE_ELEMENT_CLASSES);
  for (let grew = true; grew;) {
    grew = false;
    for (const [name, parent] of parents) {
      if (!known.has(name) && known.has(parent)) {
        known.add(name);
        grew = true;
      }
    }
  }
  return [...known].filter((name) => !ENGINE_ELEMENT_CLASSES.includes(name));
}

const lintRules = (elementClasses: string[]) => ({
  'element-includes': {
    pattern: /\.includes\s*\(/g,
    severity: 'warning' as const,
    message: 'Avoid .includes() for element comparison - use .some(e => e.id === element.id) or .contains()',
    suggestion: 'Replace with .some(e => e.id === target.id) or use collection.contains(element)',
    contextPatterns: [
      /\.all\s*\([^)]*\)\s*\.\s*includes/,
      /hand\s*\.\s*includes/,
      /board\s*\.\s*includes/,
      /deck\s*\.\s*includes/,
      /cards?\s*\.\s*includes/,
      /pieces?\s*\.\s*includes/,
      /elements?\s*\.\s*includes/,
    ],
  },

  // Element equality is deliberately unchecked: text cannot tell elements from numbers; no-element-identity-comparison does it by AST (#34).

  // The id lookbehind keeps ids.indexOf(cardId) out, and a class word must end the name, so locationName is not a Location.
  'element-indexof': {
    pattern: new RegExp(String.raw`\.indexOf\s*\(\s*(?:(?:[Cc]ard|[Pp]iece|[Ee]lement)\w*\b(?<![Ii]d)${elementClasses.map((name) => String.raw`|(?:\w*${name}|${name[0].toLowerCase()}${name.slice(1)})\b`).join('')})\s*\)`, 'g'),
    severity: 'warning' as const,
    message: 'indexOf() on elements may fail - use .findIndex(e => e.id === target.id)',
    suggestion: 'Replace with .findIndex(e => e.id === target.id)',
  },

  'filter-undefined': {
    pattern: /filter:\s*\([^)]*\)\s*=>\s*\{[^}]*ctx\.args\.[a-zA-Z]+\.[a-zA-Z]/g,
    severity: 'warning' as const,
    message: 'Accessing ctx.args properties without undefined check - filters run during availability check when previous selections are undefined',
    suggestion: 'Add null check: const value = ctx.args?.propertyName; if (!value) return true;',
  },

  'loop-no-max': {
    pattern: /loop\s*\(\s*\{[^}]*while\s*:/g,
    severity: 'info' as const,
    message: 'Loop with while condition - consider adding maxIterations for safety',
    suggestion: 'Add maxIterations: 1000 to prevent infinite loops during development',
    negativePattern: /maxIterations/,
  },

  'player-element-ref': {
    pattern: new RegExp(String.raw`class\s+\w+Player[^{]*\{[^}]*:\s*(?:${['Card', 'Piece', 'Element', ...elementClasses].join('|')})(?:\s*\||\s*;|\s*=)`, 'g'),
    severity: 'info' as const,
    message: 'Storing element reference on Player class - may not survive serialization',
    suggestion: 'Store element ID instead: selectedCardId: number, then use game.getElementById()',
  },

  'missing-register': {
    pattern: /class\s+\w+\s+extends\s+Game\s*\{/g,
    severity: 'info' as const,
    message: 'Game class found - ensure custom element classes are registered',
    suggestion: 'Call this.registerElements([MyCard, MyPiece, ...]) in constructor',
    negativePattern: /registerElements/,
  },
});

export function lintFile(filePath: string, content: string, elementClasses: string[]): LintIssue[] {
  const issues: LintIssue[] = [];
  const lines = content.split('\n');

  for (const [ruleName, rule] of Object.entries(lintRules(elementClasses))) {
    let match;
    while ((match = rule.pattern.exec(content)) !== null) {
      const beforeMatch = content.slice(0, match.index);
      const lineNumber = beforeMatch.split('\n').length;
      const lineStart = beforeMatch.lastIndexOf('\n') + 1;
      const column = match.index - lineStart + 1;

      if ('contextPatterns' in rule && rule.contextPatterns) {
        const lineContent = lines[lineNumber - 1] || '';
        const hasContext = rule.contextPatterns.some(p => p.test(lineContent));
        if (!hasContext) continue;
      }

      if ('negativePattern' in rule && rule.negativePattern) {
        const contextStart = Math.max(0, match.index - 100);
        const contextEnd = Math.min(content.length, match.index + match[0].length + 100);
        const context = content.slice(contextStart, contextEnd);
        if (rule.negativePattern.test(context)) continue;
      }

      issues.push({
        file: filePath,
        line: lineNumber,
        column,
        severity: rule.severity,
        rule: ruleName,
        message: rule.message,
        suggestion: rule.suggestion,
      });
    }
  }

  return issues;
}

function checkElementRegistration(filePath: string, content: string, elementClasses: string[]): LintIssue[] {
  const issues: LintIssue[] = [];

  const customClasses = elementClasses.filter((name) => new RegExp(String.raw`class\s+${name}\b`).test(content));

  if (customClasses.length === 0) return issues;

  const gameClassMatch = /class\s+(\w+)\s+extends\s+Game\s*\{/g.exec(content);
  if (!gameClassMatch) return issues;

  if (!content.includes('registerElements')) {
    const lineNumber = content.slice(0, gameClassMatch.index).split('\n').length;
    issues.push({
      file: filePath,
      line: lineNumber,
      severity: 'warning',
      rule: 'unregistered-elements',
      message: `Found ${customClasses.length} custom element class(es) but no registerElements() call`,
      suggestion: `Add: this.registerElements([${customClasses.join(', ')}])`,
    });
  }

  return issues;
}

function checkUnusedActions(filePath: string, content: string, allFiles: Map<string, string>): LintIssue[] {
  const issues: LintIssue[] = [];

  const actionPattern = /Action\.create\s*\(\s*['"](\w+)['"]/g;
  const definedActions: Array<{ name: string; line: number }> = [];

  let match;
  while ((match = actionPattern.exec(content)) !== null) {
    const lineNumber = content.slice(0, match.index).split('\n').length;
    definedActions.push({ name: match[1], line: lineNumber });
  }

  if (definedActions.length === 0) return issues;

  const allContent = Array.from(allFiles.values()).join('\n');

  for (const action of definedActions) {
    const actionRefPattern = new RegExp(`['"]${action.name}['"]`, 'g');
    const inActionsArray = new RegExp(`actions\\s*:\\s*\\[[^\\]]*['"]${action.name}['"]`, 'g');

    if (!inActionsArray.test(allContent)) {
      issues.push({
        file: filePath,
        line: action.line,
        severity: 'info',
        rule: 'unused-action',
        message: `Action '${action.name}' may be unused - not found in any flow actions array`,
        suggestion: 'Ensure this action is included in an actionStep or simultaneousActionStep flow node',
      });
    }
  }

  return issues;
}

async function runPitfallLint(cwd: string, realtime: boolean): Promise<number> {
  console.log(styleText('cyan', '\nChecking for BoardSmith pitfalls...\n'));

  const files = collectSourceFiles(join(cwd, 'src'), SOURCE_EXTENSIONS.filter((ext) => ext !== 'vue'));

  if (files.length === 0) {
    console.log(styleText('yellow', 'No game source files found in src/'));
    return 0;
  }

  const fileContents = new Map<string, string>();
  for (const file of files) {
    fileContents.set(file, readFileSync(file, 'utf-8'));
  }

  const result: LintResult = {
    issues: [],
    filesChecked: files.length,
    errorCount: 0,
    warningCount: 0,
  };

  const elementClasses = gameElementClasses(fileContents.values());
  for (const [filePath, content] of fileContents) {
    const fileIssues = lintFile(filePath, content, elementClasses);
    result.issues.push(...fileIssues);

    const regIssues = checkElementRegistration(filePath, content, elementClasses);
    result.issues.push(...regIssues);

    const unusedIssues = checkUnusedActions(filePath, content, fileContents);
    result.issues.push(...unusedIssues);
  }

  // Sandbox rules come from the AST ESLint plugin shared with validate, and are errors because they break MCTS cloning and multiplayer sync.
  for (const v of scanSandboxViolations(cwd, realtime)) {
    result.issues.push({
      file: join(cwd, v.file),
      line: v.line,
      column: v.column,
      severity: 'error',
      rule: v.ruleId,
      message: v.message,
    });
  }

  for (const issue of result.issues) {
    if (issue.severity === 'error') result.errorCount++;
    if (issue.severity === 'warning') result.warningCount++;
  }

  const issuesByFile = new Map<string, LintIssue[]>();
  for (const issue of result.issues) {
    const existing = issuesByFile.get(issue.file) || [];
    existing.push(issue);
    issuesByFile.set(issue.file, existing);
  }

  for (const [filePath, issues] of issuesByFile) {
    const relPath = relative(cwd, filePath);
    console.log(styleText('underline', relPath));

    issues.sort((a, b) => a.line - b.line);

    for (const issue of issues) {
      const icon = issue.severity === 'error' ? styleText('red', '✗')
        : issue.severity === 'warning' ? styleText('yellow', '⚠')
        : styleText('blue', 'ℹ');

      const location = styleText('dim', `${issue.line}:${issue.column || 0}`);
      const rule = styleText('dim', `(${issue.rule})`);

      console.log(`  ${location}  ${icon} ${issue.message} ${rule}`);

      if (issue.suggestion) {
        console.log(styleText('dim', `         └─ ${issue.suggestion}`));
      }
    }
    console.log('');
  }

  console.log(styleText('dim', '─'.repeat(50)));
  console.log(`Checked ${styleText('cyan', String(result.filesChecked))} files`);

  if (result.issues.length === 0) {
    console.log(styleText('green', '✓ No issues found'));
  } else {
    const parts: string[] = [];
    if (result.errorCount > 0) parts.push(styleText('red', `${result.errorCount} error(s)`));
    if (result.warningCount > 0) parts.push(styleText('yellow', `${result.warningCount} warning(s)`));
    const infoCount = result.issues.length - result.errorCount - result.warningCount;
    if (infoCount > 0) parts.push(styleText('blue', `${infoCount} info`));
    console.log(`Found ${parts.join(', ')}`);
  }

  return result.errorCount > 0 ? 1 : 0;
}

interface LintCheck {
  name: string;
  run: () => Promise<number>;
}

// Only configured tools run, and each config is found exactly where its linter would look (#1094).

// ESLint no longer reads .eslintrc files; they count so the author gets ESLint's migration message, not a skipped check (#624).
const LEGACY_ESLINT_CONFIGS = ['.eslintrc.js', '.eslintrc.cjs', '.eslintrc.json'];

function foldersUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const below = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== 'node_modules')
    .flatMap((entry) => foldersUnder(join(dir, entry.name)));
  return [dir, ...below];
}

async function hasEslintConfig(cwd: string): Promise<boolean> {
  if (LEGACY_ESLINT_CONFIGS.some((name) => existsSync(join(cwd, name)))) return true;
  const eslint = new ESLint({ cwd });
  if ((await eslint.findConfigFile()) !== undefined) return true;
  for (const dir of foldersUnder(join(cwd, 'src'))) {
    // ESLint's lookup starts in the folder holding the path, so any name inside dir asks from dir.
    if ((await eslint.findConfigFile(join(dir, '__placeholder__'))) !== undefined) return true;
  }
  return false;
}

// Stylelint 17's cosmiconfig search names; its resolveConfig() throws when there is no config and lives in the game's install.
const RC_EXTENSIONS = ['', '.json', '.yaml', '.yml', '.js', '.ts', '.cjs', '.mjs'];
const STYLELINT_CONFIGS = [
  ...RC_EXTENSIONS.flatMap((ext) => [`.stylelintrc${ext}`, `.config/stylelintrc${ext}`]),
  ...['js', 'ts', 'cjs', 'mjs'].map((ext) => `stylelint.config.${ext}`),
];
const STYLELINT_GLOBAL_CONFIGS = RC_EXTENSIONS.map((ext) => `config${ext}`);

function stylelintSearchDirs(start: string): string[] {
  const home = homedir();
  const dirs = [start];
  for (let dir = start; dir !== home && dirname(dir) !== dir; dir = dirname(dir)) dirs.push(dirname(dir));
  return dirs;
}

function stylelintGlobalDir(): string {
  const home = homedir();
  if (process.platform === 'darwin') return join(home, 'Library', 'Preferences', 'stylelint');
  if (process.platform === 'win32') return join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'stylelint', 'Config');
  return join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'stylelint');
}

// Stylelint skips an empty config file and keeps searching.
function isNonEmptyFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile() && readFileSync(path, 'utf-8').trim() !== '';
}

function hasStylelintKey(pkgPath: string): boolean {
  if (!isNonEmptyFile(pkgPath)) return false;
  let pkg: unknown;
  try {
    pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
  } catch {
    pkg = undefined;
  }
  if (typeof pkg !== 'object' || pkg === null || Array.isArray(pkg)) {
    throw new Error(
      `${pkgPath} is not a valid JSON object. boardsmith lint reads it to find a Stylelint config ` +
        `(a "stylelint" key). Fix the JSON in that file and run lint again.`,
    );
  }
  return (pkg as Record<string, unknown>).stylelint != null;
}

async function requireStylelint17(cwd: string): Promise<void> {
  const manifest = join(cwd, 'node_modules', 'stylelint', 'package.json');
  const text = await readIfExists(manifest, (path) => fs.readFile(path, 'utf-8'));
  if (text === undefined) return;
  let pkg: unknown;
  try {
    pkg = JSON.parse(text);
  } catch {
    pkg = undefined;
  }
  const version = typeof pkg === 'object' && pkg !== null ? (pkg as Record<string, unknown>).version : undefined;
  if (typeof version !== 'string') {
    throw new Error(
      `${manifest} is not a JSON object with a "version", so boardsmith lint cannot tell which Stylelint is installed. ` +
        'Reinstall Stylelint 17 with: npm install -D stylelint@17',
    );
  }
  if (version.split('.')[0] === '17') return;
  throw new Error(
    `This project has Stylelint ${version} installed. boardsmith lint's Stylelint config detection is written ` +
      `for Stylelint 17, so it cannot tell whether Stylelint ${version} would find a config. ` +
      'Install Stylelint 17 with: npm install -D stylelint@17',
  );
}

async function hasStylelintConfig(cwd: string): Promise<boolean> {
  await requireStylelint17(cwd);
  const configIn = (dir: string): boolean =>
    hasStylelintKey(join(dir, 'package.json')) || STYLELINT_CONFIGS.some((name) => isNonEmptyFile(join(dir, name)));
  if (stylelintSearchDirs(cwd).some(configIn)) return true;
  const vueDirs = new Set(collectSourceFiles(join(cwd, 'src'), ['vue']).map((file) => dirname(file)));
  const below = (start: string): string[] => (start === cwd ? [] : [start, ...below(dirname(start))]);
  const found = [...vueDirs].some((start) => below(start).some(configIn));
  return found || STYLELINT_GLOBAL_CONFIGS.some((name) => isNonEmptyFile(join(stylelintGlobalDir(), name)));
}

export async function lintCommand(options: LintOptions): Promise<void> {
  const cwd = process.cwd();

  requireBoardsmithWorkspace(cwd);

  const checks: LintCheck[] = [];

  if (await hasEslintConfig(cwd)) {
    const args = ['src/'];
    if (options.fix) args.push('--fix');
    checks.push({ name: 'ESLint', run: () => runTool('eslint', args, { cwd }) });
  }

  if (await hasStylelintConfig(cwd)) {
    const args = ['src/**/*.vue'];
    if (options.fix) args.push('--fix');
    checks.push({ name: 'Stylelint', run: () => runTool('stylelint', args, { cwd }) });
  }

  if (existsSync(join(cwd, 'boardsmith.json'))) {
    const config = await readProjectConfig(cwd, { command: 'boardsmith lint', purpose: 'tell a real-time game from a table game' });
    const realtime = resolveRealtimeMode(config);
    checks.push({ name: 'BoardSmith pitfalls', run: () => runPitfallLint(cwd, realtime) });
  }

  if (checks.length === 0) {
    console.log(styleText('yellow', '\nNo lint checks apply here.'));
    console.log(styleText('dim', 'Add an eslint.config.mjs or .stylelintrc.cjs, or run this in a game project.\n'));
    return;
  }

  const failed: string[] = [];
  for (const check of checks) {
    const code = await check.run();
    if (code !== 0) failed.push(check.name);
  }

  if (failed.length > 0) {
    console.error(styleText('red', `\nLint failed: ${failed.join(', ')}\n`));
    process.exit(1);
  }

  console.log(styleText('green', `\nLint passed (${checks.map((c) => c.name).join(', ')})\n`));
}
