import { nextTick, ref, type Ref, type InjectionKey, inject } from 'vue';
import { devWarn } from '../../utils/dev.js';

/**
 * Return type for the announcer composable.
 */
export interface UseAnnouncerReturn {
  /**
   * Announce a message to screen readers via GameShell's live regions.
   * Polite by default; pass `{ assertive: true }` for urgent/interrupting announcements.
   *
   * Repeated identical messages are clear-then-set so screen readers re-announce
   * the duplicate. Collisions with GameShell's own announcements are last-write-wins.
   */
  announce: (message: string, options?: { assertive?: boolean }) => void;
}

/**
 * Options for creating an announcer instance.
 */
export interface CreateAnnouncerOptions {
  /** GameShell's existing polite live-region ref (aria-live="polite"). */
  politeMessage: Ref<string>;
  /** GameShell's existing assertive live-region ref (aria-live="assertive" / role="alert"). */
  assertiveMessage: Ref<string>;
}

/**
 * Injection key for the announcer.
 */
export const ANNOUNCER_KEY: InjectionKey<UseAnnouncerReturn> = Symbol('announcer');

/**
 * Create an announcer instance.
 *
 * Call this in a root component (e.g., GameShell) and provide it to descendants,
 * passing GameShell's EXISTING live-region refs.
 *
 * @param options Configuration options
 * @returns Announcer controller
 */
export function createAnnouncer(options: CreateAnnouncerOptions): UseAnnouncerReturn {
  const { politeMessage, assertiveMessage } = options;

  function announce(message: string, announceOptions?: { assertive?: boolean }): void {
    const target = announceOptions?.assertive ? assertiveMessage : politeMessage;

    // Clear-then-set on every call so screen readers re-announce duplicate messages.
    target.value = '';
    void nextTick().then(() => {
      target.value = message;
    });
  }

  return { announce };
}

export interface LiveRegion {
  polite: Ref<string>;
  assertive: Ref<string>;
}

export function createLiveRegion(): { liveRegion: LiveRegion; announcer: UseAnnouncerReturn } {
  const liveRegion = { polite: ref(''), assertive: ref('') };
  const announcer = createAnnouncer({
    politeMessage: liveRegion.polite,
    assertiveMessage: liveRegion.assertive,
  });
  return { liveRegion, announcer };
}

/**
 * Use the announcer from an ancestor component (custom UI or AutoUI).
 *
 * Never returns undefined: when called outside a GameShell-provided tree,
 * returns a no-op announcer and warns once (dev mode only).
 */
export function useAnnouncer(): UseAnnouncerReturn {
  const instance = inject(ANNOUNCER_KEY, undefined);
  if (instance) return instance;

  devWarn(
    'useAnnouncer-no-provider',
    'useAnnouncer() was called with no ancestor GameShell or WorldShell providing an announcer. ' +
      'announce() calls will be no-ops. This composable only works inside a component ' +
      'tree rendered by GameShell or WorldShell (custom UI or AutoUI descendants).'
  );
  return { announce: () => {} };
}
