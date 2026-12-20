// npm is npm.cmd on Windows, and Node starts a .cmd only through a shell; elsewhere npm runs directly.
export function npmCommand(args: string[]): { command: string; args: string[]; shell: boolean } {
  if (process.platform !== 'win32') return { command: 'npm', args, shell: false };
  const unsafe = args.find((arg) => !/^[\w.=-]+$/.test(arg));
  if (unsafe !== undefined) throw new Error(`npm ${args.join(' ')}: "${unsafe}" would need quoting for cmd.exe, which boardsmith does not do.`);
  // One string, since Node warns when a shell is handed separate arguments it does not quote.
  return { command: ['npm', ...args].join(' '), args: [], shell: true };
}
