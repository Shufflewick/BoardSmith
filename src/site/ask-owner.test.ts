import { afterEach, expect, it, vi } from 'vitest';
import { askOwner } from './ask-owner.js';

afterEach(() => vi.restoreAllMocks());

it('stops the terminal showing what is typed before it asks, and never writes a hidden answer', async () => {
  const seen: string[] = [];
  const stdin = Object.assign(process.stdin, { setRawMode: process.stdin.setRawMode ?? (() => process.stdin) });
  vi.spyOn(stdin, 'setRawMode').mockImplementation((raw) => (seen.push(`raw ${raw}`), stdin));
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => (seen.push(String(text)), true));
  const answer = askOwner('Secret: ', { hidden: true });
  stdin.emit('data', Buffer.from('hunter2\r'));
  await expect(answer).resolves.toBe('hunter2');
  expect(seen).toEqual(['raw true', 'Secret: ', 'raw false', '\n']);
});
