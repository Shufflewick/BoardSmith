import { execFileSync } from 'node:child_process';
import { npmCommand } from './npm-command.js';

// Asks npm itself, so the package.json files globs are applied by the program that applies them for real.
export function npmPackedFiles(dir: string): string[] {
  const npm = npmCommand(['pack', '--dry-run', '--json', '--ignore-scripts']);
  const [report] = JSON.parse(
    execFileSync(npm.command, npm.args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: npm.shell }),
  ) as [{ files: { path: string }[] }];
  return report.files.map((file) => file.path);
}
