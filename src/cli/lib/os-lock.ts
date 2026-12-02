import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { once } from 'node:events';
import { readIfExists } from './read-if-exists.js';

export interface OsLock {
  release(): Promise<void>;
}

// Node has no flock: perl holds it until stdin closes, which happens however this process exits, SIGKILL included (#441).
const HELPER =
  '$| = 1; open(my $f, ">>", $ARGV[0]) or die "cannot open $ARGV[0]: $!\\n"; ' +
  'if (!flock($f, 2 | 4)) { print "held\\n"; exit 0; } print "locked\\n"; 1 while <STDIN>;';

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function describeHolder(file: string, command: string): Promise<string> {
  const wait = `Only one ${command} runs at a time. Wait for it to finish, then run ${command} again.`;
  const note = await readIfExists(`${file}.holder`, (path) => fs.readFile(path, 'utf-8'));
  const field = (name: string) => (note === undefined ? undefined : new RegExp(`^${name}: (.*)$`, 'm').exec(note)?.[1]);
  const pid = Number(field('pid'));
  if (note === undefined || !Number.isInteger(pid) || pid <= 0) {
    return `Another ${command} holds the lock and has not recorded itself yet. ${wait} Find it with \`lsof ${file}\`.`;
  }
  const holder = `Another ${command} holds the lock: ${field('holder')}, pid ${pid}, since ${field('since')}.`;
  if (isRunning(pid)) return `${holder} It is still running; check it with \`ps -p ${pid}\`. ${wait}`;
  return (
    `${holder} But pid ${pid} is no longer running, so the lock is held by a process it left behind. ` +
    `Find that process with \`lsof ${file}\`, stop it, then run ${command} again.`
  );
}

export async function takeOsLock(file: string, command: string, holder: string): Promise<OsLock | string> {
  const helper = spawn('perl', ['-e', HELPER, file], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  helper.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
  const answer = await new Promise<string>((done) => {
    let out = '';
    helper.stdout.on('data', (d: Buffer) => {
      out += d.toString();
      if (out.includes('\n')) done(out.trim());
    });
    helper.once('error', (error: NodeJS.ErrnoException) => done(error.code === 'ENOENT' ? 'no perl' : error.message));
    helper.once('close', () => done(out.trim()));
  });
  if (answer === 'no perl') {
    return `perl is not on PATH, and it is how ${command} takes its lock. Install perl, then run ${command} again.`;
  }
  if (answer === 'held') return describeHolder(file, command);
  if (answer !== 'locked') {
    helper.kill();
    return `Could not take the lock at ${file}: ${stderr.trim() || answer || 'the lock helper exited'}. ${command} was not started.`;
  }
  const note = `${file}.holder`;
  await fs.writeFile(note, `holder: ${holder}\npid: ${process.pid}\nsince: ${new Date().toISOString()}\n`);
  return {
    async release() {
      await fs.rm(note, { force: true });
      const exited = helper.exitCode === null ? once(helper, 'close') : Promise.resolve();
      helper.stdin.end();
      await exited;
    },
  };
}
