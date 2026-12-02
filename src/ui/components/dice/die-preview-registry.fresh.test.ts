// Own file: vi.resetModules() makes later dynamic imports fresh, which breaks sibling singleton tests.
import { describe, it, expect, vi } from 'vitest';

describe('die preview registry on a fresh module graph', () => {
  it('starts empty, and importing the dice module registers the renderer', async () => {
    vi.resetModules();

    // Dynamic import: after vi.resetModules(), so both modules load fresh in this test.
    const registry = await import('./die-preview-registry.js');
    expect(registry.getDiePreviewComponent()).toBeNull();

    const dice = await import('./index.js');
    expect(registry.getDiePreviewComponent()).toBe(dice.Die3D);
  });

  it('registers the async wrapper, so three.js stays in its own lazy chunk', async () => {
    vi.resetModules();

    // Dynamic import: after vi.resetModules(), so both modules load fresh in this test.
    const registry = await import('./die-preview-registry.js');
    await import('./index.js');

    const registered = registry.getDiePreviewComponent() as { __asyncLoader?: unknown } | null;
    expect(registered).not.toBeNull();
    // Registering the SFC instead of the async wrapper would pull three.js into every dice game's eager graph.
    expect(registered!.__asyncLoader).toBeTypeOf('function');
  });
});
