// Render a source thumbnail and an interactive viewport for an existing CodeMirror editor.
import { syntaxTree } from '@codemirror/language'
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { highlightTree, tagHighlighter, tags } from '@lezer/highlight'
import type { EditorState } from '@codemirror/state'

type ChangesFor = (state: EditorState) => readonly { fromB: number; toB: number }[]

const rowPitch = 4
const padding = 4
const textInset = 8
const maxTextLength = 96
const maximumPaintedRows = 320
const gripSlop = 5
const syntaxColors = tagHighlighter([
  { tag: [tags.keyword, tags.modifier], class: 'keyword' },
  { tag: tags.comment, class: 'comment' },
  { tag: [tags.string, tags.regexp], class: 'string' },
  { tag: [tags.number, tags.atom, tags.bool], class: 'number' },
  { tag: [tags.typeName, tags.className], class: 'type' },
  { tag: tags.function(tags.variableName), class: 'function' },
])
let viewportId = 0

/** Restricts a coordinate to its document or viewport bounds. */
function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value))
}

class CodeOverview {
  private readonly rail = document.createElement('div')
  private readonly canvas = document.createElement('canvas')
  private readonly viewport = document.createElement('div')
  private readonly cursor = document.createElement('div')
  private readonly scroller: HTMLElement
  private readonly assignedScrollerId: boolean
  private readonly events = new AbortController()
  private readonly resize = new ResizeObserver(() => this.schedule())
  private readonly theme = new MutationObserver(() => this.invalidateSource())
  private frame = 0
  private sourceDirty = true
  private lineScale = 0
  private viewportTop = 0
  private viewportBottom = 0
  private drag: { pointer: number; offset: number } | undefined

  /** Mounts the map beside view and connects it to the editor or shared Diff scroller. */
  constructor(private readonly view: EditorView, private readonly changesFor: ChangesFor) {
    this.scroller = view.dom.closest<HTMLElement>('.cm-mergeView') ?? view.scrollDOM
    this.assignedScrollerId = !this.scroller.id
    if (this.assignedScrollerId) this.scroller.id = 'code-overview-scroll-' + (++viewportId)
    this.rail.className = 'code-overview-rail'
    this.rail.setAttribute('role', 'scrollbar')
    this.rail.setAttribute('aria-label', '代码地图')
    this.rail.setAttribute('aria-orientation', 'vertical')
    this.rail.setAttribute('aria-controls', this.scroller.id)
    this.rail.dataset.wheelViewport = this.scroller.id
    this.canvas.className = 'code-overview'
    this.viewport.className = 'code-overview-viewport'
    this.cursor.className = 'code-overview-cursor'
    for (const element of [this.canvas, this.viewport, this.cursor]) {
      element.setAttribute('aria-hidden', 'true')
      this.rail.append(element)
    }
    view.dom.append(this.rail)
    const { signal } = this.events
    this.scroller.addEventListener('scroll', () => this.schedule(), { passive: true, signal })
    this.rail.addEventListener('pointerdown', event => this.startDrag(event), { signal })
    this.rail.addEventListener('pointermove', event => this.moveDrag(event), { signal })
    this.rail.addEventListener('lostpointercapture', () => { this.drag = undefined }, { signal })
    this.rail.addEventListener('keydown', event => this.moveByKey(event), { signal })
    // The rail observes its responsive visibility. The scroller supplies the actual visible bounds.
    this.resize.observe(this.rail)
    this.resize.observe(this.scroller)
    for (const node of [view.dom.closest('.workbench'), view.dom.closest('.document, .git-diff')]) {
      if (node) this.theme.observe(node, { attributes: true, attributeFilter: ['style', 'class'] })
    }
    this.schedule()
  }

  /** Reflects document, syntax and geometry updates without rebuilding the bitmap on caret movement. */
  update(update: ViewUpdate): void {
    if (update.docChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) this.invalidateSource()
    else if (update.viewportChanged || update.selectionSet || update.geometryChanged) this.schedule()
  }

  /** Releases the map, its listeners, and any viewport ID it supplied. */
  destroy(): void {
    cancelAnimationFrame(this.frame)
    this.events.abort()
    this.resize.disconnect()
    this.theme.disconnect()
    if (this.assignedScrollerId && this.scroller.id === this.rail.dataset.wheelViewport) this.scroller.removeAttribute('id')
    this.rail.remove()
  }

  /** Marks the source bitmap stale for a document, syntax or theme update. */
  private invalidateSource(): void {
    this.sourceDirty = true
    this.schedule()
  }

