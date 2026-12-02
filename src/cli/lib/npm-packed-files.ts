import { execFileSync } from 'node:child_process';

// Asks npm itself, so the package.json files globs are applied by the program that applies them for real.
export function npmPackedFiles(dir: string): string[] {
  const [report] = JSON.parse(
    execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
  ) as [{ files: { path: string }[] }];
  return report.files.map((file) => file.path);
}
