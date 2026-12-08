import { createApp } from 'vue';
import { game } from 'virtual:boardsmith-realtime-lobby-config';
import { applyTheme } from '../../ui/theme.js';
import RealtimeLobby from './RealtimeLobby.vue';

applyTheme();
createApp(RealtimeLobby, { game }).mount('#app');
