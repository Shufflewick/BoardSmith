import type { ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';

export function collectOutput(child: ChildProcess): () => string {
  let output = '';
  // setEncoding on the stream, not per-chunk toString, so a character split across chunks is not garbled.
  child.stdout?.setEncoding('utf-8').on('data', (chunk: string) => (output += chunk));
  child.stderr?.setEncoding('utf-8').on('data', (chunk: string) => (output += chunk));
  return () => output;
}

export function logLines(stream: Readable, log: (line: string) => void): void {
  createInterface({ input: stream, crlfDelay: Infinity }).on('line', (line) => line && log(line));
}
