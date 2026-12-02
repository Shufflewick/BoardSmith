// Ids are the counter through a keyed cipher, so no id a seat sees counts elements hidden from it (#447).

import { secureRandomHex } from '../../utils/secure-random.js';
import { sha256 } from '../../utils/sha256.js';

export const ELEMENT_ID_SPACE = 2 ** 32;

export const WORLD_ELEMENT_ID_SPACE = 2 ** 48;

/** Turns the creation counter into the id the element is known by. */
export interface ElementIds {
  /** The id for creation-counter value `cursor`. Never the same for two cursors. */
  mint(cursor: number): number;
  /** Seat `seat`'s placeholder for `token`, an id-space value: negative, and never the same for two tokens (#715). */
  placeholder(seat: number, token: number): number;
  /** The token behind `placeholder` for seat `seat`, or undefined when no token makes that number. */
  tokenOf(seat: number, placeholder: number): number | undefined;
}

/**
 * A world's ids, which can also be read back to the counter (#482).
 *
 * A world's allocation stamp and its construction floor are counter values,
 * and a world adopts ids that were minted by an earlier process, so it has to
 * ask which counter value a stored id came from.
 */
export interface WorldElementIds extends ElementIds {
  /** The counter value `id` was minted from. The inverse of `mint`. */
  cursorOf(id: number): number;
}

export interface SpeckShape {
  readonly wordBits: number;
  readonly rounds: number;
  readonly alpha: number;
  readonly beta: number;
}

export const SPECK_32_64: SpeckShape = { wordBits: 16, rounds: 22, alpha: 7, beta: 2 };

export const SPECK_48_96: SpeckShape = { wordBits: 24, rounds: 23, alpha: 8, beta: 3 };

export interface SpeckCipher {
  encrypt(block: number): number;
  decrypt(block: number): number;
}

// Words are at most 24 bits, so every shift and rotation stays inside JavaScript's 32-bit bit operators.
export function speck(shape: SpeckShape, key: readonly [number, number, number, number]): SpeckCipher {
  const { wordBits, rounds, alpha, beta } = shape;
  const wordSpace = 2 ** wordBits;
  const mask = wordSpace - 1;
  const rotateRight = (word: number, by: number): number =>
    ((word >>> by) | (word << (wordBits - by))) & mask;
  const rotateLeft = (word: number, by: number): number =>
    ((word << by) | (word >>> (wordBits - by))) & mask;

  const roundKeys: number[] = [key[0]];
  const l = [key[1], key[2], key[3]];
  for (let i = 0; i < rounds - 1; i += 1) {
    const next = ((roundKeys[i]! + rotateRight(l[i]!, alpha)) & mask) ^ i;
    l.push(next);
    roundKeys.push(rotateLeft(roundKeys[i]!, beta) ^ next);
  }

  return {
    encrypt(block) {
      let x = Math.floor(block / wordSpace);
      let y = block % wordSpace;
      for (let i = 0; i < rounds; i += 1) {
        x = ((rotateRight(x, alpha) + y) & mask) ^ roundKeys[i]!;
        y = rotateLeft(y, beta) ^ x;
      }
      return x * wordSpace + y;
    },
    decrypt(block) {
      let x = Math.floor(block / wordSpace);
      let y = block % wordSpace;
      for (let i = rounds - 1; i >= 0; i -= 1) {
        y = rotateRight(y ^ x, beta);
        x = rotateLeft(((x ^ roundKeys[i]!) - y) & mask, alpha);
      }
      return x * wordSpace + y;
    },
  };
}

function seatPlaceholders(shape: SpeckShape, key: string, space: number): Pick<ElementIds, 'placeholder' | 'tokenOf'> {
  const ciphers = new Map<number, SpeckCipher>();
  const cipherFor = (seat: number): SpeckCipher => {
    let cipher = ciphers.get(seat);
    if (cipher === undefined) {
      const digest = sha256(new TextEncoder().encode(`boardsmith placeholder ids ${key} ${seat}`));
      const bytes = shape.wordBits / 8;
      const word = (i: number) => digest.slice(i * bytes, (i + 1) * bytes).reduce((value, byte) => value * 256 + byte, 0);
      cipher = speck(shape, [word(0), word(1), word(2), word(3)]);
      ciphers.set(seat, cipher);
    }
    return cipher;
  };
  return {
    placeholder: (seat, token) => -1 - cipherFor(seat).encrypt(token),
    tokenOf(seat, placeholder) {
      const block = -1 - placeholder;
      return Number.isInteger(block) && block >= 0 && block < space ? cipherFor(seat).decrypt(block) : undefined;
    },
  };
}

const ELEMENT_ID_KEY_PATTERN = /^[0-9a-f]{16}$/;

