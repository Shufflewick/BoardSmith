import type { RawData } from 'ws';

type SocketMessage = { type: string; [key: string]: unknown };

// The dev server does not check a socket's origin (#719), so a frame can be anything and both hosts drop what this rejects (#879).
export function parseSocketMessage(raw: RawData): SocketMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString());
  } catch {
    return null;
  }
  return typeof parsed === 'object' && parsed !== null && typeof (parsed as { type?: unknown }).type === 'string'
    ? (parsed as SocketMessage)
    : null;
}
