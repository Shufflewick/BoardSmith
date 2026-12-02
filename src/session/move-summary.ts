export const DEST_KEYS = ['to', 'destination', 'target', 'square', 'cell', 'position'] as const;

export function describeMoveDestination(args: Record<string, unknown>): string | null {
  for (const key of DEST_KEYS) {
    const v = args[key];
    if (v && typeof v === 'object') {
      const o = v as { fromNotation?: unknown; toNotation?: unknown; isCapture?: unknown };
      if (typeof o.toNotation === 'string') {
        const arrow =
          typeof o.fromNotation === 'string'
            ? `${o.fromNotation} → ${o.toNotation}`
            : o.toNotation;
        return `${arrow}${o.isCapture === true ? ' (capture)' : ''}`;
      }
    } else if (typeof v === 'string') {
      return v;
    }
    // Numeric ids are skipped: they are not readable and could leak a hidden card's identity.
  }
  return null;
}

export function describeMoveForNarration(
  player: number,
  action: string,
  args: Record<string, unknown>,
): string {
  const dest = describeMoveDestination(args);
  return dest ? `Player ${player}: ${action} ${dest}` : `Player ${player}: ${action}`;
}

export function describeMoveForHint(args: Record<string, unknown>): string {
  const dest = describeMoveDestination(args);
  return dest ? `Suggested: ${dest}` : 'Suggested move';
}
