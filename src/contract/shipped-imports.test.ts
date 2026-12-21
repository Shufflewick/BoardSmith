import { describe, it, expect } from 'vitest';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { basename, dirname, extname, join, posix, relative } from 'node:path';
import { build } from 'esbuild';
import ts from 'typescript';
import { parse as parseSfc } from 'vue/compiler-sfc';

import { cliBuildOptions, CLI_OUTFILE, PIPELINE_CLI_ENTRY, VITEST_REPORTER_ENTRY } from '../cli/lib/build-cli.js';
import { tempTree } from '../testing/temp-tree.test-helper.js';
import { npmPackedFiles } from '../cli/lib/npm-packed-files.js';
import { REPO_ROOT } from '../cli/spawn-cli.test-helper.js';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes (#1504).
import.meta.glob(['/src/**/*.{ts,vue,js,mjs}', '!**/*.test.ts', '!**/*.test.mjs', '!**/*.test-helper.mjs', '/bin/boardsmith.js', '/bin/boardsmith-pipeline.js']);

// Links the files this test reads by path, so `--changed` runs it when one alone changes (#1418).
import.meta.glob('../cli/dev-host/rules-worker.ts');

interface PackageJson {
  readonly name: string;
  readonly dependencies: Record<string, string>;
  readonly peerDependencies: Record<string, string>;
  readonly imports?: Record<string, Record<string, string>>;
}

interface UndeclaredImport {
  readonly file: string;
  readonly specifier: string;
}

const REACHED_ONLY_IN_THIS_CHECKOUT: readonly (UndeclaredImport & { readonly why: string })[] = [
  {
    file: 'bin/boardsmith.js',
    specifier: 'tsx',
    why: 'Loaded only when ../.git exists, to run the CLI from source in this repository. An install runs dist/cli.js instead.',
  },
  {
    file: 'bin/boardsmith-pipeline.js',
    specifier: 'tsx',
    why: 'Loaded only when ../.git exists, to run the pipeline CLI from source in this repository. An install runs dist/pipeline-cli.js instead.',
  },
];

const PACKAGE_JSON = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as PackageJson;
const DECLARED = new Set([
  PACKAGE_JSON.name,
  ...Object.keys(PACKAGE_JSON.dependencies),
  ...Object.keys(PACKAGE_JSON.peerDependencies),
]);

function packageOf(specifier: string): string | null {
  if (specifier.startsWith('.') || specifier.startsWith('/')) return null;
  if (specifier.startsWith('#')) return null;
  if (/^[a-z]+:/.test(specifier)) return null;
  const parts = specifier.split('/');
  const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  return builtinModules.includes(name) ? null : name;
}

function specifiersOf(file: string): string[] {
  let source = readFileSync(join(REPO_ROOT, file), 'utf8');
  if (file.endsWith('.vue')) {
    const { descriptor } = parseSfc(source, { filename: file });
    source = [descriptor.script?.content ?? '', descriptor.scriptSetup?.content ?? ''].join('\n');
  }
  const info = ts.preProcessFile(source, true, true);
  return [...info.importedFiles, ...info.typeReferenceDirectives].map((ref) => ref.fileName);
}

function undeclared(file: string, specifiers: readonly string[]): UndeclaredImport[] {
  return specifiers
    .filter((specifier) => {
      const name = packageOf(specifier);
      return name !== null && !DECLARED.has(name);
    })
    .map((specifier) => ({ file, specifier }));
}

function isExcused(found: UndeclaredImport): boolean {
  return REACHED_ONLY_IN_THIS_CHECKOUT.some(
    (entry) => entry.file === found.file && packageOf(entry.specifier) === packageOf(found.specifier),
  );
}

function describeAll(found: readonly UndeclaredImport[]): string {
  return found.map(({ file, specifier }) => `  ${file} imports '${specifier}'`).join('\n');
}

// Slow one-time setup lives here, where no test timeout applies.
const SHIPPED = npmPackedFiles(REPO_ROOT);
const SHIPPED_SOURCE = SHIPPED.filter(
  (path) => !path.startsWith('dist/') && /\.(ts|mts|js|mjs|cjs|vue)$/.test(path),
);
const SOURCE_FINDINGS = SHIPPED_SOURCE.flatMap((file) => undeclared(file, specifiersOf(file)));

const bundle = await build({ ...cliBuildOptions(REPO_ROOT), write: false, metafile: true });
// esbuild and npm both name files with /, on Windows too.
const BUILT = Object.keys(bundle.metafile.outputs);

// Asked in a copy, because this checkout's dist/ may be missing or stale.
const builtPackage = tempTree('bs-shipped-built-');
copyFileSync(join(REPO_ROOT, 'package.json'), join(builtPackage, 'package.json'));
for (const output of bundle.outputFiles) {
  const target = join(builtPackage, relative(REPO_ROOT, output.path));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, output.contents);
}
// Left by an older build, as dist/ is never cleaned: an install must not get it.
const STALE_OUTPUT = posix.join(posix.dirname(CLI_OUTFILE), 'stale-output.js');
writeFileSync(join(builtPackage, STALE_OUTPUT), 'export {};\n');
const PUBLISHED_BUILD = npmPackedFiles(builtPackage);

