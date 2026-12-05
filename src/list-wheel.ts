// Smooth vertical wheel input for the workbench's file, branch and commit lists.
// Naive UI's virtual trees scroll on the inner vueuc viewport, while the other lists own their scroller.
const listSelector = '.project-tree .v-vl, .branch-picker-tree .v-vl, .git-groups, .history-refs, .history-scroll, .history-detail-files'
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

const motions = new WeakMap<HTMLElement, Motion>()

/** Advances a list toward its accumulated destination, then releases its frame and state. */
function advance(list: HTMLElement, motion: Motion, time: number): void {
  if (!list.isConnected || Math.abs(list.scrollTop - motion.position) > 1) {
    // Keyboard scrolling, a dragged scrollbar or a list reset takes precedence.
    motions.delete(list)
    return
  }
  const elapsed = motion.time ? Math.max(1, time - motion.time) : 1000 / 60
  const remaining = motion.target - motion.position
  const distance = Math.abs(remaining) * (1 - Math.exp(-elapsed / responseMs))
  const step = motion.direction * Math.max(1, distance)
  list.scrollTop = Math.abs(remaining) <= restDistance ? motion.target : motion.position + step
  const position = list.scrollTop
  if (position === motion.target || position === motion.position) {
    // Scroll positions are rounded by WebView2 and can also be clamped by a shrinking list.
    motions.delete(list)
    return
  }
  motion.position = position
  motion.time = time
  motion.frame = requestAnimationFrame(next => advance(list, motion, next))
}

/** Captures handled vertical input before the tree can apply its own immediate wheel step. */
function scrollList(event: WheelEvent): void {
  if (event.defaultPrevented || !event.cancelable || event.ctrlKey || event.metaKey || event.shiftKey ||
      !event.deltaY || Math.abs(event.deltaX) >= Math.abs(event.deltaY) || !(event.target instanceof Element)) return
  const list = event.target.closest<HTMLElement>(listSelector)
  if (!list || event.target.closest('input[type="number"], input[type="range"], select, textarea')) return

  const position = list.scrollTop
  const limit = list.scrollHeight - list.clientHeight
  if (limit <= 1) return
  const previous = motions.get(list)
  const direction = Math.sign(event.deltaY)
  const reuse = previous && Math.abs(position - previous.position) <= 1 && direction === previous.direction
  const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
    : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? list.clientHeight : 1
  // A changed direction starts at the visible position, discarding unused motion in the old direction.
  const start = reuse ? previous.target : position
  const target = Math.round(Math.max(0, Math.min(limit, start + event.deltaY * unit)))
  event.preventDefault()
  event.stopPropagation()
  if (reducedMotion.matches || !reuse) {
    if (previous) cancelAnimationFrame(previous.frame)
    motions.delete(list)
  }
  if (reducedMotion.matches) {
    list.scrollTop = target
  } else if (reuse) {
    previous.target = target
  } else if (target !== position) {
    const motion: Motion = { target, position, direction, frame: 0, time: 0 }
    motions.set(list, motion)
    motion.frame = requestAnimationFrame(time => advance(list, motion, time))
  }
}

/** Registers capture-phase wheel handling for virtual and native workbench lists. */
export function installListWheel(): void {
  window.addEventListener('wheel', scrollList, { capture: true, passive: false })
}
