import { customRef, effectScope, watchEffect, type Ref } from 'vue';
import { definePlayerPreferences } from '../player-preferences.js';

// Read lazily: jsdom has window but no matchMedia, so a read at import made boardsmith/ui unimportable in tests.
let reducedMotionInitialized = false;
let reducedMotionExplicitlySet = false;
let reducedMotionValue = false;

function ensureReducedMotionInitialized(trigger: () => void): void {
  if (reducedMotionInitialized) return;
  reducedMotionInitialized = true;
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
  const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (!reducedMotionExplicitlySet) {
    reducedMotionValue = mql.matches;
  }
  mql.addEventListener('change', (e) => {
    reducedMotionValue = e.matches;
    trigger();
  });
}

const declarations = {
  reduceMotion: { label: 'Reduce motion', description: 'Always on when your device asks for less motion.', default: false },
} as const;
let motionPreferences: ReturnType<typeof definePlayerPreferences<typeof declarations>> | undefined;
let playerChoice: Ref<boolean> | undefined;

export function reduceMotionPreference() {
  motionPreferences ??= definePlayerPreferences('boardsmith', declarations);
  return motionPreferences;
}

export const prefersReducedMotion = customRef<boolean>((track, trigger) => ({
  get() {
    ensureReducedMotionInitialized(trigger);
    track();
    playerChoice ??= reduceMotionPreference().use('reduceMotion');
    return reducedMotionValue || playerChoice.value;
  },
  set(value: boolean) {
    reducedMotionExplicitlySet = true;
    reducedMotionValue = value;
    trigger();
  },
}));

let classSynced = false;

export function syncReducedMotionClass(): void {
  if (classSynced) return;
  classSynced = true;
  // Transitions get 0s, not .01ms: transition-property is all, so any duration transitions every change and holds the old value (#1711).
  const halt = document.createElement('style');
  halt.id = 'bs-reduce-motion';
  halt.textContent = `.bs-reduce-motion *, .bs-reduce-motion *::before, .bs-reduce-motion *::after {
  animation-duration: .01ms !important;
  animation-iteration-count: 1 !important;
  transition-duration: 0s !important;
  transition-delay: 0s !important;
}`;
  document.head.appendChild(halt);
  const root = document.documentElement;
  effectScope(true).run(() => watchEffect(() => root.classList.toggle('bs-reduce-motion', prefersReducedMotion.value)));
}
