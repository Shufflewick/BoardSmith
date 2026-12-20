import { existsSync, promises as fs, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { styleText } from 'node:util';
import { ESLint } from 'eslint';
import { scanSandboxViolations } from '../lib/sandbox-scan.js';
import { SOURCE_EXTENSIONS, collectSourceFiles } from '../lib/source-files.js';
import { readProjectConfig } from '../lib/agent-roles.js';
import { requireBoardsmithWorkspace } from '../lib/project-context.js';
import { readIfExists } from '../lib/read-if-exists.js';
import { runTool } from '../lib/run-tool.js';
import { resolveRealtimeMode } from '../lib/realtime-mode.js';

export interface LintOptions {
  fix?: boolean;
}

async function runPitfallLint(cwd: string): Promise<number> {
  const config = await readProjectConfig(cwd, { command: 'boardsmith lint', purpose: 'tell a real-time game from a table game' });
  console.log(styleText('cyan', '\nChecking for BoardSmith pitfalls...\n'));
  const filesChecked = collectSourceFiles(join(cwd, 'src'), SOURCE_EXTENSIONS.filter((ext) => ext !== 'vue')).length;

  // The rules come from the ESLint plugin validate also runs, and are errors because they break replay and multiplayer sync.
  const violations = scanSandboxViolations(cwd, resolveRealtimeMode(config));
  const byFile = new Map<string, typeof violations>();
  for (const violation of violations) byFile.set(violation.file, [...(byFile.get(violation.file) ?? []), violation]);
  for (const [file, found] of byFile) {
    console.log(styleText('underline', file));
    for (const violation of found.sort((a, b) => a.line - b.line)) {
      const location = styleText('dim', `${violation.line}:${violation.column}`);
      console.log(`  ${location}  ${styleText('red', '✗')} ${violation.message} ${styleText('dim', `(${violation.ruleId})`)}`);
    }
    console.log('');
  }

  console.log(styleText('dim', '─'.repeat(50)));
  console.log(`Checked ${styleText('cyan', String(filesChecked))} files`);
  console.log(violations.length === 0 ? styleText('green', '✓ No issues found') : `Found ${styleText('red', `${violations.length} error(s)`)}`);
  return violations.length > 0 ? 1 : 0;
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
    checks.push({ name: 'BoardSmith pitfalls', run: () => runPitfallLint(cwd) });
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
