<script setup lang="ts">
// Render read-only Git comparisons and keep delayed responses tied to the selected file and repo.
import { getChunks, MergeView, unifiedMergeView } from '@codemirror/merge'
import { EditorState } from '@codemirror/state'
import { EditorView, lineNumbers } from '@codemirror/view'
import { NAlert, NButton, NSelect, NSpin } from 'naive-ui'
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { advancedRead } from './git-advanced'
import type { Hunk, Hunks } from './git-advanced'
import { gitError } from './git-workspace'
import { cancelHistory, historyError, historyRead } from './git-history'
import type { RevisionDiff } from './git-history'
import type { Comparison, DiffMode, DiffTarget, GitWorkspace } from './git-workspace'

const props = defineProps<{
  git: GitWorkspace
  target: DiffTarget
  revision?: RevisionDiff
  fixed?: Comparison
  dirty: string[]
  pathFor: (path: string) => string | null
  confirm: (message: string) => Promise<boolean>
}>()
const emit = defineEmits<{ close: []; open: [path: string]; step: [direction: number] }>()
const host = ref<HTMLElement>()
const display = ref<'side' | 'unified'>('side')
const mode = ref<DiffMode>(props.target.mode)
const codec = ref<string | null>(null)
const error = ref('')
const busy = ref(false)
const diff = shallowRef<Comparison>()
const block = ref(-1)
const count = ref(0)
const openHunks = ref(false)
const hunks = shallowRef<Hunks>()
const hunkError = ref('')
const hunkBusy = ref(false)
const hunkLabel = computed(() => mode.value === 'index' ? '取消暂存此块' : '暂存此块')
const hunkAllowed = computed(() => !props.revision && !props.fixed && mode.value !== 'total' && props.git.snapshot.value?.writable &&
  !props.git.snapshot.value?.operation && !props.dirty.includes(props.pathFor(props.target.path) ?? ''))
let hunkRequest = 0
const diffModes = [
  { label: 'Index 对工作区', value: 'working' },
  { label: 'HEAD 对 Index', value: 'index' },
  { label: 'HEAD 对工作区', value: 'total' },
]
const displayOptions = [{ label: '双栏', value: 'side' }, { label: '统一', value: 'unified' }]
const codecs = ['UTF-8', 'GBK', 'GB18030', 'Big5', 'UTF-16LE', 'UTF-16BE', 'windows-1252'].map(value => ({ label: value, value }))
let version = 0
let drawVersion = 0
let merge: MergeView | undefined
let unified: EditorView | undefined

const appearance = EditorView.theme({
  '&': { color: 'var(--text)', backgroundColor: 'var(--editor)' },
  '.cm-content': { fontFamily: 'var(--mono)' },
  '.cm-gutters': { backgroundColor: 'var(--panel)', color: 'var(--muted)', borderColor: 'var(--border)' },
  // Both layouts take line and inline colors from the active semantic theme.
  '.cm-deletedChunk, .cm-deletedLine': { backgroundColor: 'var(--diffRemoved)' },
  '.cm-insertedLine, .cm-changedLine': { backgroundColor: 'var(--diffAdded)' },
  '.cm-insertedText, .cm-changedText': { backgroundColor: 'var(--diffInlineAdded)' },
  '.cm-deletedText, .cm-deletedChunk .cm-changedText': { backgroundColor: 'var(--diffInlineRemoved)' },
})
const readOnly = [lineNumbers(), appearance, EditorState.readOnly.of(true), EditorView.editable.of(false)]
const collapseUnchanged = { margin: 3, minSize: 8 }

/** Releases both possible CodeMirror layouts before switching views or leaving the comparison. */
function destroy() {
  drawVersion++
  merge?.destroy()
  unified?.destroy()
  merge = undefined
  unified = undefined
  count.value = 0
  block.value = -1
}

/** Mounts a read-only merge renderer after the host and actual comparison are both available. */
async function draw() {
  destroy()
  const request = drawVersion
  await nextTick()
  if (request !== drawVersion || !host.value || !diff.value) return
  const { left, right } = diff.value
  if (props.revision?.snapshot && right.kind === 'text') {
    unified = new EditorView({ parent: host.value, doc: right.text ?? '', extensions: readOnly })
    return
  }
  if ([left.kind, right.kind].some(kind => kind !== 'text' && kind !== 'absent')) return
  if (display.value === 'side') {
    merge = new MergeView({
      parent: host.value, a: { doc: left.text ?? '', extensions: readOnly },
      b: { doc: right.text ?? '', extensions: readOnly }, collapseUnchanged,
    })
    count.value = getChunks(merge.b.state)?.chunks.length ?? 0
  } else {
    unified = new EditorView({
      parent: host.value, doc: right.text ?? '',
      extensions: [...readOnly, unifiedMergeView({ original: left.text ?? '', mergeControls: false, collapseUnchanged })],
    })
    count.value = getChunks(unified.state)?.chunks.length ?? 0
  }
}

