import { execFileSync } from 'node:child_process';
import { relative, sep } from 'node:path';

export function untrackedUnignored(root) {
  const out = execFileSync('git', ['-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split('\0').filter((path) => path !== '').sort();
}

export function newStrays(root, baseline) {
  const before = new Set(baseline);
  return untrackedUnignored(root).filter((path) => !before.has(path));
}

export function strayMessage(strays, root) {
  const lines = strays.map(({ path, file }) =>
    file === undefined
      ? `  ${path} (found when the run ended)`
      // Written with /, as git writes the stray's own path beside it.
      : `  ${path} (first seen when ${relative(root, file).split(sep).join('/')} finished)`,
  );
  return [
    `The test run left ${strays.length === 1 ? 'a file' : `${strays.length} files`} in the checkout that git neither tracks nor ignores:`,
    ...lines,
    'A test file is named when the file was there as soon as it finished. Test files run in',
    'parallel, so check that one first, then any running beside it.',
    'Point the test at a temp directory (`tempTree` in src/testing/temp-tree.test-helper.ts),',
    'or, if the file is real build output, add its path to .gitignore. Then remove the file.',
    'If you created the file yourself while the run was going, no test wrote it: keep it and run again.',
  ].join('\n');
}
