import { onUnmounted, watch, type Ref } from 'vue';
import { TABLE_HOST_SOURCE, type TableHostMessageOf } from '../../ui/tableProtocol.js';

// A frame cannot read its own safe areas: env(safe-area-inset-*) in an iframe is 0 in Chrome and the parent's in Safari.
export function useFrameSafeArea(
  frame: Ref<HTMLIFrameElement | null>,
  post: (message: TableHostMessageOf<'safe_area'>) => void,
): () => void {
  const probe = document.createElement('div');
  probe.className = 'bsg-safe-area-probe';
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText = 'position: fixed; visibility: hidden; pointer-events: none; '
    + 'padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);';
  document.body.append(probe);

  let sent = '';
  function send(always: boolean): void {
    const el = frame.value;
    if (!el) return;
    const page = getComputedStyle(probe);
    const box = el.getBoundingClientRect();
    const over = (inset: string, gap: number) => Math.max(0, parseFloat(inset) - gap);
    const insets = {
      top: over(page.paddingTop, box.top),
      right: over(page.paddingRight, window.innerWidth - box.right),
      bottom: over(page.paddingBottom, window.innerHeight - box.bottom),
      left: over(page.paddingLeft, box.left),
    };
    const key = JSON.stringify(insets);
    if (!always && key === sent) return;
    sent = key;
    post({ source: TABLE_HOST_SOURCE, type: 'safe_area', ...insets });
  }

  const observer = new ResizeObserver(() => send(false));
  watch(frame, (el, previous) => {
    if (previous) observer.unobserve(previous);
    if (el) observer.observe(el);
  }, { immediate: true });
  onUnmounted(() => {
    observer.disconnect();
    probe.remove();
  });
  return () => send(true);
}
