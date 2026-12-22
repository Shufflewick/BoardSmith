import { onScopeDispose, shallowRef } from 'vue';

// Undefined for a seat the theme colours not at all, so the token falls back to the accent.
export function useSeatColors(): (seat: number) => string | undefined {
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
    const colour = getComputedStyle(root).getPropertyValue(`--bsg-seat-${seat}`).trim();
    return colour === '' ? undefined : colour;
  };
}