  /** Coalesces scroll, layout and editor updates into a single repaint per frame. */
  private schedule(): void {
    if (this.frame) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      this.paint()
    })
  }

  /** Converts an actual document height to a fractional source-line index using CodeMirror's height map. */
  private sourceLineAt(height: number): number {
    const { doc } = this.view.state
    const block = this.view.lineBlockAtHeight(height)
    const from = doc.lineAt(block.from).number - 1
    const to = doc.lineAt(block.to).number
    const fraction = clamp((height - block.top) / Math.max(1, block.height), 0, 1)
    return from + (to - from) * fraction
  }

  /** Aligns the map to the clipped viewport and moves its visible range and caret indicators. */
  private paint(): void {
    const width = this.rail.clientWidth
    if (!width) return
    const editorBounds = this.view.dom.getBoundingClientRect()
    const textBounds = this.view.scrollDOM.getBoundingClientRect()
    const scrollBounds = this.scroller.getBoundingClientRect()
    const scale = this.view.scaleY
    const top = Math.max(textBounds.top, scrollBounds.top)
    // Client height excludes any horizontal scrollbar from the visible text range.
    const bottom = Math.min(textBounds.top + this.view.scrollDOM.clientHeight * scale,
      scrollBounds.top + this.scroller.clientHeight * scale)
    const height = (bottom - top) / scale
    if (height <= 2 * padding) return

    const { state, documentTop } = this.view
    const lines = state.doc.lines
    const start = this.sourceLineAt(top - documentTop)
    const end = this.sourceLineAt(bottom - documentTop)
    const lineScale = Math.min(rowPitch, (height - 2 * padding) / lines)
    if (lineScale !== this.lineScale) this.sourceDirty = true
    this.lineScale = lineScale
    this.viewportTop = start * lineScale
    this.viewportBottom = end * lineScale

    this.rail.style.top = (top - editorBounds.top) / scale + 'px'
    this.rail.style.height = height + 'px'
    this.viewport.style.top = (this.viewportTop + padding) + 'px'
    this.viewport.style.height = Math.max(1, this.viewportBottom - this.viewportTop) + 'px'
    this.cursor.hidden = state.readOnly
    const active = state.doc.lineAt(state.selection.main.head).number
    this.cursor.style.top = (padding + (active - 0.5) * lineScale) + 'px'

    const scrollable = this.scroller.scrollHeight > this.scroller.clientHeight
    this.rail.tabIndex = scrollable ? 0 : -1
    this.rail.setAttribute('aria-disabled', String(!scrollable))
    this.rail.setAttribute('aria-valuemin', '1')
    this.rail.setAttribute('aria-valuemax', String(lines))
    this.rail.setAttribute('aria-valuenow', String(Math.min(lines, Math.floor(start) + 1)))
    this.rail.setAttribute('aria-valuetext', '可见第 ' + (Math.min(lines, Math.floor(start) + 1)) + ' 至 ' + Math.max(1, Math.ceil(end)) + ' 行')

    const dpi = Math.min(3, (window.devicePixelRatio || 1) * scale)
    const pixelWidth = Math.round(width * dpi)
    const pixelHeight = Math.round(height * dpi)
    if (!this.sourceDirty && this.canvas.width === pixelWidth && this.canvas.height === pixelHeight) return
    this.sourceDirty = false
    this.canvas.width = pixelWidth
    this.canvas.height = pixelHeight
    this.paintSource(width, height, dpi)
  }

  /** Draws actual source glyphs and theme colors. Dense files sample source lines at a bounded row count. */
  private paintSource(width: number, height: number, dpi: number): void {
    const context = this.canvas.getContext('2d')
    if (!context) return
    context.scale(dpi, dpi)
    const { state } = this.view
    const { doc } = state
    const tree = syntaxTree(state)
    const style = getComputedStyle(this.rail)
    const foreground = style.getPropertyValue('--text').trim()
    const changedColor = style.getPropertyValue('--success').trim()
    const deletedColor = style.getPropertyValue('--warning').trim()
    const palette = new Map<string, string>()
    for (const name of ['keyword', 'comment', 'string', 'number', 'type', 'function']) {
      const syntax = style.getPropertyValue('--syntax-' + name).trim()
      palette.set(name, syntax ? `color-mix(in srgb, ${syntax} 68%, ${foreground})` : foreground)
    }
    context.font = '3.4px ' + (style.getPropertyValue('--mono').trim() || 'monospace')
    context.textBaseline = 'top'
    context.beginPath()
    context.rect(0, 0, width - padding, height)
    context.clip()

    const rows = Math.max(1, Math.min(doc.lines, maximumPaintedRows, Math.floor((height - 2 * padding) / rowPitch)))
    const changes = this.changesFor(state)
    let changeIndex = 0
    for (let index = 0; index < rows; index++) {
      const line = doc.line(Math.floor(index * doc.lines / rows) + 1)
      const end = doc.line(Math.floor((index + 1) * doc.lines / rows)).to
      const y = padding + (line.number - 1) * this.lineScale
      while (changes[changeIndex] && changes[changeIndex]!.toB < line.from) changeIndex++
      const change = changes[changeIndex]
      if (change && change.fromB <= end) {
        context.fillStyle = change.toB > change.fromB ? changedColor : deletedColor
        context.fillRect(2, y, 2, rowPitch - 1)
      }
      const text = line.text.slice(0, maxTextLength)
      if (!text.trim()) continue

      let drawn = 0
      let x = textInset
      // Fill gaps between parser tokens with foreground text, preserving whitespace and indentation.
      const drawUntil = (end: number, color: string): void => {
        if (end <= drawn) return
        const fragment = text.slice(drawn, end).replaceAll('\t', ' '.repeat(state.tabSize))
        context.fillStyle = color
        context.fillText(fragment, x, y)
        x += context.measureText(fragment).width
        drawn = end
      }
      const parsedEnd = Math.min(tree.length, line.from + text.length)
      if (parsedEnd > line.from) {
        highlightTree(tree, syntaxColors, (from, to, token) => {
          drawUntil(from - line.from, foreground)
          drawUntil(to - line.from, palette.get(token) ?? foreground)
        }, line.from, parsedEnd)
      }
      drawUntil(text.length, foreground)
    }
  }

  /** Converts a pointer's screen position to the map's source scale without applying browser zoom twice. */
  private pointerY(event: PointerEvent): number {
    const bounds = this.rail.getBoundingClientRect()
    return (event.clientY - bounds.top) * this.rail.clientHeight / bounds.height - padding
  }

  /** Captures the primary pointer and preserves the grabbed location inside the viewport mask. */
  private startDrag(event: PointerEvent): void {
    if (!event.isPrimary || event.button !== 0 || !this.lineScale ||
        this.scroller.scrollHeight <= this.scroller.clientHeight) return
    event.preventDefault()
    this.rail.focus({ preventScroll: true })
    const position = this.pointerY(event)
    const inside = position >= this.viewportTop - gripSlop && position <= this.viewportBottom + gripSlop
    const offset = inside ? position - this.viewportTop : (this.viewportBottom - this.viewportTop) / 2
    this.drag = { pointer: event.pointerId, offset }
    this.rail.setPointerCapture(event.pointerId)
    if (!inside) this.scrollToMapTop(position - offset)
  }

  /** Follows the captured pointer. Editor selection and caret are left in place. */
  private moveDrag(event: PointerEvent): void {
    if (this.drag?.pointer === event.pointerId) this.scrollToMapTop(this.pointerY(event) - this.drag.offset)
  }

  /** Scrolls the owning viewport to the line under a map coordinate, preserving partial wrapped lines. */
  private scrollToMapTop(position: number): void {
    const { doc } = this.view.state
    const maximum = this.scroller.scrollHeight - this.scroller.clientHeight
    const lastTop = doc.lines * this.lineScale - (this.viewportBottom - this.viewportTop)
    if (position <= 0 || position >= lastTop) {
      this.scroller.scrollTop = position <= 0 ? 0 : maximum
      return
    }
    const location = clamp(position / this.lineScale, 0, doc.lines - 1)
    const block = this.view.lineBlockAt(doc.line(Math.floor(location) + 1).from)
    const first = doc.lineAt(block.from).number - 1
    const count = doc.lineAt(block.to).number - first
    const target = block.top + (location - first) / count * block.height
    const current = this.scroller.getBoundingClientRect().top - this.view.documentTop
    this.scroller.scrollTop = clamp(this.scroller.scrollTop + (target - current) / this.view.scaleY, 0, maximum)
  }

  /** Scrolls the map's editor with standard scrollbar keys while keeping focus on the map. */
  private moveByKey(event: KeyboardEvent): void {
    const page = this.scroller.clientHeight
    const line = this.view.defaultLineHeight
    const maximum = this.scroller.scrollHeight - page
    const position = this.scroller.scrollTop
    const destinations: Record<string, number> = {
      ArrowUp: position - line, ArrowDown: position + line, PageUp: position - page, PageDown: position + page,
      Home: 0, End: maximum,
    }
    if (!Object.hasOwn(destinations, event.key)) return
    event.preventDefault()
    event.stopPropagation()
    this.scroller.scrollTop = clamp(destinations[event.key]!, 0, maximum)
  }
}

/** Returns the local code-map extension with optional actual Diff ranges. Does not read files. */
export function sourceOverview(changesFor: ChangesFor = () => []) {
  return [
    EditorView.editorAttributes.of({ class: 'has-code-overview' }),
    ViewPlugin.define(view => new CodeOverview(view, changesFor)),
  ]
}
