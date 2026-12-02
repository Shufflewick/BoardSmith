import { createApp } from 'vue';
import WorldDevHost from './WorldDevHost.vue';
import { worldDevConfig } from 'virtual:boardsmith-world-dev-config';

createApp(WorldDevHost, { config: worldDevConfig }).mount('#app');
