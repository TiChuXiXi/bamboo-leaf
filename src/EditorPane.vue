<script setup lang="ts">
// Mount one active CodeMirror view for this pane; inactive tabs retain their EditorState.
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { EditorView } from '@codemirror/view'
import { openSearchPanel } from '@codemirror/search'
import { Facet, StateEffect } from '@codemirror/state'
import { commitCaption, inlineCommit } from './editor-commit'
import type { BlameCaption } from './blame'
import type { DocumentTab } from './documents'
import type { EditorState } from '@codemirror/state'
import { loadLanguage, viewKeys } from './editor'

const props = defineProps<{
  tab: DocumentTab | undefined
  jump?: { path: string; line: number; column: number; end: number; id: number }
  /** A new toolbar request opens the search bar on the focused editor pane. */
  searchRequest?: number
  blame?: BlameCaption
}>()
const emit = defineEmits<{
  update: [tab: DocumentTab, state: EditorState]
  focus: [tab: DocumentTab]
  save: [tab: DocumentTab]
  blame: [oid: string]
}>()
const host = ref<HTMLElement>()
let view: EditorView | undefined
let owner: DocumentTab | undefined
let languageRequest = 0
const paneKeys = Facet.define<boolean>()
/** Opens the commit requested by this pane's Alt-click layer. */
function openCommit(event: Event) {
  if (event instanceof CustomEvent && typeof event.detail === 'string') emit('blame', event.detail)
}

/** Updates the owning view's caption without changing the selection or undo history. */
function updateBlame() {
  // A disk reload can replace the tab state before this view has mounted that version.
  if (!view || view.state !== owner?.state || !view.state.facet(paneKeys).length) return
  view.dispatch({ effects: commitCaption.of(props.blame) })
}

/** Releases the pane view and stores its scroll offset in the owning tab. */
function unmount() {
  languageRequest++
  if (view && owner) {
    owner.scroll = view.scrollDOM.scrollTop
    owner.composing = false
  }
  view?.destroy()
  view = undefined
  owner = undefined
}

/** Loads the owner-selected language and reconfigures its active pane if the request is current. */
async function applyLanguage() {
  const tab = owner
  if (!view || !tab || tab.minimal) return
  const request = ++languageRequest
  try {
    const support = await loadLanguage(tab.path, tab.languageName)
    if (view && owner === tab && request === languageRequest) {
      view.dispatch({ effects: tab.language.reconfigure(support ?? []) })
    }
  } catch {
    if (view && owner === tab && request === languageRequest) {
      view.dispatch({ effects: tab.language.reconfigure([]) })
    }
  }
}

/** Applies optional soft wrap without rebuilding the document state. */
function applyWrap() {
  if (view && owner) view.dispatch({ effects: owner.wrap.reconfigure(owner.wrapped ? EditorView.lineWrapping : []) })
}

/** Selects and reveals a search match in the owning document using UTF-16 positions. */
function applyJump() {
  const target = props.jump
  if (!view || !owner || !target || target.path !== owner.path || target.line > view.state.doc.lines) return
  const line = view.state.doc.line(Math.max(1, target.line))
  const from = Math.min(line.to, line.from + target.column)
  const to = Math.min(line.to, line.from + target.end)
  view.dispatch({ selection: { anchor: from, head: to }, effects: EditorView.scrollIntoView(from, { y: 'center' }) })
  view.focus()
}

/** Mounts the newly selected tab or applies its external reload, then restores its scroll offset. */
async function mount() {
  await nextTick()
  const tab = props.tab
  if (!host.value || !tab) { unmount(); return }
  if (owner !== tab || !view) {
    unmount()
    owner = tab
    view = new EditorView({
      state: tab.state, parent: host.value,
      dispatchTransactions(transactions, current) {
        current.update(transactions)
        emit('update', tab, current.state)
      },
    })
  } else if (view.state !== tab.state) {
    view.setState(tab.state)
  }
  const current = view
  current.scrollDOM.onscroll = () => { tab.scroll = current.scrollDOM.scrollTop }
  // A compartment keeps the keyboard handler local to this pane across tab switches.
  if (!current.state.facet(paneKeys).length) {
    current.dispatch({ effects: StateEffect.appendConfig.of([paneKeys.of(true), inlineCommit, viewKeys(() => emit('save', tab))]) })
  }
  updateBlame()
  current.requestMeasure({ read: () => tab.scroll, write: scroll => { if (view === current) current.scrollDOM.scrollTop = scroll } })
  applyWrap()
  void applyLanguage()
  if (props.jump?.path === tab.path) applyJump()
}

watch(() => [props.tab, props.tab?.revision], () => { void mount() }, { immediate: true })
watch(() => props.tab?.languageName, () => { void applyLanguage() })
watch(() => props.tab?.wrapped, applyWrap)
watch(() => props.jump?.id, applyJump)
watch(() => props.blame, updateBlame)
watch(() => props.searchRequest, (value, previous) => {
  if (view && value !== undefined && previous !== undefined && value !== previous) openSearchPanel(view)
})
// Re-measure the active view when a pane moves or resizes without changing its document state.
let paneObserver: ResizeObserver | undefined
onMounted(() => {
  paneObserver = new ResizeObserver(() => view?.requestMeasure())
  if (host.value) paneObserver.observe(host.value)
})
onBeforeUnmount(() => {
  paneObserver?.disconnect()
  unmount()
})
</script>

<template>
  <!-- Keep disk auto-save behind the IME composition boundary; recovery may still checkpoint edits. -->
  <div class="editor-pane" @focusin="tab && emit('focus', tab)"
    @compositionstart="tab && (tab.composing = true)" @compositionend="tab && (tab.composing = false)">
    <div v-if="!tab" class="editor-empty">选择文件以读取内容</div>
    <div ref="host" class="editor-host" @line-commit-open="openCommit" />
  </div>
</template>
