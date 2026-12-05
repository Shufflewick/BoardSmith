// @vitest-environment jsdom

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { consumeInitMessage, isOriginAllowed } from './GameShellInit.js';
import { applyTheme } from '../../ui/theme.js';

function cleanup(): void {
  document.getElementById('bsg-tokens')?.remove();
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('data-theme');
}

describe('GameShell init theme receiver (consumeInitMessage)', () => {
  beforeEach(cleanup);

  it('installs the Slate base token stylesheet when called without a theme override', () => {
    consumeInitMessage({ source: 'shufflewick', type: 'init', seat: 0 }, { applyTheme });
    const styleEl = document.getElementById('bsg-tokens');
    expect(styleEl).not.toBeNull();
    expect(styleEl!.textContent).toContain('--bsg-bg');
  });

  it('applies a host theme override from init.theme so the resolved token updates', () => {
    consumeInitMessage({ source: 'shufflewick', type: 'init', seat: 0, theme: { '--bsg-accent': '#abc' } }, { applyTheme });
    const resolved = document.documentElement.style.getPropertyValue('--bsg-accent');
    expect(resolved.trim()).toBe('#abc');
  });

  it('does not throw when init message has no theme field', () => {
    expect(() =>
      consumeInitMessage({ source: 'shufflewick', type: 'init', seat: 1 }, { applyTheme })
    ).not.toThrow();
  });

  it('honors data.scheme when present in the init message', () => {
    consumeInitMessage({ source: 'shufflewick', type: 'init', seat: 0, scheme: 'light' }, { applyTheme });
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });
});

describe('isOriginAllowed — postMessage origin guard (CR-01)', () => {
  it('allows all origins when trustedOrigins is undefined (permissive default)', () => {
    expect(isOriginAllowed('https://evil.example.com', undefined)).toBe(true);
  });

  it('allows all origins when trustedOrigins is an empty array (no filtering)', () => {
    expect(isOriginAllowed('https://any.example.com', [])).toBe(true);
  });

  it('rejects a non-listed origin when trustedOrigins is set', () => {
    const trusted = ['https://shufflewick.pub', 'http://localhost:5173'];
    expect(isOriginAllowed('https://attacker.example.com', trusted)).toBe(false);
  });

  it('allows a listed origin when trustedOrigins is set', () => {
    const trusted = ['https://shufflewick.pub', 'http://localhost:5173'];
    expect(isOriginAllowed('https://shufflewick.pub', trusted)).toBe(true);
  });

  it('rejects a theme injection from an untrusted origin — applyTheme is NOT called', () => {
    const mockApplyTheme = vi.fn();
    const trustedOrigins = ['https://shufflewick.pub'];
    const untrustedOrigin = 'https://attacker.example.com';
    const data = { source: 'shufflewick' as const, type: 'init' as const, seat: 1, theme: { '--bsg-danger': 'lime' } };

    if (isOriginAllowed(untrustedOrigin, trustedOrigins)) {
      consumeInitMessage(data, { applyTheme: mockApplyTheme });
    }

    expect(mockApplyTheme).not.toHaveBeenCalled();
  });

  it('passes a theme injection from a trusted origin — applyTheme IS called', () => {
    const mockApplyTheme = vi.fn();
    const trustedOrigins = ['https://shufflewick.pub'];
    const trustedOrigin = 'https://shufflewick.pub';
    const data = { source: 'shufflewick' as const, type: 'init' as const, seat: 1, theme: { '--bsg-accent': '#abc' } };

    if (isOriginAllowed(trustedOrigin, trustedOrigins)) {
      consumeInitMessage(data, { applyTheme: mockApplyTheme });
    }

    expect(mockApplyTheme).toHaveBeenCalledOnce();
  });
});
