import { homedir } from 'node:os';
import { inject } from 'vitest';

if (homedir() !== inject('testHome')) {
  throw new Error(
    `This run's home folder is ${homedir()}, not a temporary one, so a test could overwrite real files there such as ` +
      "~/.boardsmith/config.json. Add 'scripts/test-home/global-setup.mjs' first in `globalSetup` in the vitest config.",
  );
}
