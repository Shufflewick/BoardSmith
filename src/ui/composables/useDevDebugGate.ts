import { ref, type Ref } from 'vue';
import type { DevHostMessage, Unchecked } from '../tableProtocol.js';

export interface DevDebugGate {
  available: Ref<boolean>;
  handleMessage(data: Unchecked<Extract<DevHostMessage, { type: 'dev-debug-available' }>>): boolean;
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
