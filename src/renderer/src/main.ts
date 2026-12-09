import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import { migrateLegacySettings } from './lib/legacy-settings'
import './styles.css'

migrateLegacySettings()
createApp(App).use(createPinia()).mount('#app')
