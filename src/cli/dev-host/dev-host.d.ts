declare module 'virtual:boardsmith-dev-config' {
  import type { DevHostConfig } from './config-types.js';
  export const devConfig: DevHostConfig;
}

declare module 'virtual:boardsmith-world-dev-config' {
  import type { WorldDevConfig } from './world-config-types.js';
  export const worldDevConfig: WorldDevConfig;
}
declare module 'virtual:boardsmith-realtime-host-config' {
  export const config: { readonly game: string; readonly lobby: boolean };
}
