import { onScopeDispose, shallowRef } from 'vue';

// A seat the theme colours not at all takes the accent's resolved colour, so the token's ink is chosen against what it shows.
export function useSeatColors(): (seat: number) => string {
  const changes = shallowRef(0);
  const changed = () => {
    changes.value += 1;
  };
  const root = document.documentElement;
  // The host's theme lands on the root's style, its scheme on data-theme, and a game's stylesheet in the head.
  const observer = new MutationObserver(changed);
  observer.observe(root, { attributes: true, attributeFilter: ['style', 'data-theme'] });
  observer.observe(document.head, { childList: true, subtree: true, characterData: true });
  const scheme = window.matchMedia('(prefers-color-scheme: light)');
  scheme.addEventListener('change', changed);
  onScopeDispose(() => {
    observer.disconnect();
    scheme.removeEventListener('change', changed);
  });
  return (seat) => {
    void changes.value;
    const style = getComputedStyle(root);
    return style.getPropertyValue(`--bsg-seat-${seat}`).trim() || style.getPropertyValue('--bsg-accent').trim();
  };
}
