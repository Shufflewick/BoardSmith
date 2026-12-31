import { createInterface } from 'node:readline';

export type Ask = (question: string) => Promise<string>;

const askAtTerminal: Ask = (question) =>
  new Promise((answered, stopped) => {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    let answer = '';
    terminal.once('SIGINT', () => terminal.close());
    terminal.once('close', () => {
      if (answer === '') stopped(new Error('Stopped. Nothing was made public.'));
      else answered(answer);
    });
    terminal.question(question, (line) => {
      answer = line.trim();
      terminal.close();
    });
  });

// Undefined where nobody can answer, such as in a script or an agent's shell.
export const askOwner = (): Ask | undefined => (process.stdin.isTTY && process.stdout.isTTY ? askAtTerminal : undefined);

export function requireSame(command: string, name: string, named: string | undefined): void {
  if (named !== undefined && named !== name) {
    throw new Error(`Nothing was made public. The command names ${named}, but this checkout would make ${name} public. If that is what the owner said yes to in chat, run \`${command} ${name}\`. If not, ask them first.`);
  }
}

// Stops a mistake, such as a yes to one version releasing the next. It is no lock against someone who has the login.
export async function requireYes(command: string, name: string, named: string | undefined, ask: Ask | undefined): Promise<void> {
  requireSame(command, name, named);
  if (ask !== undefined) {
    if (!/^y(es)?$/i.test(await ask(`Make ${name} public? (yes or no) `))) throw new Error('Stopped. Nothing was made public.');
  } else if (named === undefined) {
    throw new Error(`Nothing was made public. \`${command}\` makes ${name} public, which BoardSmith's owner decides each time. An agent asks them in chat whether to make ${name} public, and only after their yes runs \`${command} ${name}\`.`);
  }
}
