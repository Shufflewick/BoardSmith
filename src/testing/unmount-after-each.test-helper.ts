import { afterEach } from 'vitest';

interface Mounted {
  unmount(): void;
}

/**
 * Unmounts every wrapper handed to `track` after each test, then runs `after`,
 * the suite's own cleanup (an iframe, a world, a modal) that must follow it.
 */
export function unmountAfterEach(after?: () => void | Promise<void>) {
  const mounted: Mounted[] = [];
  const unmountAll = (): void => {
    for (const wrapper of mounted.splice(0)) wrapper.unmount();
  };
  afterEach(async () => {
    unmountAll();
    await after?.();
  });
  return {
    track<W extends Mounted>(wrapper: W): W {
      mounted.push(wrapper);
      return wrapper;
    },
    unmountAll,
    unmount(wrapper: Mounted): void {
      const at = mounted.indexOf(wrapper);
      if (at >= 0) mounted.splice(at, 1);
      wrapper.unmount();
    },
  };
}
