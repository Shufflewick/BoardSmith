import { expect, inject } from 'vitest';
import fs, { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const guard = inject('readsGuard');
const CURRENT = Symbol.for('boardsmith.readsGuard.current');
const TEST_CODE = /\.test(?:-helper)?\.[cm]?[jt]s$/;
const FRAME_FILE = /\(?(?:file:\/\/)?([^()\s]+?):\d+:\d+\)?$/;

if (guard !== undefined) {
  // This file runs again for each test file, but node:fs, and so the wrappers, last the worker's life.
  globalThis[CURRENT] = { test: expect.getState().testPath, seen: new Set() };
  if (!globalThis[Symbol.for('boardsmith.readsGuard.wrapped')]) {
    globalThis[Symbol.for('boardsmith.readsGuard.wrapped')] = true;
    for (const [owner, name] of [[fs, 'readFileSync'], [fs, 'readFile'], [fs, 'createReadStream'], [fs.promises, 'readFile']]) {
      const original = owner[name];
      owner[name] = function (path, ...rest) {
        record(path);
        return original.call(this, path, ...rest);
      };
    }
    syncBuiltinESMExports();
  }
}

function checkoutFile(path, root) {
  const file = typeof path === 'string' ? resolve(path) : path instanceof URL && path.protocol === 'file:' ? fileURLToPath(path) : undefined;
  return file?.startsWith(root + sep) && !file.includes('node_modules') ? file : undefined;
}

function readByTestCode(root) {
  const reader = new Error().stack.split('\n').slice(4)
    // vitest's frames name files with / on Windows too.
    .map((frame) => normalize(FRAME_FILE.exec(frame)?.[1] ?? ''))
    .find((frameFile) => frameFile.startsWith(root) && !frameFile.includes('node_modules'));
  return reader !== undefined && TEST_CODE.test(reader);
}

function record(path) {
  const root = resolve(guard.root);
  const file = checkoutFile(path, root);
  const { test, seen } = globalThis[CURRENT];
  if (file === undefined || seen.has(file) || !readByTestCode(root)) return;
  seen.add(file);
  // git lists paths with forward slashes on every platform.
  appendFileSync(guard.log, `${JSON.stringify({ test, file: relative(root, file).split(sep).join('/') })}\n`);
}
