import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { TableRequest, TableResult } from '../../server/table.js';
import { evaluateServerBundle } from './game-runtime.js';

function readJson(path: string): unknown {
  if (!existsSync(path)) throw new Error(`No op request at ${path}. Save the request body the platform sent as JSON and pass its path.`);
  try {
    return JSON.parse(readFileSync(path, 'utf-8'));
  } catch (error) {
    throw new Error(`${path} is not JSON (${error instanceof Error ? error.message : String(error)}). Save the request body the platform sent as it was.`);
  }
}

function tableExecuteOf(rulesFile: string): (request: TableRequest) => Promise<TableResult> {
  if (!existsSync(rulesFile)) {
    throw new Error(`No rules bundle at ${rulesFile}. Run \`boardsmith build\` first, or pass --rules <the rules.js the platform ran>.`);
  }
  const { execute } = evaluateServerBundle(readFileSync(rulesFile, 'utf-8'));
  if (typeof execute !== 'function') {
    throw new Error(`${rulesFile} exports no execute, so it is not a table game's rules bundle. Only a table op can be rerun.`);
  }
  return execute as (request: TableRequest) => Promise<TableResult>;
}

// The platform's own budget covers the whole call, so a timed-out op shows which phase ran over only when run here.
export async function runOp(requestPath: string, rulesFile: string): Promise<{ succeeded: boolean; lines: string[] }> {
  const request = readJson(requestPath) as TableRequest;
  const execute = tableExecuteOf(rulesFile);
  const began = Date.now();
  const result = await execute({ ...request, hostOptions: { ...request.hostOptions, measurePhases: true } });
  const totalMs = Date.now() - began;
  const opType = request.op?.type ?? 'unknown';
  if (!result.success) {
    return { succeeded: false, lines: [`Op ${opType} was refused (${result.category}) after ${totalMs} ms: ${result.error}`] };
  }
  const lines = [`Op ${opType} succeeded in ${totalMs} ms`];
  if ('phaseMs' in result && result.phaseMs !== undefined) {
    const { restore, apply, serialize } = result.phaseMs;
    lines.push(`  restore    ${restore} ms`, `  apply      ${apply} ms`, `  serialize  ${serialize} ms`);
  }
  return { succeeded: true, lines };
}

export async function runOpCommand(requestPath: string, options: { rules: string }): Promise<void> {
  const { succeeded, lines } = await runOp(resolve(requestPath), resolve(options.rules));
  console.log(lines.join('\n'));
  if (!succeeded) process.exitCode = 1;
}
