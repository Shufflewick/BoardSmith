// A click inside the game iframe reaches this page only as its window blurring, so blur closes the menu.
import { nextTick, onMounted, onUnmounted, watch, type Ref } from 'vue';
import { handleEscape } from '../../ui/utils/escape.js';

export function useMenuDismiss(
  open: Ref<boolean>,
  container: Ref<HTMLElement | null>,
  trigger: Ref<HTMLElement | null>,
): (into?: Ref<HTMLElement | null>) => void {
  function close(): void {
    open.value = false;
  }
  let focusAfterChoice: Ref<HTMLElement | null> | null = null;
  function placeFocus(): void {
    const target = focusAfterChoice?.value;
    if (!target) return;
    focusAfterChoice = null;
    if (document.activeElement === null || document.activeElement === document.body) target.focus();
  }
  watch(trigger, placeFocus, { flush: 'post' });
  function onKeydown(event: KeyboardEvent): void {
    if (!open.value) return;
    handleEscape(event, () => {
      close();
      trigger.value?.focus();
    });
  }
  function onClick(event: MouseEvent): void {
    if (open.value && !container.value?.contains(event.target as Node)) close();
  }

  onMounted(() => {
    document.addEventListener('keydown', onKeydown);
    document.addEventListener('click', onClick);
    window.addEventListener('blur', close);
  });
  onUnmounted(() => {
    document.removeEventListener('keydown', onKeydown);
    document.removeEventListener('click', onClick);
    window.removeEventListener('blur', close);
  });

  return (into) => {
    close();
    focusAfterChoice = into ?? trigger;
    void nextTick(placeFocus);
  };
}
