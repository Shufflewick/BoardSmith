import type { applyTheme as ApplyThemeFn } from '../theme.js';

export interface InitMessageData {
  type: 'init';
  seat: number;
  theme?: Record<string, string>;
  scheme?: 'light' | 'dark' | 'auto';
  actionPanel?: 'open' | 'closed';
  [key: string]: unknown;
}

export interface InitDeps {
  applyTheme: typeof ApplyThemeFn;
}

// With trustedOrigins unset or empty every origin passes; the host locks it down (HOST-02). Check event.origin, not data.source.
export function isOriginAllowed(origin: string, trustedOrigins: string[] | undefined): boolean {
  if (!trustedOrigins || trustedOrigins.length === 0) return true;
  return trustedOrigins.includes(origin);
}

// applyTheme's allowlist blocks unknown properties, not hostile token values, so the caller must have checked the origin.
export function consumeInitMessage(data: InitMessageData, deps: InitDeps): void {
  const { applyTheme } = deps;
  const overrides = data.theme && typeof data.theme === 'object' ? data.theme : undefined;
  const scheme = data.scheme as 'light' | 'dark' | 'auto' | undefined;
  applyTheme(overrides, scheme ? { scheme } : undefined);
}
