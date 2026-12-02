import { createApp } from 'vue';
import DevHost from './DevHost.vue';
import { devConfig } from 'virtual:boardsmith-dev-config';

createApp(DevHost, { config: devConfig }).mount('#app');
