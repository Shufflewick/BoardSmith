import { describe, it, expect, afterEach } from 'vitest';
import {
  DIE_ANIMATION_CONTEXT_KEY,
  createDieAnimationContext,
} from './die3d-state.js';
import { getDiePreviewComponent, setDiePreviewComponent } from './die-preview-registry.js';
import { Die3D } from './index.js';

describe('createDieAnimationContext', () => {
  it('starts with no dice recorded as animated', () => {
    expect(createDieAnimationContext().animatedRollCounts.size).toBe(0);
  });

  it('tracks a roll count per die id', () => {
    const context = createDieAnimationContext();
    context.animatedRollCounts.set(7, 2);
    context.animatedRollCounts.set('die-a', 1);
    expect(context.animatedRollCounts.get(7)).toBe(2);
    expect(context.animatedRollCounts.get('die-a')).toBe(1);
  });

  it('gives each UI tree its own bookkeeping', () => {
    const first = createDieAnimationContext();
    const second = createDieAnimationContext();
    first.animatedRollCounts.set(1, 5);
    expect(second.animatedRollCounts.has(1)).toBe(false);
    expect(first.animatedRollCounts).not.toBe(second.animatedRollCounts);
  });
});

describe('DIE_ANIMATION_CONTEXT_KEY', () => {
  it('is a symbol, so provide/inject cannot collide with a string key', () => {
    expect(typeof DIE_ANIMATION_CONTEXT_KEY).toBe('symbol');
  });

  it('is a single module-wide instance, not one per importer', async () => {
    // A duplicated module would mint two Symbols and provide/inject would silently stop matching.
    // Dynamic import: the second import of the module is what is under test.
    const again = await import('./die3d-state.js');
    expect(again.DIE_ANIMATION_CONTEXT_KEY).toBe(DIE_ANIMATION_CONTEXT_KEY);
  });

  it('describes itself, so Vue devtools shows a readable injection', () => {
    expect(String(DIE_ANIMATION_CONTEXT_KEY)).toContain('dieAnimationContext');
  });
});

describe('die preview registry', () => {
  // The registry is a module singleton shared with this worker's other tests, so restore what a test registers.
  const originalComponent = getDiePreviewComponent();

  afterEach(() => {
    setDiePreviewComponent(originalComponent as never);
  });

  it('returns whatever was registered', () => {
    const component = { name: 'FakeDie' };
    setDiePreviewComponent(component);
    expect(getDiePreviewComponent()).toBe(component);
  });

  it('a later registration replaces the earlier one', () => {
    setDiePreviewComponent({ name: 'First' });
    const second = { name: 'Second' };
    setDiePreviewComponent(second);
    expect(getDiePreviewComponent()).toBe(second);
  });

  it('exposes Die3D as an async component, so three.js stays in its own chunk', () => {
    expect(Die3D).toBeTypeOf('object');
    expect((Die3D as { __asyncLoader?: unknown }).__asyncLoader).toBeTypeOf('function');
  });
});
