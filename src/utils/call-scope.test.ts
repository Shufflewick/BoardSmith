import { describe, expect, it } from 'vitest';
import { callScoped } from './call-scope.js';

describe('callScoped', () => {
  it('holds a value only while the call it was given runs, nested calls included', () => {
    const rule = callScoped<string | undefined>(undefined);
    const seen = rule.during('outer', () => [rule.get(), rule.during('inner', () => rule.get()), rule.get()]);
    expect(seen).toEqual(['outer', 'inner', 'outer']);
    expect(rule.get()).toBeUndefined();
  });

  it('puts the outside value back when the call throws, so nothing is left for the next call', () => {
    const rule = callScoped(false);
    expect(() => rule.during(true, () => { throw new Error('boom'); })).toThrow('boom');
    expect(rule.get()).toBe(false);
  });
});
