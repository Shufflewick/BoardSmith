import { describe, it, expect } from 'vitest';
import { parse as parseSfc } from 'vue/compiler-sfc';

const components = import.meta.glob(['/src/**/*.vue', '!/src/**/__fixtures__/**'], { query: '?raw', import: 'default', eager: true });

describe('shared stylesheets', () => {
  it('are imported from the script, never loaded with <style src>, which a cached component then fails to load with "reading \'scoped\'" (vitejs/vite-plugin-vue#873, #2180)', () => {
    const withStyleSrc = Object.entries(components)
      .filter(([, source]) => parseSfc(source).descriptor.styles.some((style) => style.src))
      .map(([file]) => file);
    expect(Object.keys(components).length).toBeGreaterThan(0);
    expect(withStyleSrc, 'Import each of these stylesheets from the component\'s <script setup> instead').toEqual([]);
  });
});
