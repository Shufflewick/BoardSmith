import { followTouch } from './follow-touch.js';

export interface TouchActionButtonOptions {
  /** The word on the button, such as `'Push'`. */
  label: string;
  /** Called when the button is pressed (`true`) and when the press is released or cancelled (`false`). */
  onChange?(pressed: boolean): void;
}

export interface TouchActionButton {
  /** The control. Put it over the game's view, a canvas included, and place and size it with its style. */
  readonly element: HTMLElement;
  /** Whether the button is pressed now. */
  readonly pressed: boolean;
  /**
   * Read once for each input sample, such as from `startRealtime`'s `readInput`: whether the button is pressed now
   * or was tapped and let go since the last read, so a tap shorter than a step still counts once.
   */
  read(): boolean;
  /**
   * Draw the button as pressed or not from now on, in place of its own touch, which it still reports through
   * `onChange` and `read()`. For a page whose input comes from more than this button, such as a real-time
   * game's controls, so the button shows what the page holds.
   */
  show(pressed: boolean): void;
  /** Release any press and take the control off the page. */
  destroy(): void;
}

const SIZE = 88;

/**
 * A touch button for a game's action, labelled by the game. It follows the one touch that starts on it, so another
 * finger can hold the D-pad, and releases when that touch lifts or is cancelled, the page goes into the background,
 * or the control leaves the page. The game decides what a press does and whether holding repeats it.
 */
export function createTouchActionButton(options: TouchActionButtonOptions): TouchActionButton {
  const element = document.createElement('div');
  element.className = 'bs-touch-action-button';
  element.textContent = options.label;
  Object.assign(element.style, {
    width: `${SIZE}px`,
    height: `${SIZE}px`,
    boxSizing: 'border-box',
    borderRadius: '50%',
    border: '2px solid var(--bs-action-stroke, rgba(0, 0, 0, 0.45))',
    color: 'var(--bs-action-text, rgba(0, 0, 0, 0.8))',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    font: 'bold 18px sans-serif',
  });

  let pressed = false;
  let tapped = false;
  let shown: boolean | undefined;

  function press(value: boolean): void {
    if (value === pressed) return;
    pressed = value;
    if (value) tapped = true;
    paint();
    options.onChange?.(value);
  }

  function paint(): void {
    element.style.background = (shown ?? pressed)
      ? 'var(--bs-action-held, rgba(255, 255, 255, 0.85))'
      : 'var(--bs-action-fill, rgba(255, 255, 255, 0.35))';
  }

  const touch = followTouch(element, {
    touch: () => press(true),
    end(lifted) {
      // A touch that ended other than by lifting leaves no tap, even for a read from onChange.
      if (!lifted) tapped = false;
      press(false);
    },
  });
  paint();

  return {
    element,
    get pressed() {
      touch.onPage();
      return pressed;
    },
    read() {
      touch.onPage();
      const value = pressed || tapped;
      tapped = false;
      return value;
    },
    show(value) {
      shown = value;
      paint();
    },
    destroy: touch.destroy,
  };
}
