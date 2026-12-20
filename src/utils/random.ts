// ChaCha20 keyed by SHA-256 of the whole seed, so a seed's draws cannot be recovered by searching a small state space (#483).

import { chacha20Block } from './chacha20.js';
import { sha256 } from './sha256.js';

/**
 * A seeded generator's whole state, as `getState` writes it:
 * `chacha20:<key as 64 hex digits>:<keystream position in words, hex>`.
 * Opaque to callers: store it, compare it with `===`, hand it to `setState`.
 * Two states `getState` wrote are equal exactly when the generators will draw
 * the same sequence, and every draw changes it.
 */
export type RandomState = string;

const STATE_PATTERN = /^chacha20:([0-9a-f]{64}):([0-9a-f]{1,14})$/;

const POSITION_LIMIT = Number.MAX_SAFE_INTEGER;
const BLOCK_WORDS = 16;
const BLOCK_LIMIT = Math.floor(POSITION_LIMIT / BLOCK_WORDS);

// Two big-endian bytes per UTF-16 code unit, so distinct seeds never share key bytes.
function seedBytes(seed: string): Uint8Array {
  const bytes = new Uint8Array(seed.length * 2);
  for (let i = 0; i < seed.length; i += 1) {
    const unit = seed.charCodeAt(i);
    bytes[i * 2] = unit >>> 8;
    bytes[i * 2 + 1] = unit & 0xff;
  }
  return bytes;
}

function keyWords(keyBytes: Uint8Array): Uint32Array {
  const view = new DataView(keyBytes.buffer, keyBytes.byteOffset, 32);
  return Uint32Array.from({ length: 8 }, (_, i) => view.getUint32(i * 4, true));
}

function keyHex(key: Uint32Array): string {
  const bytes = new Uint8Array(32);
  const view = new DataView(bytes.buffer);
  key.forEach((word, i) => view.setUint32(i * 4, word, true));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function describeRefusedState(state: unknown): string {
  if (state === undefined) {
    return (
      'Cannot restore random state: the snapshot or checkpoint carries no random state, so the game ' +
      'cannot continue from where it was saved. Restore only a snapshot the engine wrote.'
    );
  }
  if (typeof state === 'number') {
    return (
      'Cannot restore random state: it is a number, which is the generator BoardSmith used before ' +
      '#483. A game saved before that change cannot be continued on this engine; start a new game.'
    );
  }
  return (
    'Cannot restore random state: it is not one this engine wrote (expected ' +
    '"chacha20:<64 hex digits>:<position>", got ' +
    (typeof state === 'string' ? `a ${state.length}-character string` : `a ${typeof state}`) +
    '). Restore only a state taken from getState() or getRandomState().'
  );
}

// ChaCha20 keyed by SHA-256 of the seed's UTF-16 code units, so a seed draws the same sequence in Node, browsers and Workers.
export class SeededRandom {
  #key: Uint32Array;
  #keyHex: string;
  #nextBlock = 0;
  #index = BLOCK_WORDS;
  #skip = 0;
  readonly #buffer = new Uint32Array(BLOCK_WORDS);
  readonly #input = new Uint32Array(4);

  constructor(seed: string) {
    if (typeof seed !== 'string') {
      throw new TypeError(
        `A random seed must be a string, but this one is a ${seed === null ? 'null' : typeof seed}. ` +
          'Pass the seed as a string (for a number, String(n)) so every character of it shapes the sequence.',
      );
    }
    this.#key = keyWords(sha256(seedBytes(seed)));
    this.#keyHex = keyHex(this.#key);
  }

  #refill(): void {
    const block = this.#nextBlock;
    if (block >= BLOCK_LIMIT) {
      throw new Error('This random generator has drawn its whole stream (2^53 words); start a new seed.');
    }
    this.#input[0] = block % 2 ** 32;
    this.#input[1] = Math.floor(block / 2 ** 32);
    chacha20Block(this.#key, this.#input, this.#buffer);
    this.#nextBlock = block + 1;
    this.#index = this.#skip;
    this.#skip = 0;
  }

  #nextWord(): number {
    if (this.#index === BLOCK_WORDS) this.#refill();
    return this.#buffer[this.#index++]!;
  }

  next(): number {
    const index = this.#index;
    if (index <= BLOCK_WORDS - 2) {
      this.#index = index + 2;
      return ((this.#buffer[index]! >>> 5) * 67108864 + (this.#buffer[index + 1]! >>> 6)) / 9007199254740992;
    }
    const high = this.#nextWord() >>> 5;
    const low = this.#nextWord() >>> 6;
    return (high * 67108864 + low) / 9007199254740992;
  }

  #position(): number {
    return this.#index === BLOCK_WORDS
      ? this.#nextBlock * BLOCK_WORDS + this.#skip
      : (this.#nextBlock - 1) * BLOCK_WORDS + this.#index;
  }

  // Any SeededRandom given this by setState draws exactly what this one will next.
  getState(): RandomState {
    return `chacha20:${this.#keyHex}:${this.#position().toString(16)}`;
  }

  // Refuses a state this engine did not write, an old numeric one included, and leaves the generator as it was.
  setState(state: RandomState): void {
    const match = typeof state === 'string' ? STATE_PATTERN.exec(state) : null;
    const position = match === null ? NaN : parseInt(match[2]!, 16);
    if (match === null || !(position < POSITION_LIMIT)) {
      throw new Error(describeRefusedState(state));
    }
    const stateKey = match[1]!;
    if (stateKey !== this.#keyHex) {
      const keyBytes = new Uint8Array(32);
      for (let i = 0; i < 32; i += 1) keyBytes[i] = parseInt(stateKey.slice(i * 2, i * 2 + 2), 16);
      this.#key = keyWords(keyBytes);
      this.#keyHex = stateKey;
    }
    this.#nextBlock = Math.floor(position / BLOCK_WORDS);
    this.#skip = position % BLOCK_WORDS;
    this.#index = BLOCK_WORDS;
  }

  nextInt(max: number): number {
    if (!Number.isInteger(max) || max < 1) {
      throw new Error(`nextInt: max must be a whole number of at least 1, got ${max}.`);
    }
    return Math.floor(this.next() * max);
  }

  pick<T>(array: readonly T[]): T {
    if (array.length === 0) {
      throw new Error('Cannot pick from empty array');
    }
    return array[this.nextInt(array.length)]!;
  }

  shuffle<T>(array: readonly T[]): T[] {
    const result = [...array];
    for (let i = result.length - 1; i > 0; i--) {
      const j = this.nextInt(i + 1);
      [result[i], result[j]] = [result[j]!, result[i]!];
    }
    return result;
  }
}
