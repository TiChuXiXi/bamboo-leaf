// Align the current line's real Git commit outside CodeMirror's editable text and selection.
import { StateEffect, StateField } from '@codemirror/state'
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import type { BlameCaption } from './blame'

export const commitCaption = StateEffect.define<BlameCaption | undefined>()
const captionField = StateField.define<BlameCaption | undefined>({
  // A new document has no attribution until its version is confirmed.
  create: () => undefined,
  /** Returns the current caption after applying effects and invalidating it on edits. */
  update(value, transaction) {
    const effect = transaction.effects.find(candidate => candidate.is(commitCaption))
    return effect ? effect.value : transaction.docChanged ? undefined : value
  },
})

interface CaptionPosition { caption: BlameCaption; left: number; center: number }

class InlineCommit {
  private readonly layer = document.createElement('div')
  private readonly label = document.createElement('span')
  private readonly events = new AbortController()
  private readonly measure = {
    // Read editor geometry together with CodeMirror's other measurements before writing DOM styles.
    read: (view: EditorView) => this.position(view),
    write: (position: CaptionPosition | null) => this.render(position),
  }

  /** Mounts a passive caption in the same scroll area as view and binds Alt for this view's lifetime. */
  constructor(private readonly view: EditorView) {
    this.layer.className = 'line-commit-layer'
    this.label.className = 'line-commit'
    this.label.hidden = true
    this.layer.append(this.label)
    view.scrollDOM.append(this.layer)
    const { signal } = this.events
    const window = view.dom.ownerDocument.defaultView
    window?.addEventListener('keydown', event => this.setAlt(event.altKey), { capture: true, signal })
    window?.addEventListener('keyup', event => this.setAlt(event.altKey), { capture: true, signal })
    window?.addEventListener('blur', () => this.setAlt(false), { signal })
    view.dom.addEventListener('pointermove', event => this.setAlt(event.altKey), { passive: true, signal })
    this.label.addEventListener('mousedown', event => {
      // An Alt-click on the label must not start an editor selection or move its caret.
      if (event.altKey && event.button === 0) event.preventDefault()
    }, { signal })
    this.label.addEventListener('click', event => {
      const entry = view.state.field(captionField)?.entry
      if (!event.altKey || event.button !== 0 || !entry || this.label.dataset.blameId !== entry.oid) return
      view.dom.dispatchEvent(new CustomEvent('line-commit-open', { bubbles: true, detail: entry.oid }))
    }, { signal })
    view.requestMeasure(this.measure)
  }

  /** Remeasures after a new caption, edit, soft wrap or change to the rendered viewport. */
  update(update: ViewUpdate): void {
    if (update.geometryChanged || update.viewportChanged || update.selectionSet ||
        update.startState.field(captionField) !== update.state.field(captionField)) {
      this.view.requestMeasure(this.measure)
    }
  }

  /** Disconnects window listeners and removes the caption when its editor is destroyed. */
  destroy(): void {
    this.events.abort()
    this.layer.remove()
  }

  /** Makes the caption hit-testable only while Alt is held. */
  private setAlt(held: boolean): void {
    this.layer.classList.toggle('line-commit-alt', held)
  }

  /** Returns the position beside the last visual row of a nonblank source line. */
  private position(view: EditorView): CaptionPosition | null {
    const caption = view.state.field(captionField)
    if (!caption || caption.line !== view.state.doc.lineAt(view.state.selection.main.head).number) return null
    const line = view.state.doc.line(caption.line)
    if (!line.text.trim() || line.to < view.viewport.from || line.to > view.viewport.to) return null
    const end = view.coordsAtPos(line.to, -1)
    if (!end) return null
    const scroll = view.scrollDOM
    const bounds = scroll.getBoundingClientRect()
    // Use the line box for vertical centering, including the final visual row of wrapped code.
    const bottom = view.documentTop + view.lineBlockAt(line.to).bottom
    return {
      caption,
      left: scroll.scrollLeft + (end.right - bounds.left) / view.scaleX,
      center: scroll.scrollTop + (bottom - bounds.top) / view.scaleY - view.defaultLineHeight / 2,
    }
  }

  /** Updates the overlay's text and coordinates without inserting anything into the source line. */
  private render(position: CaptionPosition | null): void {
    this.label.hidden = !position
    if (!position) return
    const { caption, left, center } = position
    this.label.dataset.blame = caption.text
    this.label.dataset.blameId = caption.entry.oid
    this.label.textContent = caption.text
    this.label.style.left = left + 'px'
    this.label.style.top = center + 'px'
  }
}

/** Keeps the last valid caption and renders its non-editable label for this editor view. */
export const inlineCommit = [captionField, ViewPlugin.define(view => new InlineCommit(view))]
