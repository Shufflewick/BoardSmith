import { describe, expect, it } from 'vitest';
import { requireYes } from './ask-owner.js';
import { rejectionMessage } from '../testing/rejection.test-helper.js';

const outcome = (named: string | undefined, answer?: string) => requireYes('boardsmith release', '0.2.0', named, answer === undefined ? undefined : async () => answer).then(() => 'yes', (error: Error) => error.message);

describe('making something public where nobody can answer a question', () => {
  it('goes ahead only when the command names exactly what it makes public', async () => {
    expect(await outcome('0.2.0')).toBe('yes');
  });

  it('is refused without the name, and says to get a yes in chat for this version first', async () => {
    expect(await outcome(undefined)).toMatch(/Nothing was made public.*in chat.*0\.2\.0.*only after their yes runs `boardsmith release 0\.2\.0`/);
  });

  it('is refused with another name, so a yes to one version cannot release the next', async () => {
    for (const named of ['0.1.0', '0.2', '0.2.0 ', '']) expect(await outcome(named), JSON.stringify(named)).toMatch(/Nothing was made public.*0\.2\.0/);
  });
});

describe('making something public at a terminal', () => {
  it('asks a plain question, and goes ahead only on a yes', async () => {
    const asked: string[] = [];
    await requireYes('boardsmith release', '0.2.0', undefined, async (question) => (asked.push(question), 'yes'));
    expect(asked).toEqual(['Make 0.2.0 public? (yes or no) ']);
    for (const answer of ['yes', 'y', 'Yes']) expect(await outcome(undefined, answer)).toBe('yes');
    for (const answer of ['no', '', 'yesterday', '0.2.0']) expect(await outcome('0.2.0', answer)).toMatch(/Nothing was made public/);
  });

  it('refuses another name without asking', async () => {
    const never = async (): Promise<string> => { throw new Error('asked'); };
    expect(await rejectionMessage(requireYes('boardsmith release', '0.2.0', '0.1.0', never))).toMatch(/names 0\.1\.0/);
  });
});
