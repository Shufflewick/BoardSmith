import type { VueWrapper } from '@vue/test-utils';
import Toast from './Toast.vue';
import DisabledReasonTooltip from './helpers/DisabledReasonTooltip.vue';

export function countPageSingletons(wrapper: VueWrapper): { toast: number; tooltip: number } {
  return {
    toast: wrapper.findAllComponents(Toast).length,
    tooltip: wrapper.findAllComponents(DisabledReasonTooltip).length,
  };
}

export function unresolvedComponents(warnings: string[]): string[] {
  return warnings.filter((w) => w.includes('Failed to resolve component'));
}
