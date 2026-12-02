// Hand-rolled base64: this runs in Node, browsers and Workers, and the usual btoa bridge overflows on large arrays.

// Always little-endian, so a snapshot is byte-identical whichever host wrote it.
type TypedArrayCodec = {
  readonly bytesPerElement: number;
  readonly allocate: (length: number) => ArrayBufferView & { length: number };
  readonly write: (view: DataView, offset: number, source: ArrayBufferView, index: number) => void;
  readonly read: (view: DataView, offset: number, target: ArrayBufferView, index: number) => void;
};

const CODECS: Readonly<Record<string, TypedArrayCodec>> = {
  Int8Array: {
    bytesPerElement: 1,
    allocate: (n) => new Int8Array(n),
    write: (v, o, s, i) => v.setInt8(o, (s as Int8Array)[i]),
    read: (v, o, t, i) => { (t as Int8Array)[i] = v.getInt8(o); },
  },
  Uint8Array: {
    bytesPerElement: 1,
    allocate: (n) => new Uint8Array(n),
    write: (v, o, s, i) => v.setUint8(o, (s as Uint8Array)[i]),
    read: (v, o, t, i) => { (t as Uint8Array)[i] = v.getUint8(o); },
  },
  Uint8ClampedArray: {
    bytesPerElement: 1,
    allocate: (n) => new Uint8ClampedArray(n),
    write: (v, o, s, i) => v.setUint8(o, (s as Uint8ClampedArray)[i]),
    read: (v, o, t, i) => { (t as Uint8ClampedArray)[i] = v.getUint8(o); },
  },
  Int16Array: {
    bytesPerElement: 2,
    allocate: (n) => new Int16Array(n),
    write: (v, o, s, i) => v.setInt16(o, (s as Int16Array)[i], true),
    read: (v, o, t, i) => { (t as Int16Array)[i] = v.getInt16(o, true); },
  },
  Uint16Array: {
    bytesPerElement: 2,
    allocate: (n) => new Uint16Array(n),
    write: (v, o, s, i) => v.setUint16(o, (s as Uint16Array)[i], true),
    read: (v, o, t, i) => { (t as Uint16Array)[i] = v.getUint16(o, true); },
  },
  Int32Array: {
    bytesPerElement: 4,
    allocate: (n) => new Int32Array(n),
    write: (v, o, s, i) => v.setInt32(o, (s as Int32Array)[i], true),
    read: (v, o, t, i) => { (t as Int32Array)[i] = v.getInt32(o, true); },
  },
  Uint32Array: {
    bytesPerElement: 4,
    allocate: (n) => new Uint32Array(n),
    write: (v, o, s, i) => v.setUint32(o, (s as Uint32Array)[i], true),
    read: (v, o, t, i) => { (t as Uint32Array)[i] = v.getUint32(o, true); },
  },
  Float32Array: {
    bytesPerElement: 4,
    allocate: (n) => new Float32Array(n),
    write: (v, o, s, i) => v.setFloat32(o, (s as Float32Array)[i], true),
    read: (v, o, t, i) => { (t as Float32Array)[i] = v.getFloat32(o, true); },
  },
  Float64Array: {
    bytesPerElement: 8,
    allocate: (n) => new Float64Array(n),
    write: (v, o, s, i) => v.setFloat64(o, (s as Float64Array)[i], true),
    read: (v, o, t, i) => { (t as Float64Array)[i] = v.getFloat64(o, true); },
  },
  BigInt64Array: {
    bytesPerElement: 8,
    allocate: (n) => new BigInt64Array(n),
    write: (v, o, s, i) => v.setBigInt64(o, (s as BigInt64Array)[i], true),
    read: (v, o, t, i) => { (t as BigInt64Array)[i] = v.getBigInt64(o, true); },
  },
  BigUint64Array: {
    bytesPerElement: 8,
    allocate: (n) => new BigUint64Array(n),
    write: (v, o, s, i) => v.setBigUint64(o, (s as BigUint64Array)[i], true),
    read: (v, o, t, i) => { (t as BigUint64Array)[i] = v.getBigUint64(o, true); },
  },
};

export const TYPED_ARRAY_MARKER = '__typedArray';

export type SerializedTypedArray = {
  [TYPED_ARRAY_MARKER]: string;
  data: string;
};

