import { basename, dirname, extname, join } from 'node:path';
import { build, type BuildOptions } from 'esbuild';

export const CLI_ENTRY = 'src/cli/cli.ts';

export const CLI_OUTFILE = 'dist/cli.js';

// bin/boardsmith-pipeline.js runs this second program, the commands the bs- skills use, built beside dist/cli.js.
export const PIPELINE_CLI_ENTRY = 'src/cli/pipeline-cli.ts';

// vitest loads its reporter as a file of its own, so it is built beside dist/cli.js (#429).
export const VITEST_REPORTER_ENTRY = 'src/cli/lib/test-progress-reporter.ts';

const ENTRIES = [CLI_ENTRY, PIPELINE_CLI_ENTRY, VITEST_REPORTER_ENTRY];

function outputName(entry: string): string {
  return basename(entry, extname(entry));
}

export const CLI_OUTFILES = ENTRIES.map((entry) => `${dirname(CLI_OUTFILE)}/${outputName(entry)}.js`);

export function cliBuildOptions(repoRoot: string): BuildOptions {
  return {
    entryPoints: Object.fromEntries(
      ENTRIES.map((entry) => [outputName(entry), join(repoRoot, entry)]),
    ),
    absWorkingDir: repoRoot,
    bundle: true,
    platform: 'node',
    format: 'esm',
    outdir: join(repoRoot, dirname(CLI_OUTFILE)),
    // Dependencies resolve from the installed package's node_modules; bundling them would duplicate and stale-pin every one.
    packages: 'external',
  };
}

// Built by boardsmith build and pack, not an npm lifecycle hook, so a stale bundle cannot ship silently.
export async function buildCli(repoRoot: string): Promise<void> {
  await build(cliBuildOptions(repoRoot));
}
