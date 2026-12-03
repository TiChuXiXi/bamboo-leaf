// Create one CodeMirror view for the selected file and preserve its state during theme changes.
import { basicSetup } from 'codemirror'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

const editorTheme = EditorView.theme({
  '&': { backgroundColor: 'var(--editor)', color: 'var(--text)', height: '100%' },
  '.cm-scroller': { fontFamily: 'var(--mono)' },
  '.cm-gutters': { backgroundColor: 'var(--panel)', color: 'var(--muted)', borderColor: 'var(--border)' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--selected)' },
  '.cm-cursor': { borderLeftColor: 'var(--text)' },
})

/** Mounts text into host and calls onChange with the dirty state. Returns the owned view. */
export function mountEditor(host: HTMLElement, text: string, onChange: (dirty: boolean) => void) {
  const base = EditorState.create({ doc: text }).doc
  const state = EditorState.create({
    doc: base,
    extensions: [basicSetup, editorTheme, EditorView.updateListener.of(update => {
      if (update.docChanged) onChange(!update.state.doc.eq(base))
    })],
  })
  return new EditorView({ state, parent: host })
}
