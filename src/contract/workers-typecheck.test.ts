// Workers declare crypto and console as `const`, which are not properties of `typeof globalThis` (#488).
import { describe, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { consumerInstall } from './consumer-install.test-helper.js';
import { expectCleanCompile } from './vue-tsc-run.test-helper.js';

const PLATFORM_ENTRY_POINTS = [
  'src/engine/index.ts',
  'src/session/index.ts',
  'src/world/index.ts',
  'src/persistence/index.ts',
  'src/runtime/index.ts',
  'src/next/index.ts',
] as const;

const WORKERS_GLOBALS = `
interface Console {
  debug(...data: any[]): void;
  error(...data: any[]): void;
  info(...data: any[]): void;
  log(...data: any[]): void;
  warn(...data: any[]): void;
}
declare const console: Console;

interface Crypto {
  getRandomValues<T extends Int8Array | Uint8Array | Int16Array | Uint16Array | Int32Array | Uint32Array | BigInt64Array | BigUint64Array>(buffer: T): T;
}
declare const crypto: Crypto;

interface Performance {
  readonly timeOrigin: number;
  now(): number;
}
declare const performance: Performance;

declare function setTimeout(callback: (...args: any[]) => void, msDelay?: number): number;
declare function setTimeout<Args extends any[]>(callback: (...args: Args) => void, msDelay?: number, ...args: Args): number;
declare function clearTimeout(timeoutId: number | null): void;
declare function queueMicrotask(task: Function): void;
declare function structuredClone<T>(value: T, options?: { transfer?: any[] }): T;

declare class TextEncoder {
  constructor();
  encode(input?: string): Uint8Array;
  get encoding(): string;
}
`;

describe('the platform-reachable engine type-checks under Workers globals (#488)', () => {
  it('reports zero errors with only ES2022 and Workers-shaped declarations', () => {
    const root = consumerInstall({ entryPoints: PLATFORM_ENTRY_POINTS });
    writeFileSync(join(root, 'workers-globals.d.ts'), WORKERS_GLOBALS);
    writeFileSync(
      join(root, 'tsconfig.workers.json'),
      JSON.stringify(
        {
          compilerOptions: {
            target: 'ES2022',
            module: 'ESNext',
            moduleResolution: 'bundler',
            lib: ['ES2022'],
            types: [],
            strict: true,
            skipLibCheck: true,
            resolveJsonModule: true,
            noEmit: true,
            preserveSymlinks: true,
          },
          files: [
            'workers-globals.d.ts',
            ...PLATFORM_ENTRY_POINTS.map((entry) => `node_modules/boardsmith/${entry}`),
          ],
        },
        null,
        2,
      ),
    );

    expectCleanCompile(
      root,
      'tsconfig.workers.json',
      'the platform-reachable entry points against Workers-style globals',
      'Read a runtime global by its bare name (`typeof crypto === "undefined"`), not as a property of ' +
        'globalThis: Workers declares several as `const` or `function`, which globalThis does not ' +
        'carry. A "Cannot find name" means the engine uses a global this gate has not declared yet; ' +
        'add it to WORKERS_GLOBALS in the shape Cloudflare\'s types give it.',
    );
  }, 180_000);
});
