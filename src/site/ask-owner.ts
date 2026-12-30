import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

export type Ask = (question: string, options?: { hidden?: boolean }) => Promise<string>;

export function requireOwner(command: string): void {
  if (process.stdin.isTTY && process.stdout.isTTY) return;
  throw new Error(`\`${command}\` makes something public, so BoardSmith's owner runs it at a terminal and answers it. A script or an agent cannot: give the owner this command to run.`);
}

export const askOwner: Ask = (question, { hidden = false } = {}) =>
  new Promise((answered, stopped) => {
    // readline writes each key back to its output, so a hidden answer gets one that writes nothing.
    const output = hidden ? new Writable({ write: (_chunk, _encoding, done) => done() }) : process.stdout;
    const terminal = createInterface({ input: process.stdin, output, terminal: true });
    // Asked only now that the terminal has stopped showing what is typed, so a quick paste stays hidden too.
    process.stdout.write(question);
    let answer: string | undefined;
    terminal.once('SIGINT', () => terminal.close());
    terminal.once('line', (line) => {
      answer = line.trim();
      terminal.close();
    });
    terminal.once('close', () => {
      if (hidden) process.stdout.write('\n');
      if (answer === undefined) stopped(new Error('Stopped. Nothing was made public.'));
      else answered(answer);
    });
  });

export async function askForKeyPart(ask: Ask, ...question: Parameters<Ask>): Promise<string> {
  const answer = await ask(...question);
  if (answer === '') throw new Error('Part of the key was left empty. Nothing was made public.');
  return answer;
}