const WORLD_ELEMENT_ID_KEY_PATTERN = /^[0-9a-f]{24}$/;

// No fallback: a key from a predictable source would decode every id.
export function mintElementIdKey(): string {
  return secureRandomHex(
    8,
    "mint a game's element id key",
    'pass GameOptions.elementIdKey from a secure random source',
  );
}

/**
 * A fresh WORLD element id key, for a host to mint ONCE, when it creates a
 * world, and store with that world for as long as the world lives (#482).
 *
 * The engine never calls this for a world on its own: a key minted on a wake
 * instead of read back from storage would turn every stored id into a number
 * nothing can read. Keep it as secret as the world's stored partitions, and
 * never send it to a client: whoever holds it can read every id a seat sees
 * back into the count of elements created anywhere in the world.
 */
export function mintWorldElementIdKey(): string {
  return secureRandomHex(
    12,
    "mint a world's element id key",
    "mint the world's key on a runtime that has one and store it with the world",
  );
}

function keyWords(key: string): [number, number, number, number] {
  const digits = key.length / 4;
  const word = (i: number) => parseInt(key.slice(i * digits, (i + 1) * digits), 16);
  return [word(3), word(2), word(1), word(0)];
}

// Never echo the key: a near miss is the host's real secret with one slip in it.
function keyShapeProblem(key: unknown, digits: number): string {
  if (typeof key !== 'string') return `it is a ${key === null ? 'null' : typeof key}, not a string`;
  if (key.length !== digits) return `it is ${key.length} characters long`;
  if (/[A-F]/.test(key) && /^[0-9a-fA-F]+$/.test(key)) return 'it has uppercase hex digits';
  return 'it has characters that are not hex digits';
}

function refuseCursor(cursor: number, space: number, what: 'game' | 'world'): never {
  if (Number.isInteger(cursor) && cursor >= space) {
    throw new Error(
      `This ${what} has created ${space.toLocaleString('en-US')} elements, which is every ` +
        `element id this ${what} can mint, so it cannot create another. A ${what} that creates and ` +
        `removes elements in a loop should move or reuse existing elements instead.`,
    );
  }
  throw new Error(
    `The element id counter stands at ${String(cursor)}, which is not a whole number from 0: the ` +
      `${what}'s saved state is damaged. Restore it from state written by this engine.`,
  );
}

export function opaqueElementIds(key: string): ElementIds {
  if (!ELEMENT_ID_KEY_PATTERN.test(key)) {
    throw new Error(
      `GameOptions.elementIdKey must be 16 hexadecimal digits (64 bits, lowercase), and the key ` +
        `this game was given is not: ${keyShapeProblem(key, 16)}. Leave it out to have the engine ` +
        `mint one, or pass the key a snapshot of this game recorded in its gameOptions.`,
    );
  }
  const cipher = speck(SPECK_32_64, keyWords(key));
  return {
    mint(cursor) {
      if (!(Number.isInteger(cursor) && cursor >= 0 && cursor < ELEMENT_ID_SPACE)) {
        refuseCursor(cursor, ELEMENT_ID_SPACE, 'game');
      }
      return cipher.encrypt(cursor);
    },
    ...seatPlaceholders(SPECK_32_64, key, ELEMENT_ID_SPACE),
  };
}

export function worldElementIds(key: string): WorldElementIds {
  if (!WORLD_ELEMENT_ID_KEY_PATTERN.test(key)) {
    throw new Error(
      `A world's element id key must be 24 hexadecimal digits (96 bits, lowercase), and the key ` +
        `this world was given is not: ${keyShapeProblem(key, 24)}. Mint one with ` +
        `\`mintWorldElementIdKey()\` when the world is created, store it with the world, and pass ` +
        `that same key on every wake.`,
    );
  }
  const cipher = speck(SPECK_48_96, keyWords(key));
  return {
    mint(cursor) {
      if (!(Number.isInteger(cursor) && cursor >= 0 && cursor < WORLD_ELEMENT_ID_SPACE)) {
        refuseCursor(cursor, WORLD_ELEMENT_ID_SPACE, 'world');
      }
      return cipher.encrypt(cursor);
    },
    ...seatPlaceholders(SPECK_48_96, key, WORLD_ELEMENT_ID_SPACE),
    cursorOf(id) {
      if (!(Number.isInteger(id) && id >= 0 && id < WORLD_ELEMENT_ID_SPACE)) {
        throw new Error(
          `${String(id)} is not an element id this world could have minted: a world's ids are ` +
            `whole numbers from 0 to 2^48 - 1. The stored bytes holding it are damaged.`,
        );
      }
      return cipher.decrypt(id);
    },
  };
}
