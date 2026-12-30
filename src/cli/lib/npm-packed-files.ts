import { execFileSync } from 'node:child_process';
import { npmCommand } from './npm-command.js';

// Asks npm itself, so the package.json files globs are applied by the program that applies them for real.
export function npmPackedFiles(dir: string): string[] {
  const npm = npmCommand(['pack', '--dry-run', '--json', '--ignore-scripts']);
  return packedPaths(execFileSync(npm.command, npm.args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: npm.shell }));
}

// npm 12 lists the packages by name, where npm 11 gives them in order.
export function packedPaths(report: string): string[] {
  const [packed] = Object.values(JSON.parse(report) as Record<string, { files: { path: string }[] }>);
  return packed!.files.map((file) => file.path);
}
