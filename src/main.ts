// Mount the window-local Vue and Pinia instances for the bundled Tauri renderer.
import { createPinia } from 'pinia'
import { createApp } from 'vue'
import App from './App.vue'
import './styles.css'
import { installSmoothScroll } from './smooth-scroll'

// Cancel the WebView's fallback menu, including on teleported controls. The event still reaches application handlers.
window.addEventListener('contextmenu', (event) => event.preventDefault())

// Suppress browser title popups while preserving the attributes used by the application's logic.
let hoveredElement: Element | null = null
let hoveredTitle: string | null = null
const titleObserver = new MutationObserver(() => {
  if (!hoveredElement || hoveredElement.getAttribute('title') === '') return
  hoveredTitle = hoveredElement.getAttribute('title')
  hoveredElement.setAttribute('title', '')
})

/** Restores the previous element's title after the pointer leaves. Has no return value. */
function restoreHoveredTitle(): void {
  titleObserver.disconnect()
  if (hoveredElement && hoveredElement.getAttribute('title') === '') {
    if (hoveredTitle === null) hoveredElement.removeAttribute('title')
    else hoveredElement.setAttribute('title', hoveredTitle)
  }
  hoveredElement = null
  hoveredTitle = null
}

/** Prevents inherited native title tooltips for the pointed element without removing stored titles. */
function suppressHoveredTitle(event: PointerEvent): void {
  restoreHoveredTitle()
  if (!(event.target instanceof Element)) return
  hoveredElement = event.target
  hoveredTitle = hoveredElement.getAttribute('title')
  // An empty title also prevents a parent element's title from becoming a browser tooltip.
  hoveredElement.setAttribute('title', '')
  titleObserver.observe(hoveredElement, { attributes: true, attributeFilter: ['title'] })
}

window.addEventListener('pointerover', suppressHoveredTitle, true)
window.addEventListener('pointerout', restoreHoveredTitle, true)

installSmoothScroll()
createApp(App).use(createPinia()).mount('#app')