const workerStarts = (source: string) => ({
  all: source.match(/\bnew Worker\(/g)?.length ?? 0,
  inline: source.match(/\beval: true\b/g)?.length ?? 0,
});

// A worker thread started from a file loads it from the install, so a shipped one needs that file built beside dist/cli.js.
const WORKER_HOSTS = SHIPPED_SOURCE.filter((file) => {
  const source = readFileSync(join(REPO_ROOT, file), 'utf8');
  const starts = workerStarts(source);
  return /['"](node:)?worker_threads['"]/.test(source) && starts.all > starts.inline;
});

const BUNDLE_EXTERNALS = Object.values(bundle.metafile.outputs).flatMap((output) =>
  output.imports.filter((imported) => imported.external).map((imported) => imported.path),
);

describe('packageOf', () => {
  it('names the package of a bare specifier, scoped or not, with or without a subpath', () => {
    expect(packageOf('typescript')).toBe('typescript');
    expect(packageOf('vue/compiler-sfc')).toBe('vue');
    expect(packageOf('@vue/test-utils')).toBe('@vue/test-utils');
    expect(packageOf('@typescript-eslint/parser/dist/index.js')).toBe('@typescript-eslint/parser');
  });

  it('ignores relative paths, Node built-ins and URL-scheme modules', () => {
    expect(packageOf('./a.js')).toBeNull();
    expect(packageOf('../b.ts')).toBeNull();
    expect(packageOf('node:fs')).toBeNull();
    expect(packageOf('fs')).toBeNull();
    expect(packageOf('child_process')).toBeNull();
    expect(packageOf('virtual:boardsmith-dev-config')).toBeNull();
    expect(packageOf('#testing/project-test-utils')).toBeNull();
  });
});

describe('every package-internal import is answered by a file the package ships (#411)', () => {
  it('declares each `#` specifier a shipped file uses in package.json "imports", aimed at shipped files', () => {
    const used = [...new Set(SHIPPED_SOURCE.flatMap((file) => specifiersOf(file)).filter((s) => s.startsWith('#')))];
    const declared = PACKAGE_JSON.imports ?? {};
    const unanswered = used.filter((specifier) => declared[specifier] === undefined);
    const unshippedTargets = Object.values(declared)
      .flatMap((conditions) => Object.values(conditions))
      .map((target) => target.replace(/^\.\//, ''))
      .filter((target) => !SHIPPED.includes(target));

    expect(
      unanswered,
      'These package-internal specifiers are imported by a shipped file and missing from "imports" in ' +
        'package.json, so nothing resolves them. Add each one there.',
    ).toEqual([]);
    expect(
      unshippedTargets,
      'package.json "imports" points at files npm would not publish. Ship them, or aim the entry elsewhere.',
    ).toEqual([]);
  });
});

describe('the published package imports only what an install provides (#380)', () => {
  it('reads the real published file list, CLI and entry points included', () => {
    expect(SHIPPED_SOURCE).toContain('bin/boardsmith.js');
    expect(SHIPPED_SOURCE).toContain('bin/boardsmith-pipeline.js');
    expect(SHIPPED_SOURCE).toContain('src/cli/cli.ts');
    expect(SHIPPED_SOURCE).toContain('src/stepped/index.ts');
    expect(SHIPPED_SOURCE.length).toBeGreaterThan(200);
  });

  it('ships no test file, since none is ever loaded by a consumer', () => {
    const tests = SHIPPED.filter((path) => /\.test\.|\.test-helper\.|\/__fixtures__\//.test(path));
    expect(tests, `package.json "files" publishes test files:\n${tests.join('\n')}`).toEqual([]);
  });

  it('declares, in dependencies or peerDependencies, every package a shipped source file imports', () => {
    const findings = SOURCE_FINDINGS.filter((found) => !isExcused(found));
    expect(
      findings,
      `These shipped files import packages an install of boardsmith does not provide. ` +
        `Add the package to "dependencies" (or "peerDependencies" if the game supplies it), ` +
        `or stop shipping the file:\n${describeAll(findings)}`,
    ).toEqual([]);
  });

  it('declares every package the CLI bundle (dist/cli.js) leaves external', () => {
    const findings = undeclared(CLI_OUTFILE, BUNDLE_EXTERNALS);
    expect(BUNDLE_EXTERNALS).toContain('commander');
    expect(
      findings,
      `The CLI bundle imports packages an install of boardsmith does not provide. ` +
        `Add each to "dependencies":\n${describeAll(findings)}`,
    ).toEqual([]);
  });

  it('excuses only imports that still exist', () => {
    const stale = REACHED_ONLY_IN_THIS_CHECKOUT.filter(
      (entry) => !SOURCE_FINDINGS.some((found) => found.file === entry.file && found.specifier === entry.specifier),
    );
    expect(stale, 'Remove these entries from REACHED_ONLY_IN_THIS_CHECKOUT; the import is gone.').toEqual([]);
  });
});

describe('the published package carries every worker the CLI starts (#401)', () => {
  it('builds the CLI bundle', () => {
    expect(BUILT).toContain(CLI_OUTFILE);
  });

  it('builds the pipeline CLI bin/boardsmith-pipeline.js runs beside the CLI bundle', () => {
    expect(BUILT).toContain(posix.join(posix.dirname(CLI_OUTFILE), `${basename(PIPELINE_CLI_ENTRY, extname(PIPELINE_CLI_ENTRY))}.js`));
  });

  it('builds the vitest reporter `boardsmith test` loads by path beside the CLI bundle (#429)', () => {
    expect(BUILT).toContain(posix.join(posix.dirname(CLI_OUTFILE), `${basename(VITEST_REPORTER_ENTRY, extname(VITEST_REPORTER_ENTRY))}.js`));
  });

  it('publishes every file the CLI build emits', () => {
    const unpublished = BUILT.filter((path) => !PUBLISHED_BUILD.includes(path));
    expect(
      unpublished,
      `package.json "files" leaves out files the CLI build emits, so an install cannot run them:\n${unpublished.join('\n')}`,
    ).toEqual([]);
  });

  it('publishes nothing else from dist/, so an output an older build left behind never ships', () => {
    const extra = PUBLISHED_BUILD.filter((path) => path.startsWith(`${posix.dirname(CLI_OUTFILE)}/`) && !BUILT.includes(path));
    expect(extra, `package.json "files" publishes files the CLI build no longer emits:\n${extra.join('\n')}\nName each output in "files" instead of all of dist/.`).toEqual([]);
  });

  it('starts every worker thread from inline code, since the build emits no worker file', () => {
    expect(workerStarts(readFileSync(join(REPO_ROOT, 'src/cli/dev-host/rules-worker.ts'), 'utf8'))).toEqual({ all: 1, inline: 1 });
    expect(
      WORKER_HOSTS,
      'These shipped files start a worker thread from a file no install has. Start it with `eval: true`, ' +
        'or add its entry to cliBuildOptions (src/cli/lib/build-cli.ts) so it is built beside dist/cli.js.',
    ).toEqual([]);
  });
});
