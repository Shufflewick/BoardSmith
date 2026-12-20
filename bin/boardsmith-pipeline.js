#!/usr/bin/env node
import { existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));

// The dev repo runs its TypeScript sources, as bin/boardsmith.js does; an installed package runs the built bundle.
if (existsSync(join(__dirname, '../.git'))) {
  await import('tsx');
  const { runPipelineCli } = await import('../src/cli/pipeline-cli.ts');
  await runPipelineCli();
} else {
  const { runPipelineCli } = await import('../dist/pipeline-cli.js');
  await runPipelineCli();
}