const SUPPORTED_TYPED_ARRAYS: readonly string[] = Object.keys(CODECS);

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const BASE64_VALUES: Int8Array = (() => {
  const table = new Int8Array(128).fill(-1);
  for (let i = 0; i < BASE64_ALPHABET.length; i++) {
    table[BASE64_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const chunk = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      BASE64_ALPHABET[(chunk >> 18) & 63] +
      BASE64_ALPHABET[(chunk >> 12) & 63] +
      BASE64_ALPHABET[(chunk >> 6) & 63] +
      BASE64_ALPHABET[chunk & 63];
  }
  const remaining = bytes.length - i;
  if (remaining === 1) {
    const chunk = bytes[i] << 16;
    out += BASE64_ALPHABET[(chunk >> 18) & 63] + BASE64_ALPHABET[(chunk >> 12) & 63] + '==';
  } else if (remaining === 2) {
    const chunk = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out +=
      BASE64_ALPHABET[(chunk >> 18) & 63] +
      BASE64_ALPHABET[(chunk >> 12) & 63] +
      BASE64_ALPHABET[(chunk >> 6) & 63] +
      '=';
  }
  return out;
}

function base64ToBytes(text: string, describe: () => string): Uint8Array {
  if (text.length % 4 !== 0) {
    throw new Error(`${describe()}: base64 payload length ${text.length} is not a multiple of 4.`);
  }
  let padding = 0;
  if (text.endsWith('==')) padding = 2;
  else if (text.endsWith('=')) padding = 1;

  const bytes = new Uint8Array((text.length / 4) * 3 - padding);
  let out = 0;
  for (let i = 0; i < text.length; i += 4) {
    let chunk = 0;
    for (let j = 0; j < 4; j++) {
      const code = text.charCodeAt(i + j);
      const value = code < 128 ? BASE64_VALUES[code] : -1;
      if (value < 0) {
        const isPadding = code === 61 && i + 4 === text.length && j >= 4 - padding;
        if (!isPadding) {
          throw new Error(`${describe()}: base64 payload contains an invalid character at index ${i + j}.`);
        }
      }
      chunk = (chunk << 6) | (value < 0 ? 0 : value);
    }
    bytes[out++] = (chunk >> 16) & 255;
    if (out < bytes.length) bytes[out++] = (chunk >> 8) & 255;
    if (out < bytes.length) bytes[out++] = chunk & 255;
  }
  return bytes;
}

export function isEncodableTypedArray(value: object): boolean {
  return ArrayBuffer.isView(value) && Object.hasOwn(CODECS, value.constructor.name);
}

export function encodeTypedArray(value: ArrayBufferView, path: string): SerializedTypedArray {
  const typeName = value.constructor.name;
  const codec = CODECS[typeName];
  if (!codec) {
    throw new Error(
      `Cannot serialize ${typeName} at property '${path}': it is not one of the supported typed arrays ` +
        `(${SUPPORTED_TYPED_ARRAYS.join(', ')}).`
    );
  }

  const length = value.byteLength / codec.bytesPerElement;
  const bytes = new Uint8Array(length * codec.bytesPerElement);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < length; i++) {
    codec.write(view, i * codec.bytesPerElement, value, i);
  }

  return { [TYPED_ARRAY_MARKER]: typeName, data: bytesToBase64(bytes) };
}

export function decodeTypedArray(value: SerializedTypedArray): ArrayBufferView {
  const typeName = value.__typedArray;
  const describe = () => `Cannot deserialize typed array '${typeName}'`;
  const codec = CODECS[typeName];
  if (!codec) {
    throw new Error(
      `${describe()}: unknown typed-array type. The snapshot was written by an engine that supports types this ` +
        `one does not (supported: ${SUPPORTED_TYPED_ARRAYS.join(', ')}).`
    );
  }
  if (typeof value.data !== 'string') {
    throw new Error(`${describe()}: expected a base64 string payload, got ${typeof value.data}.`);
  }

  const bytes = base64ToBytes(value.data, describe);
  if (bytes.length % codec.bytesPerElement !== 0) {
    throw new Error(
      `${describe()}: payload is ${bytes.length} bytes, not a whole number of ${codec.bytesPerElement}-byte elements.`
    );
  }

  const target = codec.allocate(bytes.length / codec.bytesPerElement);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < target.length; i++) {
    codec.read(view, i * codec.bytesPerElement, target, i);
  }
  return target;
}
