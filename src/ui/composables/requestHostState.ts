import type { InjectionKey } from 'vue';

export const REQUEST_HOST_STATE_KEY: InjectionKey<() => void> = Symbol('boardsmith:request-host-state');
