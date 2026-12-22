import { expect, inject } from 'vitest';
import fs, { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const guard = inject('readsGuard');
const CURRENT = Symbol.for('boardsmith.readsGuard.current');
const TEST_CODE = /\.test(?:-helper)?\.[cm]?[jt]s$/;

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

// relative() ignores case on Windows only, where vitest may start from c: with a root on C:.
function checkoutFile(path, root) {
  const file = typeof path === 'string' ? resolve(path) : path instanceof URL && path.protocol === 'file:' ? fileURLToPath(path) : undefined;
  if (file === undefined) return undefined;
  const below = relative(root, file);
  const outside = below === '' || below === '..' || below.startsWith(`..${sep}`) || isAbsolute(below);
  return outside || below.includes('node_modules') ? undefined : below;
}

// Asks V8 for the names: in a printed stack, spaces and parentheses in a path cannot be told from the frame around it.
function callerFiles() {
  const { prepareStackTrace } = Error;
  Error.prepareStackTrace = (_, sites) => sites.map((site) => site.getFileName());
  try {
    return new Error().stack;
  } finally {
    Error.prepareStackTrace = prepareStackTrace;
  }
}

function readByTestCode(root) {
  const reader = callerFiles().slice(4)
    .map((name) => (name?.startsWith('file:') ? new URL(name) : name))
    .filter((name) => name instanceof URL || isAbsolute(name ?? ''))
    .map((name) => checkoutFile(name, root))
    .find((file) => file !== undefined);
  return reader !== undefined && TEST_CODE.test(reader);
}

function record(path) {
  const root = resolve(guard.root);
  const file = checkoutFile(path, root);
  const { test, seen } = globalThis[CURRENT];
  if (file === undefined || seen.has(file) || !readByTestCode(root)) return;
  seen.add(file);
  // git lists paths with forward slashes on every platform.
  appendFileSync(guard.log, `${JSON.stringify({ test, file: file.split(sep).join('/') })}\n`);
}
