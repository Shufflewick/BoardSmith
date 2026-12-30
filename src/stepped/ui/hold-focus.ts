import { onBeforeUnmount, onMounted, type Ref } from 'vue';

// A redraw can drop or move the control the keyboard was on, which leaves focus on the page; it goes back to that control, else to the first of these controls there is, else to the root. A pointer, or focus taken elsewhere, lets it go.
export function holdFocus(rootEl: Readonly<Ref<HTMLElement | null>>, controls: readonly string[]): void {
  let pointed = false;
  let held: HTMLElement | null = null;
  const point = () => { pointed = true; };
  const typed = () => { pointed = false; };
  const follow = (event: FocusEvent) => {
    held = !pointed && rootEl.value?.contains(event.target as Node) ? (event.target as HTMLElement) : null;
  };
  const restore = () => {
    const root = rootEl.value;
    const at = document.activeElement;
    if (root === null || held === null || (at !== document.body && at !== root)) return;
    const first = controls.map((control) => root.querySelector<HTMLElement>(control)).find((found) => found !== null);
    const target = held !== root && root.contains(held) ? held : first ?? root;
    target.focus();
  };
  const redrawn = new MutationObserver(restore);
  onMounted(() => {
    document.addEventListener('pointerdown', point, true);
    document.addEventListener('keydown', typed, true);
    document.addEventListener('focusin', follow, true);
    redrawn.observe(rootEl.value!, { childList: true, subtree: true });
  });
  onBeforeUnmount(() => {
    document.removeEventListener('pointerdown', point, true);
    document.removeEventListener('keydown', typed, true);
    document.removeEventListener('focusin', follow, true);
    redrawn.disconnect();
  });
}

// A held Enter repeats a button's click, which would now land on each next pick in turn.
export const once = (event: KeyboardEvent): void => {
  if (event.repeat) event.preventDefault();
};
