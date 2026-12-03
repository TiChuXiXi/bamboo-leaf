// Build CodeMirror states for tabs and load the selected language only on demand.
import { basicSetup } from 'codemirror'
import { Compartment, EditorSelection, EditorState } from '@codemirror/state'
import { LanguageDescription } from '@codemirror/language'
import { EditorView, keymap } from '@codemirror/view'
import { gotoLine, openSearchPanel } from '@codemirror/search'
import type { DocumentInfo, TabPosition } from './ipc'

const editorTheme = EditorView.theme({
  '&': { backgroundColor: 'var(--editor)', color: 'var(--text)', height: '100%' },
  '.cm-scroller': { fontFamily: 'var(--mono)' },
  '.cm-gutters, .cm-panels': {
    backgroundColor: 'var(--panel)', color: 'var(--muted)', borderColor: 'var(--border)',
  },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--selected)' },
  '.cm-cursor': { borderLeftColor: 'var(--text)' },
})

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
      minimal ? [] : basicSetup, editorTheme, language.of([]), wrap.of([]),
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
    { key: 'Mod-g', run: gotoLine, preventDefault: true },
  ])
}
