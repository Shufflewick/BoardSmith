// Several owners (a focus trap, the phone drawer) can make one element inert, so the attribute stays until the last lets go (#2036).
const holders = new Map<HTMLElement, number>();

/** Make `el` inert until the returned release is called. An `inert` someone else set by hand is left to them. */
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
