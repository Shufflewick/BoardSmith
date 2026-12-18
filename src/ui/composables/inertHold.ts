// Several owners (a focus trap, the phone drawer) can make one element inert, so the attribute stays until the last lets go (#2036).
const holders = new Map<HTMLElement, number>();

// An inert set by hand, outside any holder, is left to whoever set it.
export function holdInert(el: HTMLElement): () => void {
  const held = holders.get(el);
  if (held === undefined && el.hasAttribute('inert')) return () => {};
  holders.set(el, (held ?? 0) + 1);
  el.setAttribute('inert', '');
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = holders.get(el)! - 1;
    if (left > 0) {
      holders.set(el, left);
      return;
    }
    holders.delete(el);
    el.removeAttribute('inert');
  };
}
