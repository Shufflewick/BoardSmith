import { createApp } from 'vue';
import { config } from 'virtual:boardsmith-realtime-host-config';
import { applyTheme } from '../../ui/theme.js';
import RealtimeDevHost from './RealtimeDevHost.js';

applyTheme();
createApp(RealtimeDevHost, config).mount('#app');
