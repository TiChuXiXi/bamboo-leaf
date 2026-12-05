// Mount the window-local Vue and Pinia instances for the bundled Tauri renderer.
import { createPinia } from 'pinia'
import { createApp } from 'vue'
import App from './App.vue'
import './styles.css'
import { installListWheel } from './list-wheel'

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

// Keep wheel movement within its nearest scrollable region and animate repeated input as one movement.
const wheelTargets = new WeakMap<HTMLElement, { x: number; y: number; time: number }>()

/** Animates wheel input on the nearest scrollable region. The event is cancelled only when handled. */
function smoothWheel(event: WheelEvent): void {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey) return
  const target = event.target
  if (!(target instanceof Element) || target.closest('.tab-scroll-shell, input[type="number"], input[type="range"], select')) return
  const horizontal = event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)
  const raw = horizontal ? (event.deltaX || event.deltaY) : event.deltaY
  if (!raw) return

  for (let element: Element | null = target; element; element = element.parentElement) {
    if (!(element instanceof HTMLElement)) continue
    const style = getComputedStyle(element)
    const overflow = horizontal ? style.overflowX : style.overflowY
    const limit = horizontal ? element.scrollWidth - element.clientWidth : element.scrollHeight - element.clientHeight
    if (!/^(auto|scroll|overlay)$/.test(overflow) || limit <= 1) continue
    const now = performance.now()
    const previous = wheelTargets.get(element)
    const position = horizontal ? element.scrollLeft : element.scrollTop
    const start = previous && now - previous.time < 250 ? (horizontal ? previous.x : previous.y) : position
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? (horizontal ? element.clientWidth : element.clientHeight) : 1
    const end = Math.max(0, Math.min(limit, start + raw * unit))
    if (end === start) continue
    event.preventDefault()
    wheelTargets.set(element, { x: horizontal ? end : element.scrollLeft, y: horizontal ? element.scrollTop : end, time: now })
    // Honor the system's reduced-motion preference while retaining the same scroll destination.
    const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
    element.scrollTo(horizontal ? { left: end, behavior } : { top: end, behavior })
    return
  }
}

installListWheel()
window.addEventListener('wheel', smoothWheel, { passive: false })
createApp(App).use(createPinia()).mount('#app')
