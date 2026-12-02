// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount } from '@vue/test-utils';
import { ref, readonly } from 'vue';
import Toast from './Toast.vue';

const mockDismiss = vi.fn();

const mockToasts = ref([
  { id: 1, message: 'It worked', type: 'success', duration: 2000 },
  { id: 2, message: 'Heads up', type: 'info', duration: 2000 },
  { id: 3, message: 'Warning!', type: 'warning', duration: 3000 },
  { id: 4, message: 'Something failed', type: 'error', duration: 4000 },
]);

vi.mock('../composables/useToast', () => ({
  useToast: () => ({
    toasts: readonly(mockToasts),
    dismiss: mockDismiss,
  }),
}));

beforeEach(() => {
  mockDismiss.mockReset();
});

function allToastEls(): Element[] {
  // Toast teleports to body, so query the document, not the wrapper.
  return Array.from(document.querySelectorAll('.toast'));
}

function toastWithText(text: string): Element | undefined {
  return allToastEls().find(el => el.textContent?.includes(text));
}

describe('Toast a11y — role mapping', () => {
  let wrapper: ReturnType<typeof mount>;

  beforeEach(() => {
    wrapper = mount(Toast, { attachTo: document.body });
  });

  afterEach(() => {
    wrapper.unmount();
  });

  it('renders success toast with role="status"', () => {
    const el = toastWithText('It worked');
    expect(el).toBeDefined();
    expect(el!.getAttribute('role')).toBe('status');
  });

  it('renders info toast with role="status"', () => {
    const el = toastWithText('Heads up');
    expect(el).toBeDefined();
    expect(el!.getAttribute('role')).toBe('status');
  });

  it('renders warning toast with role="status"', () => {
    const el = toastWithText('Warning!');
    expect(el).toBeDefined();
    expect(el!.getAttribute('role')).toBe('status');
  });

  it('renders error toast with role="alert"', () => {
    const el = toastWithText('Something failed');
    expect(el).toBeDefined();
    expect(el!.getAttribute('role')).toBe('alert');
  });
});

describe('Toast a11y — dismiss button', () => {
  let wrapper: ReturnType<typeof mount>;

  beforeEach(() => {
    wrapper = mount(Toast, { attachTo: document.body });
  });

  afterEach(() => {
    wrapper.unmount();
  });

  it('renders a button[aria-label="Dismiss"] per toast', () => {
    const dismissButtons = document.querySelectorAll('button[aria-label="Dismiss"]');
    expect(dismissButtons.length).toBe(4);
  });

  it('calls dismiss(id) when the dismiss button is clicked', async () => {
    const firstToast = toastWithText('It worked')!;
    const dismissBtn = firstToast.querySelector('button[aria-label="Dismiss"]') as HTMLButtonElement;
    expect(dismissBtn).not.toBeNull();
    dismissBtn.click();
    expect(mockDismiss).toHaveBeenCalledWith(1);
  });

  it('does NOT call dismiss when clicking the toast body (only the dismiss button dismisses)', async () => {
    const toasts = allToastEls();
    expect(toasts.length).toBeGreaterThan(0);
    (toasts[0] as HTMLElement).click();
    expect(mockDismiss).not.toHaveBeenCalled();
  });
});
