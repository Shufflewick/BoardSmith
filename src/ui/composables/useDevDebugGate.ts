import { ref, type Ref } from 'vue';

export interface DevDebugGate {
  available: Ref<boolean>;
  handleMessage(data: { type?: unknown; available?: unknown }): boolean;
}

export function useDevDebugGate(expanded: Ref<boolean>): DevDebugGate {
  const available = ref(false);
  return {
    available,
    handleMessage(data) {
      if (data.type === 'dev-debug-available') {
        available.value = data.available === true;
        if (!available.value) expanded.value = false;
        return true;
      }
      if (data.type === 'dev-debug-toggle') {
        if (available.value) expanded.value = !expanded.value;
        return true;
      }
      return false;
    },
  };
}
