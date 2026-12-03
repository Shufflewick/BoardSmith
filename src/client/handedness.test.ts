// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// Dynamic import: each test loads the module afresh, as a page reload does, after vi.resetModules().
const load = async () => (await import('./handedness.js')).handedness;

describe('handedness (#1901)', () => {
  it('is right-handed until the player chooses', async () => {
    expect((await load()).get()).toBe('right');
  });

  it('keeps the player\'s choice after a reload', async () => {
    (await load()).set('left');
    expect((await load()).get()).toBe('left');
  });

  it('tells each listener about a change until it unsubscribes', async () => {
    const handedness = await load();
    const heard: string[] = [];
    const stop = handedness.onChange((value) => heard.push(value));
    handedness.set('left');
    stop();
    handedness.set('right');
    expect(heard).toEqual(['left']);
  });

  it('reads an unknown saved value as right-handed', async () => {
    localStorage.setItem('boardsmith-handedness', 'sideways');
    expect((await load()).get()).toBe('right');
  });

  it('still changes for this visit when the browser blocks storage', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    const handedness = await load();
    handedness.set('left');
    expect(handedness.get()).toBe('left');
  });
});
