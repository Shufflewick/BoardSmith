// Declared in the NodeJS namespace so these merge with @types/node when present and stand alone in games without it.

declare namespace NodeJS {
  interface Process {
    env: Record<string, string | undefined>;
  }
}
declare var process: NodeJS.Process;
declare function setImmediate(callback: (...args: any[]) => void, ...args: any[]): any;
