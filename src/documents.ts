// Own each tab's document baseline and editor state independently of mounted editor panes.
import { markRaw, ref, shallowReactive, shallowRef } from 'vue'
import type { Compartment, EditorState } from '@codemirror/state'
import { errorMessage, readDocument, writeDocument } from './ipc'
import type { DocumentInfo, Draft, FileChanges, SaveInput, TabPosition } from './ipc'

export interface DocumentTab {
  path: string
  state: EditorState
  language: Compartment
  wrap: Compartment
  minimal: boolean
  info: DocumentInfo
  base: string
  dirty: boolean
  saving: boolean
  composing?: boolean
  saveProblem?: string
  recoveryVersion?: string
  external: 'changed' | 'deleted' | ''
  readEncoding?: string
  revision: number
  scroll: number
  languageName: string
  wrapped: boolean
}

// Group keystrokes while still saving periodically during continuous typing.
const saveIdleMs = 750
const saveMaximumDelayMs = 2500

/** Creates the window's tab controller. The protection callback may postpone saves during Git operations. */
export function useDocuments(isProtected: (tab: DocumentTab) => boolean) {
  const tabs = shallowRef<DocumentTab[]>([])
  const active = ref('')
  const second = ref('')
  const loading = ref(false)
  const error = ref('')
  const opening = new Map<string, Promise<DocumentTab | undefined>>()
  const recheckAfterSave = new Set<DocumentTab>()
  let selection = 0
  let autoSavePaused = true
  let autoSaveTimer: ReturnType<typeof setTimeout> | undefined
  const scheduled = new Map<DocumentTab, { firstEdit: number; due: number }>()
  const writing = new Map<DocumentTab, Promise<boolean>>()

  /** Returns whether the tab can be saved to disk without further user approval. Has no side effects. */
  function canAutoSave(tab: DocumentTab): boolean {
    return tab.dirty && !tab.saving && !tab.composing && !tab.external && !tab.info.preview && !tab.info.readOnly && !isProtected(tab)
  }

  /** Arms the earliest eligible write and stops the timer while a file action is pending. Returns nothing. */
  function armAutoSave(): void {
    if (autoSaveTimer !== undefined) clearTimeout(autoSaveTimer)
    autoSaveTimer = undefined
    if (autoSavePaused || writing.size) return
    let next: DocumentTab | undefined
    let due = Infinity
    for (const [tab, time] of scheduled) {
      if (time.due >= due || !canAutoSave(tab)) continue
      due = time.due
      next = tab
    }
    if (!next) return
    const tab = next
    autoSaveTimer = setTimeout(() => {
      autoSaveTimer = undefined
      if (canAutoSave(tab)) void save(tab, {}, true)
      else armAutoSave()
    }, Math.max(0, due - performance.now()))
  }

  /** Updates the target tab's deadline without extending a long typing burst indefinitely. Has no return value. */
  function queueAutoSave(tab: DocumentTab): void {
    if (!tab.dirty || tab.external || tab.info.preview || tab.info.readOnly) {
      scheduled.delete(tab)
    } else {
      const now = performance.now()
      const firstEdit = scheduled.get(tab)?.firstEdit ?? now
      scheduled.set(tab, { firstEdit, due: Math.min(now + saveIdleMs, firstEdit + saveMaximumDelayMs) })
    }
    armAutoSave()
  }

  /** Sets the automatic write pause and rechecks deadlines or per-file Git protection. Returns nothing. */
  function pauseAutoSave(paused: boolean): void {
    autoSavePaused = paused
    armAutoSave()
  }

  /** Joins pending writes and attempts each eligible dirty tab once before normal window closure. */
  async function flushAutoSave(): Promise<void> {
    await Promise.all(writing.values())
    for (const tab of [...tabs.value]) {
      if (canAutoSave(tab)) await save(tab, {}, true)
    }
  }

  /** Returns the tab owning path, if currently open. Performs no I/O. */
  const find = (path: string) => tabs.value.find(tab => tab.path === path)

  /** Reads a tab once per path, then optionally selects it. Out-of-order reads cannot steal selection. */
  async function open(path: string, position?: TabPosition, activate = true, requested?: string) {
    const token = activate ? ++selection : selection
    error.value = ''
    let tab = find(path)
    if (!tab) {
      if (tabs.value.length + opening.size >= 24 && !opening.has(path)) {
        error.value = '已打开 24 个标签，请关闭暂时不用的标签。'
        return
      }
      let pending = opening.get(path)
      if (!pending) {
        pending = (async () => {
          try {
            const [info, editor] = await Promise.all([readDocument(path, requested), import('./editor')])
            const bundle = editor.createEditor(info, position)
            const document = shallowReactive<DocumentTab>({
              path, ...bundle, state: markRaw(bundle.state), info, base: bundle.state.doc.toString(),
              dirty: false, saving: false, external: '', revision: 0, scroll: position?.scroll ?? 0,
              languageName: '', wrapped: false, readEncoding: requested,
            })
            tabs.value = [...tabs.value, document]
            return document
          } catch (failure) {
            if (activate && token === selection) error.value = errorMessage(failure)
          } finally {
            opening.delete(path)
            loading.value = opening.size !== 0
          }
        })()
        opening.set(path, pending)
        loading.value = true
      }
      tab = await pending
    }
    if (tab && activate && token === selection) {
      if (second.value === path) second.value = ''
      active.value = path
    }
    return tab
  }

  /** Restores a crash-recovery buffer as dirty. If disk diverged, the buffer stays available
   * for review or save-as without replacing the disk version.
   */
  async function recover(draft: Draft) {
    const tab = await open(draft.path, undefined, false)
    if (tab) {
      const original = tab.state.doc
      // A crash may have happened after the file write and before its recovery record was cleared.
      if (original.toString() === draft.text) return
      if (tab.info.version !== draft.version) {
        tab.external = 'changed'
        // Subsequent recovery checkpoints must keep the version the edit was originally based on.
        tab.recoveryVersion = draft.version
      }
      update(tab, tab.state.update({ changes: { from: 0, to: original.length, insert: draft.text } }).state)
      return
    }
    if (tabs.value.length >= 24) return
    const { createEditor } = await import('./editor')
    const info: DocumentInfo = { ...draft, readOnly: false, preview: false, guessed: false }
    const bundle = createEditor(info)
    tabs.value = [...tabs.value, shallowReactive<DocumentTab>({
      path: draft.path, ...bundle, state: markRaw(bundle.state), info, base: '',
      dirty: true, saving: false, external: 'deleted', revision: 0, scroll: 0,
      languageName: '', wrapped: false,
    })]
  }

  /** Records a pane state, updates the dirty marker, and keeps the caret and undo history intact. */
  function update(tab: DocumentTab, state: EditorState) {
    const changed = !state.doc.eq(tab.state.doc)
    tab.state = markRaw(state)
    if (changed) {
      tab.dirty = state.doc.toString() !== tab.base
      queueAutoSave(tab)
    }
  }

  /** Starts a scoped write and returns its result. Automatic writes report failure on their own tab. */
  function save(tab: DocumentTab, options: Partial<SaveInput> = {}, automatic = false): Promise<boolean> {
    if (tab.saving || (!options.newFile && (tab.external || tab.info.preview))) return Promise.resolve(false)
    scheduled.delete(tab)
    const write = writeTab(tab, options, automatic)
    writing.set(tab, write)
    void write.then(written => {
      writing.delete(tab)
      if (written && tab.dirty && !scheduled.has(tab)) queueAutoSave(tab)
      else armAutoSave()
    })
    return write
  }

  /** Writes the tab's current snapshot. Returns whether it committed and preserves newer edits or errors in memory. */
  async function writeTab(tab: DocumentTab, options: Partial<SaveInput>, automatic: boolean): Promise<boolean> {
    tab.saving = true
    if (!automatic) error.value = ''
    const text = tab.state.doc.toString()
    try {
      const info = await writeDocument({
        name: tab.path, version: tab.info.version, text, readEncoding: tab.readEncoding, ...options,
      })
      if (!options.newFile) {
        tab.info = info
        tab.base = text
        tab.saveProblem = undefined
        tab.recoveryVersion = undefined
        tab.dirty = tab.state.doc.toString() !== text
        if (options.encoding) tab.readEncoding = options.encoding
      } else {
        await open(options.newFile)
      }
      return true
    } catch (failure) {
      if (String(failure) === 'version_conflict') tab.external = 'changed'
      if (String(failure).startsWith('file_unavailable')) tab.external = 'deleted'
      const message = errorMessage(failure)
      if (automatic) tab.saveProblem = message
      else error.value = message
      return false
    } finally {
      tab.saving = false
      if (recheckAfterSave.delete(tab)) void reload(tab)
    }
  }

  /** Saves the buffer over a freshly read disk version after the caller's explicit confirmation. */
  async function overwrite(tab: DocumentTab) {
    if (tab.saving || tab.external !== 'changed') return false
    try {
      const latest = await readDocument(tab.path)
      tab.external = ''
      const saved = await save(tab, {
        version: latest.version, readEncoding: latest.encoding, encoding: tab.info.encoding,
        eol: tab.info.eol, bom: tab.info.bom,
      })
      if (!saved) tab.external = 'changed'
      return saved
    } catch (failure) {
      error.value = errorMessage(failure)
      return false
    }
  }

  /** Reinterprets or refreshes disk text in tab. Discarding an edited buffer requires caller consent. */
  async function reload(tab: DocumentTab, encoding = tab.readEncoding, discard = false) {
    const version = tab.info.version
    const original = tab.state.doc
    const currentPath = tab.path
    try {
      const info = await readDocument(tab.path, encoding)
      if (tab.path !== currentPath || !tabs.value.includes(tab) || tab.info.version !== version || tab.saving) return
      if (!discard && info.version === version) return
      if (!discard && tab.dirty) { tab.external = 'changed'; return }
      if (!tab.state.doc.eq(original) && tab.dirty) { tab.external = 'changed'; return }
      const { createEditor } = await import('./editor')
      if (tab.path !== currentPath || !tabs.value.includes(tab) || tab.info.version !== version || tab.saving ||
          !tab.state.doc.eq(original)) return
      const main = tab.state.selection.main
      const fresh = createEditor(info, { path: tab.path, anchor: main.anchor, head: main.head, scroll: tab.scroll })
      Object.assign(tab, fresh, {
        state: markRaw(fresh.state), info, base: fresh.state.doc.toString(), dirty: false,
        external: '', saveProblem: undefined, recoveryVersion: undefined, readEncoding: encoding, revision: tab.revision + 1,
      })
      queueAutoSave(tab)
    } catch (failure) {
      if (!tabs.value.includes(tab) || tab.info.version !== version) return
      if (!discard && String(failure).startsWith('file_unavailable')) tab.external = 'deleted'
      else if (!discard) tab.external = 'changed'
      else error.value = errorMessage(failure)
    }
  }

  /** Reconciles only intersecting open tabs after an event, or all open tabs after a rescan notice. */
  async function sync(batch: FileChanges) {
    const paths = batch.paths.map(path => path.toLowerCase())
    for (const tab of [...tabs.value]) {
      const path = tab.path.toLowerCase()
      if (batch.rescan || paths.some(changed => path === changed || path.startsWith(changed + '/'))) {
        if (tab.saving) recheckAfterSave.add(tab)
        else await reload(tab)
      }
    }
  }

  /** Closes tab and chooses a neighboring tab for the primary pane. Caller handles dirty prompts. */
  function remove(tab: DocumentTab) {
    const index = tabs.value.indexOf(tab)
    if (index < 0) return
    scheduled.delete(tab)
    armAutoSave()
    tabs.value = tabs.value.filter(item => item !== tab)
    if (second.value === tab.path) second.value = ''
    if (active.value === tab.path) {
      active.value = tabs.value[Math.min(index, tabs.value.length - 1)]?.path ?? ''
      if (second.value === active.value) second.value = ''
    }
  }

  /** Remaps open document paths after a confirmed move without replacing their buffer or history. */
  function moved(from: string, to: string) {
    for (const tab of tabs.value) {
      if (tab.path !== from && !tab.path.startsWith(from + '/')) continue
      const next = to + tab.path.slice(from.length)
      if (active.value === tab.path) active.value = next
      if (second.value === tab.path) second.value = next
      tab.path = next
    }
  }

  return { tabs, active, second, loading, error, find, open, recover, save, overwrite, reload, sync, remove, moved, update, pauseAutoSave, flushAutoSave }
}
