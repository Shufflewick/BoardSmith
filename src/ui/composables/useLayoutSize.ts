import { computed, onScopeDispose, readonly, ref, type Ref } from 'vue';
import { BREAKPOINTS } from '../theme.js';

/** The viewport's size tier. */
export type FormFactor = 'compact' | 'medium' | 'wide';
/** The viewport's shape: portrait when it is at least as tall as it is wide. */
export type Orientation = 'portrait' | 'landscape';

export interface LayoutSize {
  formFactor: Readonly<Ref<FormFactor>>;
  orientation: Readonly<Ref<Orientation>>;
  isCompact: Readonly<Ref<boolean>>;
}

export function useLayoutSize(): LayoutSize {
  const formFactor = ref<FormFactor>('wide');
  const orientation = ref<Orientation>('landscape');
  const layout = {
    formFactor: readonly(formFactor),
    orientation: readonly(orientation),
    isCompact: computed(() => formFactor.value === 'compact'),
  };
  // jsdom ships no matchMedia; every browser does.
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return layout;

  const compact = window.matchMedia(`(width < ${BREAKPOINTS.compact}px)`);
  const medium = window.matchMedia(`(width < ${BREAKPOINTS.medium}px)`);
  const portrait = window.matchMedia('(orientation: portrait)');
  const read = (): void => {
    formFactor.value = compact.matches ? 'compact' : medium.matches ? 'medium' : 'wide';
    orientation.value = portrait.matches ? 'portrait' : 'landscape';
  };
  read();
  for (const query of [compact, medium, portrait]) query.addEventListener('change', read);
  onScopeDispose(() => {
    for (const query of [compact, medium, portrait]) query.removeEventListener('change', read);
  });
  return layout;
}
