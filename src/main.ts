// Mount the window-local Vue and Pinia instances for the bundled Tauri renderer.
import { createPinia } from 'pinia'
import { createApp } from 'vue'
import App from './App.vue'
import './styles.css'

createApp(App).use(createPinia()).mount('#app')
