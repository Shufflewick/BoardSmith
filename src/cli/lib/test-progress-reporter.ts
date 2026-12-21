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
  private readonly done = new Set<string>();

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

  private finish(file: string, state: TestModuleState): void {
    if (this.done.has(file)) return;
    this.done.add(file);
    this.write({ event: 'done', file, state });
  }

  // One specification per project, so a file two projects run is listed once.
  onTestRunStart(specifications: ReadonlyArray<TestSpecification>): void {
    this.write({ event: 'paths', files: [...new Set(specifications.map((spec) => spec.moduleId))] });
  }

  // Before the file's imports, so a file that hangs while importing shows as still running.
  onTestModuleQueued(module: TestModule): void {
    this.write({ event: 'started', file: module.moduleId });
  }

  onTestModuleEnd(module: TestModule): void {
    this.finish(module.moduleId, module.state());
  }

  onTestRunEnd(modules: ReadonlyArray<TestModule>): void {
    for (const module of modules) {
      const state = module.state();
      if (state !== 'queued' && state !== 'pending') this.finish(module.moduleId, state);
    }
    this.write({ event: 'finished' });
  }
}