/** Reads the latest exact Git versions and ignores results from prior selections. */
async function reload() {
  const id = ++version
  busy.value = true
  error.value = ''
  diff.value = undefined
  destroy()
  try {
    const encoding = codec.value ?? undefined
    const revision = props.revision
    let data: Comparison
    if (props.fixed) {
      data = props.fixed
    } else if (revision?.snapshot && revision.path) {
      const side = await historyRead(revision.repository, 'file', { oid: revision.right, path: revision.path, encoding })
      data = { left: { label: '', path: '', kind: 'absent', encoding: null, text: null, version: null }, right: side }
    } else if (revision) {
      const { left, right, oldPath, path } = revision
      data = await historyRead(revision.repository, 'diff', { left, right, oldPath, path, encoding })
    } else {
      data = await props.git.comparison({ path: props.target.path, mode: mode.value }, encoding)
    }
    if (id === version) diff.value = data
  } catch (failure) {
    if (id === version) error.value = props.revision ? historyError(failure) : gitError(failure)
  } finally {
    if (id === version) busy.value = false
  }
}

/** Reveals the preceding or next live changed chunk in the active merge view. */
function navigate(direction: number) {
  const view = merge?.b ?? unified
  if (!view || !count.value) return
  const next = Math.max(0, Math.min(count.value - 1, direction > 0 ? block.value + 1 : block.value - 1))
  const chunk = getChunks(view.state)?.chunks[next]
  if (!chunk) return
  const position = Math.min(view.state.doc.length, chunk.fromB)
  block.value = next
  view.dispatch({ selection: { anchor: position }, effects: EditorView.scrollIntoView(position, { y: 'center' }) })
}

/** Requests a destructive change only after confirming the exact displayed path and working bytes. */
async function discard() {
  const comparison = diff.value
  const snapshot = props.git.snapshot.value
  const path = props.pathFor(props.target.path)
  if (!comparison || !snapshot || !path || props.dirty.includes(path)) return
  const row = snapshot.changes.find(row => row.path === props.target.path)
  if (!row) return
  const operation = row.untracked ? 'remove_untracked' : 'discard'
  const description = row.untracked ? '将未跟踪文件移到回收站' : row.worktree === 'D'
    ? '从暂存区恢复已删除文件' : '用暂存区版本替换工作区内容'
  if (await props.confirm(description + '？\n\n' + row.path)) {
    if (await props.git.run(operation, {
      paths: [row.path], version: comparison.right.version ?? undefined, confirmed: true,
    }, snapshot.stamp)) emit('close')
  }
}

/** Reads the native patch blocks for the current file and discards any prior request. */
async function loadHunks() {
  const selected = props.git.repo.value
  if (selected === null || !openHunks.value || !hunkAllowed.value) return
  const request = ++hunkRequest
  hunkBusy.value = true
  hunks.value = undefined
  hunkError.value = ''
  try {
    const result = await advancedRead(selected, 'hunks', { path: props.target.path, mode: mode.value })
    if (request === hunkRequest) hunks.value = result
  } catch (failure) {
    if (request === hunkRequest) hunkError.value = gitError(failure)
  } finally {
    if (request === hunkRequest) hunkBusy.value = false
  }
}

/** Confirms one exact chunk, applying only the displayed native patch against its reviewed index. */
async function applyHunk(chunk: Hunk) {
  const patch = hunks.value
  const snapshot = props.git.snapshot.value
  const selected = props.git.repo.value
  const path = props.target.path
  const strategy = mode.value
  if (!patch || !snapshot || !hunkAllowed.value || selected === null) return
  if (!await props.confirm(hunkLabel.value + '？\n' + path + '\n' + chunk.title)) return
  if (!hunkAllowed.value || props.git.repo.value !== selected || props.target.path !== path || mode.value !== strategy) return
  const success = await props.git.run('hunk', { paths: [path], confirmed: true,
    options: { strategy, expected: patch.stamp, number: chunk.number } }, snapshot.stamp)
  if (!success) hunkError.value = props.git.notice.value
  else void loadHunks()
}

const kindLabel: Record<string, string> = {
  binary: '二进制内容', large: '内容超过 Diff 大小上限', encoding: '无法解码，请选择文本编码', object: '此 Git 对象没有可比较的文本',
}
watch(() => props.target, next => { mode.value = next.mode })
watch(() => [props.target.path, mode.value, codec.value, props.revision, props.fixed, props.revision || props.fixed ? null : props.git.snapshot.value?.stamp],
  () => { if (!props.fixed) cancelHistory('file', 'diff'); void reload() }, { immediate: true })
