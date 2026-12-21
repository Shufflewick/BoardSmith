import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { readCarried, writeCarried } from './stepped-carry-store.js';

const store = (): string => {
  const dir = tempTree('boardsmith-carry-store-');
  return join(dir, '.boardsmith-dev-store.json');
};

describe("boardsmith dev's store of what a campaign carried", () => {
  it('reads back what it wrote, and nothing from a campaign not yet carried', async () => {
    const path = store();
    expect(readCarried(path, 2)).toBeNull();
    await writeCarried(path, { shared: 3, seats: { 1: 1, 2: null } });
    expect(readCarried(path, 2)).toEqual({ shared: 3, seats: { 1: 1, 2: null } });
  });

  it('fits the seats to a table of another size, as a host gives each seat what its account holds', async () => {
    const path = store();
    await writeCarried(path, { shared: 3, seats: { 1: 1, 2: 2, 3: 3 } });
    expect(readCarried(path, 2)).toEqual({ shared: 3, seats: { 1: 1, 2: 2 } });
    expect(readCarried(path, 4)).toEqual({ shared: 3, seats: { 1: 1, 2: 2, 3: 3, 4: null } });
  });

  it('says what is wrong with a file that is not JSON, or JSON that holds no carried value', () => {
    const path = store();
    writeFileSync(path, '{');
    expect(() => readCarried(path, 1)).toThrow(/is not valid JSON: .+ Fix the file, or start the campaign again with `boardsmith dev --reset`\.$/);
    writeFileSync(path, 'null');
    expect(() => readCarried(path, 1)).toThrow('holds no carried value with shared and seats, so it is not what a campaign carried. Fix the file, or start the campaign again with `boardsmith dev --reset`, which deletes it.');
    writeFileSync(path, JSON.stringify({ records: [] }));
    expect(() => readCarried(path, 1)).toThrow('holds no carried value with shared and seats');
  });
});
