import { describe, it, expect } from 'vitest';
import { nameGameConfig } from './vue-tsc.js';

describe('nameGameConfig', () => {
  it('names tsconfig.json where tsc prints the generated config with forward slashes on Windows (#2038)', () => {
    const project = 'C:\\game\\.boardsmith\\typecheck-tmp-a1\\tsconfig.json';
    const stdout = "error TS18003: No inputs were found in config file 'C:/game/.boardsmith/typecheck-tmp-a1/tsconfig.json'.";
    expect(nameGameConfig(stdout, project)).toBe("error TS18003: No inputs were found in config file 'tsconfig.json'.");
  });
});
