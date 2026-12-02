/** The vite mode `boardsmith test --sims` runs vitest in. See `test-files.js`. */
export declare const SIM_MODE: string;
/** The glob of a sim's file name. See `test-files.js`. */
export declare const SIM_FILES: string;
/** Whether a path is a sim's. See `test-files.js`. */
export declare const SIM_FILE: RegExp;
/** Whether a path is a test file vitest collects by default. See `test-files.js`. */
export declare const TEST_FILE: RegExp;
/** The folders `defineGameViteConfig` adds to vitest's excludes. See `test-files.js`. */
export declare const GAME_EXCLUDES: readonly string[];
/** vitest's default excludes, for code that does not load vitest. See `test-files.js`. */
export declare const VITEST_EXCLUDES: readonly string[];
