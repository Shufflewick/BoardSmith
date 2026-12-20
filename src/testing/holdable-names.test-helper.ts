// Windows file names cannot hold " * : < > ? | \ or a control character, so a test of names git quotes keeps only those the disk can hold.
const UNHOLDABLE = process.platform === 'win32' ? /["*:<>?|\\\u0000-\u001f]/ : /\u0000/;

export function holdableNames(names: readonly string[]): string[] {
  return names.filter((name) => !UNHOLDABLE.test(name));
}
