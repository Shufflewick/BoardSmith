import { afterEach, beforeEach, vi, type MockInstance } from 'vitest';

// jsdom's hasFocus() turns false once the focused element is removed, the stranded moment these tests need.
export function documentHasFocus(): void {
  let hasFocus: MockInstance<() => boolean>;
  beforeEach(() => {
    hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });
  afterEach(() => {
    hasFocus.mockRestore();
  });
}
