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
      owner[name] = function guarded(path, ...rest) {
        record(path, guarded);
        return original.call(this, path, ...rest);
      };
    }
    syncBuiltinESMExports();
  }
}

function readPath(path) {
  if (typeof path === 'string') return resolve(path);
  return path instanceof URL && path.protocol === 'file:' ? fileURLToPath(path) : undefined;
}

// relative() ignores case on Windows only, where vitest may start from c: with a root on C:.
function checkoutFile(file, root) {
  const below = relative(root, file);
  const outside = isAbsolute(below) || ['', '..'].includes(below.split(sep)[0]);
  return outside || below.includes('node_modules') ? undefined : below;
}

function framePath(name) {
  if (!name.startsWith('file:')) return name;
  try {
    return fileURLToPath(name);
  } catch {
    // Code run through node:vm can carry a file URL that names no path here, so no checkout file either.
    return '';
  }
}

// Asks V8 for the names: in a printed stack, spaces and parentheses in a path cannot be told from the frame around it.
function callerFiles(guarded) {
  const { prepareStackTrace } = Error;
  Error.prepareStackTrace = (_, sites) => sites.map((site) => framePath(site.getFileName() ?? ''));
  try {
    const holder = {};
    // Leaves out the guard's own frames, which would use up the few a stack trace holds.
    Error.captureStackTrace(holder, guarded);
    return holder.stack;
  } finally {
    Error.prepareStackTrace = prepareStackTrace;
  }
}

function readByTestCode(root, guarded) {
  const reader = callerFiles(guarded)
    .filter(isAbsolute)
    .map((name) => checkoutFile(name, root))
    .find((file) => file !== undefined);
  return reader !== undefined && TEST_CODE.test(reader);
}

function record(path, guarded) {
  const root = resolve(guard.root);
  const read = readPath(path);
  const file = read && checkoutFile(read, root);
  const { test, seen } = globalThis[CURRENT];
  if (file === undefined || seen.has(file) || !readByTestCode(root, guarded)) return;
  seen.add(file);
  // git lists paths with forward slashes on every platform.
  appendFileSync(guard.log, `${JSON.stringify({ test, file: file.split(sep).join('/') })}\n`);
}
