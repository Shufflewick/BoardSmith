// Writes synchronously so a killed run keeps every line; vitest loads it by path in a game's install, so it imports only Node.
import { appendFileSync } from 'node:fs';

export const TEST_PROGRESS_FILE_ENV = 'BOARDSMITH_TEST_PROGRESS_FILE';

export type TestProgressEvent =
  | { event: 'paths'; files: string[] }
  | { event: 'started'; file: string }
  | { event: 'done'; file: string; state: string }
  | { event: 'finished' };

interface FileTask {
  id: string;
  filepath: string;
  result?: { state?: string };
}

type TaskResultPack = [id: string, result: { state?: string } | undefined, ...rest: unknown[]];

function isFinal(state: string | undefined): state is string {
  return state !== undefined && state !== 'run' && state !== 'queued';
}

export default class TestProgressReporter {
  private readonly path: string;
  private readonly fileById = new Map<string, string>();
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

  private finish(file: string, state: string): void {
    if (this.done.has(file)) return;
    this.done.add(file);
    this.write({ event: 'done', file, state });
  }

  onPathsCollected(paths: string[] = []): void {
    this.write({ event: 'paths', files: paths });
  }

  onCollected(files: FileTask[] = []): void {
    for (const file of files) {
      if (this.fileById.has(file.id)) continue;
      this.fileById.set(file.id, file.filepath);
      this.write({ event: 'started', file: file.filepath });
    }
  }

  onTaskUpdate(packs: TaskResultPack[]): void {
    for (const [id, result] of packs) {
      const file = this.fileById.get(id);
      const state = result?.state;
      if (file !== undefined && isFinal(state)) this.finish(file, state);
    }
  }

  onFinished(files: FileTask[] = []): void {
    for (const file of files) {
      const state = file.result?.state;
      if (isFinal(state)) this.finish(file.filepath, state);
    }
    this.write({ event: 'finished' });
  }
}