watch(() => [props.target.path, mode.value], () => { hunkRequest++; hunks.value = undefined; hunkBusy.value = false; openHunks.value = false })
watch(openHunks, opened => { if (opened) void loadHunks() })
// A preloaded conflict comparison is already available before this observer is registered.
watch([diff, display], () => { void draw() }, { immediate: true })
onBeforeUnmount(() => { version++; hunkRequest++; if (!props.fixed) cancelHistory('file', 'diff'); destroy() })
</script>

<template>
  <section class="git-diff" aria-label="Git 差异">
    <div class="document-bar actions git-diff-control">
      <strong class="file-name" :title="target.path">{{ target.path }}</strong>
      <span v-if="revision" class="side-note">{{ revision.snapshot ? '历史快照' : '历史比较' }} · 只读</span>
      <NButton size="tiny" quaternary @click="emit('close')">关闭 Diff</NButton>
    </div>
    <div class="document-bar actions git-diff-control">
      <NSelect v-if="!revision && !fixed" v-model:value="mode" size="tiny" :options="diffModes" class="git-diff-mode" aria-label="比较基线" />
      <NSelect v-if="!revision?.snapshot" v-model:value="display" size="tiny" :options="displayOptions" class="appearance" aria-label="Diff 视图" />
      <NSelect v-if="!fixed" v-model:value="codec" size="tiny" :options="codecs" clearable placeholder="自动编码" class="git-diff-codec" />
      <NButton v-if="!revision && !fixed" quaternary size="tiny" title="上一个文件" @click="emit('step', -1)">上一文件</NButton>
      <NButton v-if="!revision && !fixed" quaternary size="tiny" title="下一个文件" @click="emit('step', 1)">下一文件</NButton>
      <NButton quaternary size="tiny" :disabled="!count" @click="navigate(-1)">上一差异</NButton>
      <NButton quaternary size="tiny" :disabled="!count" @click="navigate(1)">下一差异</NButton>
    </div>
    <div v-if="diff" class="git-diff-identities">
      <span v-if="!revision?.snapshot" :title="revision?.left ?? diff.left.path">{{ diff.left.label }} · {{ revision?.left?.slice(0, 12) ?? '' }} {{ diff.left.path }}{{ diff.left.encoding ? ' · ' + diff.left.encoding : '' }}{{ diff.left.kind === 'absent' ? ' · 无文件' : '' }}</span>
      <span :title="revision?.right ?? diff.right.path">{{ diff.right.label }} · {{ revision?.right.slice(0, 12) ?? '' }} {{ diff.right.path }}{{ diff.right.encoding ? ' · ' + diff.right.encoding : '' }}{{ diff.right.kind === 'absent' ? ' · 无文件' : '' }}</span>
    </div>
    <div v-if="diff" class="document-bar actions git-diff-control">
      <NButton v-if="pathFor(target.path) && diff.right.label === 'Working Tree' && diff.right.kind === 'text'" size="tiny"
        @click="emit('open', pathFor(target.path)!)">打开工作区文件</NButton>
      <NButton v-if="!revision && !fixed && mode === 'working' && git.snapshot.value?.writable && diff.right.kind !== 'large'"
        size="tiny" :disabled="!!git.action.value || !pathFor(target.path) || dirty.includes(pathFor(target.path) ?? '')"
        @click="discard">处理未暂存改动</NButton>
      <NButton v-if="hunkAllowed && diff.left.kind === 'text' && diff.right.kind === 'text'" size="tiny"
        @click="openHunks = !openHunks">{{ openHunks ? '收起 Git 差异块' : '查看 Git 差异块' }}</NButton>
      <span v-if="count" class="side-note">{{ count }} 个差异块</span>
    </div>
    <NAlert v-if="error" class="notice" type="warning">{{ error }}</NAlert>
    <NSpin v-if="busy" class="notice" size="small" />
    <div v-if="diff" class="git-diff-metadata">
      <span v-if="kindLabel[diff.left.kind]">{{ diff.left.label }} · {{ kindLabel[diff.left.kind] }}</span>
      <span v-if="kindLabel[diff.right.kind]">{{ diff.right.label }} · {{ kindLabel[diff.right.kind] }}</span>
    </div>
    <div v-if="openHunks" class="git-hunk-list" aria-label="按块暂存">
      <div class="actions">
        <NSpin v-if="hunkBusy" size="small" />
        <NButton size="tiny" :disabled="!hunkAllowed || hunkBusy" @click="loadHunks">重新读取差异块</NButton>
      </div>
      <NAlert v-if="hunkError" type="warning">{{ hunkError }}</NAlert>
      <div v-for="chunk in hunks?.rows" :key="chunk.number" class="git-hunk">
        <details>
          <summary>{{ chunk.title }}</summary>
          <pre>{{ chunk.preview }}</pre>
        </details>
        <NButton size="tiny" :disabled="!hunkAllowed || !!git.action.value" @click="applyHunk(chunk)">{{ hunkLabel }}</NButton>
      </div>
    </div>
    <div ref="host" class="git-diff-host" />
  </section>
</template>
