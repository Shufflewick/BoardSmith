// Writes synchronously so a killed run keeps every line; vitest loads it by path in a game's install, so it imports only Node.
import { appendFileSync } from 'node:fs';
import type { Reporter, TestModule, TestModuleState, TestSpecification } from 'vitest/node';

export const TEST_PROGRESS_FILE_ENV = 'BOARDSMITH_TEST_PROGRESS_FILE';

export type TestProgressEvent =
  | { event: 'paths'; files: string[] }
  | { event: 'started'; file: string }
  | { event: 'done'; file: string; state: TestModuleState }
  | { event: 'finished' };

export default class TestProgressReporter implements Reporter {
  private readonly path: string;
  // A file runs once per project that includes it, and is done once every one of those runs is.
  private readonly runs = new Map<string, number>();
  private readonly ended = new Set<TestModule>();
  private readonly states = new Map<string, TestModuleState[]>();

  constructor() {
    const path = process.env[TEST_PROGRESS_FILE_ENV];
    if (!path) {
      throw new Error(
        `The BoardSmith progress reporter needs ${TEST_PROGRESS_FILE_ENV} set to the file it writes. ` +
          'Run the tests with `boardsmith test`, which sets it.',
      );
    }
    this.path = path;
  }

  private write(event: TestProgressEvent): void {
    appendFileSync(this.path, `${JSON.stringify(event)}\n`);
  }

  private finish(module: TestModule, state: TestModuleState): void {
    if (this.ended.has(module)) return;
    this.ended.add(module);
    const file = module.moduleId;
    const states = [...(this.states.get(file) ?? []), state];
    this.states.set(file, states);
    if (states.length < (this.runs.get(file) ?? 1)) return;
    this.write({ event: 'done', file, state: states.includes('failed') ? 'failed' : states.every((s) => s === 'skipped') ? 'skipped' : 'passed' });
  }

  // One specification per project, so a file two projects run is listed once.
  onTestRunStart(specifications: ReadonlyArray<TestSpecification>): void {
    for (const { moduleId } of specifications) this.runs.set(moduleId, (this.runs.get(moduleId) ?? 0) + 1);
    this.write({ event: 'paths', files: [...this.runs.keys()] });
  }

  // Before the file's imports, so a file that hangs while importing shows as still running.
  onTestModuleQueued(module: TestModule): void {
    this.write({ event: 'started', file: module.moduleId });
  }

  onTestModuleEnd(module: TestModule): void {
    this.finish(module, module.state());
  }

  onTestRunEnd(modules: ReadonlyArray<TestModule>): void {
    for (const module of modules) {
      const state = module.state();
      if (state !== 'queued' && state !== 'pending') this.finish(module, state);
    }
    this.write({ event: 'finished' });
  }
}
