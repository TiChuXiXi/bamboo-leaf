// Draw one bounded source overview beside an existing CodeMirror view.
import type { EditorState } from '@codemirror/state'
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'

type ChangesFor = (state: EditorState) => readonly { fromB: number; toB: number }[]

const maximumRows = 220
const rowHeight = 4

class CodeOverview {
  private readonly canvas = document.createElement('canvas')
  private readonly resize = new ResizeObserver(() => this.schedule())
  private readonly theme = new MutationObserver(() => this.schedule())
  private frame = 0

  /** Attaches a passive overview to the given view. The active editor still owns all document interaction. */
  constructor(private readonly view: EditorView, private readonly changesFor: ChangesFor) {
    this.canvas.className = 'code-overview'
    this.canvas.setAttribute('aria-hidden', 'true')
    view.dom.append(this.canvas)
    this.resize.observe(this.canvas)
    // The theme and editor region update CSS in place. Repaint without replacing the editor state.
    for (const node of [view.dom.closest('.workbench'), view.dom.closest('.document, .git-diff')]) {
      if (node) this.theme.observe(node, { attributes: true, attributeFilter: ['style', 'class'] })
    }
    this.schedule()
  }

  /** Schedules a repaint for a CodeMirror update that changes source, viewport or active line. */
  update(update: ViewUpdate): void {
    if (update.docChanged || update.viewportChanged || update.selectionSet || update.geometryChanged) this.schedule()
  }

  /** Releases pending paint work and DOM observers when the owning editor is destroyed. */
  destroy(): void {
    cancelAnimationFrame(this.frame)
    this.resize.disconnect()
    this.theme.disconnect()
    this.canvas.remove()
  }

  /** Queues a single frame even when layout, theme and editor state change together. */
  private schedule(): void {
    if (this.frame) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      this.paint()
    })
  }

  /** Paints sampled source and actual changed ranges into the visible high-DPI canvas. */
  private paint(): void {
    const width = this.canvas.clientWidth
    const height = this.canvas.clientHeight
    const context = this.canvas.getContext('2d')
    if (!context || !width || !height) return
    const dpi = Math.min(3, window.devicePixelRatio || 1)
    this.canvas.width = Math.round(width * dpi)
    this.canvas.height = Math.round(height * dpi)
    context.scale(dpi, dpi)

    const { state, viewport } = this.view
    const doc = state.doc
    const style = getComputedStyle(this.canvas)
    const muted = style.getPropertyValue('--muted')
    const accent = style.getPropertyValue('--accent')
    const added = style.getPropertyValue('--success')
    const removed = style.getPropertyValue('--warning')
    const palette = { keyword: style.getPropertyValue('--syntax-keyword'), comment: style.getPropertyValue('--syntax-comment') }
    const slots = Math.max(1, Math.min(maximumRows, Math.floor((height - 12) / rowHeight)))
    const stride = Math.ceil(doc.lines / slots)
    const first = doc.lineAt(viewport.from).number
    const last = doc.lineAt(viewport.to).number
    const active = state.readOnly ? 0 : doc.lineAt(state.selection.main.head).number
    const changes = this.changesFor(state)
    let changeIndex = 0

    // Compress only after the full file outgrows the canvas. The viewport stays at the same scale as the bars.
    context.fillStyle = accent
    context.globalAlpha = 0.09
    const top = Math.floor((first - 1) / stride) * rowHeight
    const bottom = Math.ceil(last / stride) * rowHeight
    context.fillRect(2, 6 + top, width - 4, Math.max(rowHeight, bottom - top))

    for (let number = 1; number <= doc.lines; number += stride) {
      const line = doc.line(number)
      const end = doc.line(Math.min(doc.lines, number + stride - 1)).to
      const y = 6 + Math.floor((number - 1) / stride) * rowHeight
      while (changes[changeIndex] && changes[changeIndex]!.toB < line.from) changeIndex++
      const change = changes[changeIndex]
      const changed = change && change.fromB <= end
      const source = line.text.slice(0, 96)
      const content = source.trimStart()
      if (changed || (active >= number && active < number + stride)) {
        context.globalAlpha = 0.86
        context.fillStyle = changed ? (change.toB > change.fromB ? added : removed) : accent
        context.fillRect(4, y, 3, 2.5)
      }
      if (!content) continue
      // The drawing represents line shape and a few recognizable prefixes. It never parses the whole file.
      const indent = Math.min(width / 3, (source.length - content.length) * 1.4)
      const length = Math.min(width - indent - 15, Math.max(3, content.length * 1.7))
      context.globalAlpha = changed ? 0.62 : 0.40
      context.fillStyle = changed ? added : /^(\/\/|\/\*|\*|#)/.test(content) ? palette.comment
        : /^(import|export|package|class|public|const|def|fn|function|return)\b/.test(content) ? palette.keyword : muted
      context.fillRect(10 + indent, y, length, 2.2)
    }
  }
}

/** Creates an overview extension with optional changed ranges supplied by its owner. It performs no file reads. */
export function sourceOverview(changesFor: ChangesFor = () => []) {
  return [
    EditorView.editorAttributes.of({ class: 'has-code-overview' }),
    ViewPlugin.define(view => new CodeOverview(view, changesFor)),
  ]
}
