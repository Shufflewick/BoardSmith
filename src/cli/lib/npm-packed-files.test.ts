import { expect, it } from 'vitest';
import { packedPaths } from './npm-packed-files.js';

const packed = { name: '@boardsmith/engine', files: [{ path: 'package.json' }, { path: 'src/index.ts' }] };

it.each([
  ['11', [packed]],
  ['12', { '@boardsmith/engine': packed }],
])('reads what npm %s says it packs', (_, report) => {
  expect(packedPaths(JSON.stringify(report))).toEqual(['package.json', 'src/index.ts']);
});
