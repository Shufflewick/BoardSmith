import { vi } from 'vitest';

// os.homedir() reads HOME on macOS and Linux but USERPROFILE on Windows, so a test's home folder sets both; vi.unstubAllEnvs() restores them.
export function stubHome(dir: string): void {
  vi.stubEnv('HOME', dir);
  vi.stubEnv('USERPROFILE', dir);
  // Codex keeps its home in CODEX_HOME when set; empty means ~/.codex, inside the test's home.
  vi.stubEnv('CODEX_HOME', '');
}
