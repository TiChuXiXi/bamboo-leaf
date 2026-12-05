// Build CodeMirror states for tabs and load the selected language only on demand.
import { basicSetup } from 'codemirror'
import { Compartment, EditorSelection, EditorState, RangeSetBuilder } from '@codemirror/state'
import { foldedRanges, foldState, HighlightStyle, LanguageDescription, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { EditorView, GutterMarker, gutterLineClass, keymap } from '@codemirror/view'
import { gotoLine, openSearchPanel, search, setSearchQuery } from '@codemirror/search'
import { createApp, markRaw } from 'vue'
import EditorSearch from './EditorSearch.vue'
import type { DocumentInfo, TabPosition } from './ipc'
import { sourceOverview } from './code-overview'

const codeOverview = sourceOverview()

// Keep the fold icon on the existing gutter row, which survives replacement of the native text marker.
const foldedLineMarker = new class extends GutterMarker { readonly elementClass = 'cm-foldedLine' }()
const foldedGutter = gutterLineClass.compute([foldState, 'doc'], state => {
  const builder = new RangeSetBuilder<GutterMarker>()
  let previous = -1
  for (const ranges = foldedRanges(state).iter(); ranges.value; ranges.next()) {
    const start = state.doc.lineAt(ranges.from).from
    // Several fold ranges may start on the same source row, which only needs one marker.
    if (start === previous) continue
    builder.add(start, start, foldedLineMarker)
    previous = start
  }
  return builder.finish()
})

/** Creates the editor-owned search panel. CodeMirror supplies the view and destroys the Vue instance. */
const editorSearch = search({
  top: true,
  createPanel(view) {
    const dom = document.createElement('div')
    const app = createApp(EditorSearch, { view: markRaw(view) })
    const panel = app.mount(dom) as unknown as { refresh: () => void }
    return {
      dom,
      top: true,
      // Synchronize query changes and document edits without rebuilding the editor view.
      update(update) {
        if (update.docChanged || update.transactions.some(transaction => transaction.effects.some(effect => effect.is(setSearchQuery)))) {
          panel.refresh()
        }
      },
      destroy() { app.unmount() },
    }
  },
})

const editorTheme = EditorView.theme({
  '&': { backgroundColor: 'var(--editor)', color: 'var(--text)', height: '100%' },
  '.cm-scroller': { fontFamily: 'var(--mono)', fontSize: 'var(--editor-font-size)', lineHeight: 'var(--editor-line-height)' },
  '.cm-gutters, .cm-panels': {
    backgroundColor: 'var(--panel)', color: 'var(--syntax-gutter, var(--muted))', borderColor: 'var(--border)',
  },
  // Line numbers grow with their digits. Folding gets a separate full-width target at every font size.
  '.cm-lineNumbers .cm-gutterElement': {
    minWidth: 'calc(3ch + 14px)', paddingInline: '8px 6px', textAlign: 'end', fontVariantNumeric: 'tabular-nums',
  },
  '.cm-foldGutter': { minInlineSize: 'max(22px, 1.6em)', textAlign: 'center' },
  // Draw the same chevron around the center of the first visual row for both fold states.
  '.cm-foldGutter .cm-gutterElement:has(> span)': { position: 'relative', cursor: 'pointer' },
  '.cm-foldGutter .cm-gutterElement > span': { display: 'block', padding: '0', opacity: '0' },
  '.cm-foldGutter .cm-gutterElement:has(> span)::after': {
    content: '""', position: 'absolute', left: '50%', top: 'calc(var(--editor-line-height) * .5em)',
    width: '1.14em', height: '1.14em', backgroundColor: 'currentColor', pointerEvents: 'none',
    clipPath: 'polygon(34% 14%, 75% 50%, 34% 86%, 25% 76%, 56% 50%, 25% 24%)',
    transform: 'translate(-50%, -50%) rotate(90deg)', transition: 'transform 160ms ease-out',
  },
  '.cm-foldGutter .cm-gutterElement.cm-foldedLine::after': { transform: 'translate(-50%, -50%) rotate(0deg)' },
  '.cm-foldGutter .cm-gutterElement:hover::after': { backgroundColor: 'var(--accent)' },
  '@media (prefers-reduced-motion: reduce)': { '.cm-foldGutter .cm-gutterElement:has(> span)::after': { transition: 'none' } },
  // CodeMirror paints selection below source lines, so an opaque active row would hide its selected text.
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--syntax-line, var(--selected)) 54%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--syntax-line, var(--selected))' },
  '& > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    background: 'var(--syntax-selection, var(--selected))',
  },
  '& ::selection': { backgroundColor: 'var(--syntax-selection, var(--selected))' },
  '.cm-cursor': { borderLeftColor: 'var(--syntax-caret, var(--text))' },
  '.cm-searchMatch': { outline: '1px solid var(--syntax-search, var(--warning))' },
  '.cm-indentGuide': { borderColor: 'var(--syntax-indent, var(--border))' },
})

// Highlight classes read inherited CSS variables so color changes never recreate a document.
export const semanticHighlight = syntaxHighlighting(HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier], color: 'var(--syntax-keyword)' },
  { tag: tags.comment, color: 'var(--syntax-comment)' },
  { tag: [tags.string, tags.regexp], color: 'var(--syntax-string)' },
  { tag: [tags.number, tags.bool, tags.atom], color: 'var(--syntax-number)' },
  { tag: [tags.typeName, tags.className], color: 'var(--syntax-type)' },
  { tag: tags.function(tags.variableName), color: 'var(--syntax-function)' },
]))

/** Creates a reusable state and returns the compartments that can receive theme-independent options. */
export function createEditor(document: DocumentInfo, position?: TabPosition) {
  const doc = document.text.replace(/\r\n?/g, '\n')
  const language = new Compartment()
  const wrap = new Compartment()
  const minimal = document.preview || doc.length > 1024 * 1024 || doc.split('\n', 100001).length > 100000
  const state = EditorState.create({
    doc,
    selection: EditorSelection.single(Math.min(position?.anchor ?? 0, doc.length), Math.min(position?.head ?? 0, doc.length)),
    extensions: [
      minimal ? [] : [basicSetup, foldedGutter, semanticHighlight, codeOverview], editorSearch, editorTheme, language.of([]), wrap.of([]),
      EditorState.readOnly.of(document.readOnly),
      EditorView.editable.of(!document.readOnly),
    ],
  })
  return { state, language, wrap, minimal }
}

/** Loads the matching language from the local CodeMirror registry. Returns null for plain text. */
export async function loadLanguage(path: string, name = '') {
  if (name === '纯文本') return null
  const { languages } = await import('@codemirror/language-data')
  const filename = path.split('/').at(-1) ?? path
  const match = name ? LanguageDescription.matchLanguageName(languages, name, false)
    : LanguageDescription.matchFilename(languages, filename)
  return match ? match.load() : null
}

/** Handles editor-local search/navigation keys and delegates the save action.
 * Returns a CodeMirror extension for an active pane.
 */
export function viewKeys(save: () => void) {
  return keymap.of([
    { key: 'Mod-s', run: () => { save(); return true } },
    { key: 'Mod-f', run: openSearchPanel, preventDefault: true },
    // The replace shortcut opens the same panel and reveals its replacement controls.
    { key: 'Mod-h', run: view => {
      openSearchPanel(view)
      view.dom.querySelector<HTMLButtonElement>('[aria-label="展开替换"]')?.click()
      return true
    }, preventDefault: true },
    { key: 'Mod-g', run: gotoLine, preventDefault: true },
  ])
}
