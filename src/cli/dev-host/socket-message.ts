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

const PAGE_TEXT_MAX = 200;

// Escapes C1 characters too, since JSON.stringify passes the 8-bit CSI U+009B through to the terminal.
export function pageText(text: string): string {
  const shown = text
    .slice(0, PAGE_TEXT_MAX)
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const cut = text.length - PAGE_TEXT_MAX;
  return cut > 0 ? `${shown}... (${cut} more characters)` : shown;
}
