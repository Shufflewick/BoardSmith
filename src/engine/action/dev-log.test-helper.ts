import { vi } from 'vitest';

export function withDevLog<T>(run: () => T): { result: T; log: string } {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const result = run();
    return { result, log: warn.mock.calls.map((call) => call.join(' ')).join('\n') };
  } finally {
    warn.mockRestore();
  }
}
