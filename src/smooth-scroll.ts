// Animate wheel input across real WebView viewports, including virtual trees and code editors.
type Axis = 'scrollLeft' | 'scrollTop'
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
const responseMs = 24
const restDistance = 2

interface Motion {
  target: number
  position: number
  direction: number
  frame: number
  time: number
}

const motions: Record<Axis, WeakMap<HTMLElement, Motion>> = {
  scrollLeft: new WeakMap(),
  scrollTop: new WeakMap(),
}

/** Advances the viewport on the given axis at the frame time. Updates its position and releases or schedules the next frame. */
function advance(element: HTMLElement, axis: Axis, motion: Motion, time: number): void {
  if (!element.isConnected || Math.abs(element[axis] - motion.position) > 1) {
    // A keyboard action, thumb drag or editor navigation owns the new position.
    motions[axis].delete(element)
    return
  }
  const elapsed = Math.max(1, time - motion.time)
  const remaining = motion.target - motion.position
  const distance = Math.abs(remaining) * (1 - Math.exp(-elapsed / responseMs))
  const step = motion.direction * Math.max(1, distance)
  element[axis] = Math.abs(remaining) <= restDistance ? motion.target : motion.position + step
  const position = element[axis]
  if (position === motion.target || position === motion.position) {
    // WebView2 rounds positions and may clamp them when the content shrinks.
    motions[axis].delete(element)
    return
  }
  motion.position = position
  motion.time = time
  motion.frame = requestAnimationFrame(next => advance(element, axis, motion, next))
}

/** Accumulates the wheel delta on one axis. Returns whether this viewport owns the input, and updates its animation or position. */
function move(element: HTMLElement, axis: Axis, delta: number, limits: [number, number]): boolean {
  const position = element[axis]
  const previous = motions[axis].get(element)
  const direction = Math.sign(delta)
  const reuse = previous && direction === previous.direction && Math.abs(position - previous.position) <= 1
  const start = reuse ? previous.target : position
  const target = Math.round(Math.max(limits[0], Math.min(limits[1], start + delta)))
  if (reuse && !reducedMotion.matches) {
    previous.target = target
    return true
  }
  if (previous) {
    cancelAnimationFrame(previous.frame)
    motions[axis].delete(element)
  }
  if (target === position) return false
  if (reducedMotion.matches) {
    element[axis] = target
    return true
  }
  // Apply a small leading step on input so the first paint shows movement even between animation frames.
  const distance = Math.abs(target - position)
  const leadingStep = Math.min(distance, 24, Math.max(1, Math.round(distance * 0.16)))
  element[axis] = position + direction * leadingStep
  if (element[axis] !== target) {
    const motion: Motion = { target, position: element[axis], direction, frame: 0, time: performance.now() }
    motions[axis].set(element, motion)
    motion.frame = requestAnimationFrame(time => advance(element, axis, motion, time))
  }
  return true
}

/** Walks the event path from the nearest viewport. Returns whether the axis moved or reached a contained boundary. */
function scrollAxis(path: EventTarget[], axis: Axis, raw: number, mode: number): boolean {
  if (!raw) return false
  const horizontal = axis === 'scrollLeft'
  for (const element of path) {
    if (!(element instanceof HTMLElement)) continue
    const viewportSize = horizontal ? element.clientWidth : element.clientHeight
    const extent = (horizontal ? element.scrollWidth : element.scrollHeight) - viewportSize
    if (extent < 1) continue
    const style = getComputedStyle(element)
    const overflow = horizontal ? style.overflowX : style.overflowY
    if (!/^(auto|scroll|overlay)$/.test(overflow)) continue
    const unit = mode === WheelEvent.DOM_DELTA_LINE ? 16 : mode === WheelEvent.DOM_DELTA_PAGE ? viewportSize : 1
    const limits: [number, number] = horizontal && style.direction === 'rtl' ? [-extent, 0] : [0, extent]
    if (move(element, axis, raw * unit, limits)) return true
    // A nested viewport may deliberately keep wheel input from scrolling the surrounding panel.
    const boundary = horizontal ? style.overscrollBehaviorX : style.overscrollBehaviorY
    if (boundary === 'contain' || boundary === 'none') return true
  }
  return false
}

/** Routes one wheel event to its scrollable ancestors. Cancels native and component movement only when handled. */
function handleWheel(event: WheelEvent): void {
  if (!event.cancelable || event.defaultPrevented || event.ctrlKey || event.metaKey) return
  const target = event.target
  if (!(target instanceof Element) || target.closest('input[type="number"], input[type="range"], select')) return
  const path = event.composedPath()
  // Naive UI renders its draggable scrollbar as a sibling of the scrolling viewport.
  const rail = target.closest('[data-scrollbar-rail]')
  const viewport = rail?.parentElement?.querySelector(':scope > .n-scrollbar-container, :scope > .v-vl')
  if (viewport) path.unshift(viewport)
  // The code map is beside the text scroller. Route its wheel input to that same viewport.
  const linkedId = target.closest<HTMLElement>('[data-wheel-viewport]')?.dataset.wheelViewport
  const linkedViewport = linkedId && document.getElementById(linkedId)
  if (linkedViewport) path.unshift(linkedViewport)
  const tabTrack = target.closest<HTMLElement>('[data-wheel-horizontal]')
  const horizontalOnly = event.shiftKey || (tabTrack && tabTrack.scrollWidth > tabTrack.clientWidth)
  const left = horizontalOnly ? event.deltaX || event.deltaY : event.deltaX
  const horizontal = scrollAxis(path, 'scrollLeft', left, event.deltaMode)
  const vertical = !horizontalOnly && scrollAxis(path, 'scrollTop', event.deltaY, event.deltaMode)
  if (horizontal || vertical) {
    event.preventDefault()
    event.stopPropagation()
  }
}

/** Installs capture-phase wheel handling for this WebView. Has no return value. */
export function installSmoothScroll(): void {
  window.addEventListener('wheel', handleWheel, { capture: true, passive: false })
}
