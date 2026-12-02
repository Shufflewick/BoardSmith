export interface PopoverPosition {
  top: number;
  left: number;
  caretSide: 'top' | 'bottom' | null;
  caretLeft: number;
  maxHeight: number;
}

export type TooTall = 'scroll-beside' | 'cover-trigger';

const FLIP_THRESHOLD = 16;

const EDGE_MARGIN = 8;

const OFFSET = 4;

const CARET_INSET = 12;

// Pass rendered sizes, not guesses: a guessed height lets a tall popover run off-screen, a narrow width strands it from its trigger.
export function computePopoverPosition(
  triggerRect: DOMRect,
  height: number,
  width: number,
  tooTall: TooTall,
): PopoverPosition {
  const roomBelow = window.innerHeight - FLIP_THRESHOLD - triggerRect.bottom - OFFSET;
  const roomAbove = triggerRect.top - OFFSET - EDGE_MARGIN;
  const below = height <= roomBelow || (height > roomAbove && roomBelow >= roomAbove);
  let maxHeight = below ? roomBelow : roomAbove;
  let top = below ? triggerRect.bottom + OFFSET : triggerRect.top - OFFSET - Math.min(height, maxHeight);
  let caretSide: PopoverPosition['caretSide'] = below ? 'top' : 'bottom';
  if (tooTall === 'cover-trigger' && height > maxHeight) {
    maxHeight = window.innerHeight - FLIP_THRESHOLD - EDGE_MARGIN;
    top = below ? window.innerHeight - FLIP_THRESHOLD - Math.min(height, maxHeight) : EDGE_MARGIN;
    caretSide = null;
  }

  const left = Math.max(EDGE_MARGIN, Math.min(triggerRect.left, window.innerWidth - width - EDGE_MARGIN));

  const triggerMidX = triggerRect.left + triggerRect.width / 2;
  const caretLeft = Math.min(width - CARET_INSET, Math.max(CARET_INSET, triggerMidX - left));

  return { top, left, caretSide, caretLeft, maxHeight };
}
