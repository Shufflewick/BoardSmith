// Not takeOsLock: that leaves its lock file in the game's tracked tree for good, and refuses at once where a record call should wait.
import { promises as fs } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const WAIT_MS = 20;

const stillHeld = (code: string | undefined) => code === 'EEXIST' || (process.platform === 'win32' && code === 'EPERM');

export async function withLedgerLock<T>(ledger: string, work: () => Promise<T>, tries = 250): Promise<T> {
  const lockPath = `${ledger}.lock`;
  for (let attempt = 1; ; attempt++) {
    try {
      await (await fs.open(lockPath, 'wx')).close();
      break;
    } catch (error) {
      // Windows refuses to create a name whose delete is still pending with EPERM, so there it means the lock is just being let go.
      if (!stillHeld((error as NodeJS.ErrnoException).code)) throw error;
      if (attempt >= tries) {
        throw new Error(
          `Could not lock ${ledger}: ${lockPath} still exists after ${tries} tries. Another verify command ` +
            `may be writing this ledger; wait for it and try again. If no verify command is running, the ` +
            `lock was left by one that was stopped, so delete it (rm "${lockPath}") and try again.`,
        );
      }
      await sleep(WAIT_MS);
    }
  }
  try {
    return await work();
  } finally {
    await fs.rm(lockPath, { force: true });
  }
}
