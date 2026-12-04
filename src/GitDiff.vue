<script setup lang="ts">
import BlLoading from './BlLoading.vue'
// Render read-only Git comparisons and keep delayed responses tied to the selected file and repo.
import { getChunks, MergeView, unifiedMergeView } from '@codemirror/merge'
import { EditorState } from '@codemirror/state'
import { EditorView, lineNumbers } from '@codemirror/view'
import { NAlert, NButton, NIcon, NPopover, NSelect } from 'naive-ui'
import { ArrowDown, ArrowUp, FileDiff, SlidersHorizontal, X } from '@lucide/vue'
import { loadLanguage, semanticHighlight } from './editor'
import { sourceOverview } from './code-overview'
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { advancedRead } from './git-advanced'
import type { Hunk, Hunks } from './git-advanced'
import { gitError } from './git-workspace'
import { cancelHistory, historyError, historyRead } from './git-history'
import type { RevisionDiff } from './git-history'
import type { Comparison, DiffMode, DiffTarget, DiffViewState, GitWorkspace } from './git-workspace'

const props = defineProps<{
  git: GitWorkspace
  target: DiffTarget
  revision?: RevisionDiff
  fixed?: Comparison
  savedView?: DiffViewState
  viewKey?: string
  dirty: string[]
  pathFor: (path: string) => string | null
  confirm: (message: string) => Promise<boolean>
}>()
const emit = defineEmits<{ close: []; open: [path: string]; step: [direction: number]; retain: [key: string, state: DiffViewState] }>()
const host = ref<HTMLElement>()
const display = ref<'side' | 'unified'>(props.savedView?.display ?? 'side')
const mode = ref<DiffMode>(props.savedView?.mode ?? props.target.mode)
const codec = ref<string | null>(props.savedView?.codec ?? null)
let restoreScroll = true
const error = ref('')
const busy = ref(false)
const diff = shallowRef<Comparison>()
const block = ref(-1)
const count = ref(0)
const canPrevious = computed(() => count.value > 0 && block.value !== 0)
const canNext = computed(() => block.value + 1 < count.value)
const openHunks = ref(false)
const hunks = shallowRef<Hunks>()
const hunkError = ref('')
const hunkBusy = ref(false)
const hunkLabel = computed(() => mode.value === 'index' ? '取消暂存此块' : '暂存此块')
const hunkAllowed = computed(() => !props.revision && !props.fixed && mode.value !== 'total' && props.git.snapshot.value?.writable &&
  !props.git.snapshot.value?.operation && !props.dirty.includes(props.pathFor(props.target.path) ?? ''))
let hunkRequest = 0
const diffModes = [
  { label: 'Index → Working Tree', value: 'working' },
  { label: 'HEAD → Index', value: 'index' },
  { label: 'HEAD → Working Tree', value: 'total' },
]
// Keep layout keys typed so stored comparison views can resume their own mode.
const displayOptions = [{ label: '双栏', value: 'side' }, { label: '统一', value: 'unified' }] as const
const codecs = ['UTF-8', 'GBK', 'GB18030', 'Big5', 'UTF-16LE', 'UTF-16BE', 'windows-1252'].map(value => ({ label: value, value }))
let version = 0
let drawVersion = 0
let merge: MergeView | undefined
let unified: EditorView | undefined

const appearance = EditorView.theme({
  '&': { color: 'var(--text)', backgroundColor: 'var(--editor)' },
  '.cm-scroller': { fontFamily: 'var(--mono)', fontSize: 'var(--editor-font-size)', lineHeight: 'var(--editor-line-height)' },
  '.cm-gutters': { backgroundColor: 'var(--panel)', color: 'var(--muted)', borderColor: 'var(--border)' },
  // Both layouts take line and inline colors from the active semantic theme.
  '.cm-deletedChunk, .cm-deletedLine': { backgroundColor: 'var(--diffRemoved)' },
  '.cm-insertedLine, .cm-changedLine': { backgroundColor: 'var(--diffAdded)' },
  '.cm-insertedText, .cm-changedText': { backgroundColor: 'var(--diffInlineAdded)' },
  '.cm-deletedText, .cm-deletedChunk .cm-changedText': { backgroundColor: 'var(--diffInlineRemoved)' },
})
const readOnly = [lineNumbers(), appearance, EditorState.readOnly.of(true), EditorView.editable.of(false)]
// Diff supplies its actual target-side chunks. The ordinary editor does not load the merge renderer.
const codeOverview = sourceOverview(state => getChunks(state)?.chunks ?? [])
// Keep enough source around a change to show its containing declaration in ordinary files.
const collapseUnchanged = { margin: 7, minSize: 8 }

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

/** Finds active horizontal scrollers by view. Returns an empty list until the Diff has mounted. */
function liveScrollers() {
  return merge ? [merge.a.scrollDOM, merge.b.scrollDOM] : unified ? [unified.scrollDOM] : []
}

/** Reloads the saved scroll position once per tab mount, after CodeMirror measures its content. */
function resumeScroll() {
  const state = props.savedView
  const vertical = merge?.dom ?? unified?.scrollDOM
  if (!restoreScroll || !state || !vertical) return
  restoreScroll = false
  const columns = liveScrollers()
  const active = merge?.b ?? unified
  active?.requestMeasure({
    read: () => state,
    write(position) {
      vertical.scrollTop = position.top
      for (const [index, column] of columns.entries()) column.scrollLeft = position.horizontal[index] ?? 0
    },
  })
}

/** Loads syntax for normal-sized text, then mounts the current read-only comparison in the host. */
async function draw() {
  destroy()
  const request = drawVersion
  await nextTick()
  if (request !== drawVersion || !host.value || !diff.value) return
  const { left, right } = diff.value
  // Large text remains readable without making syntax parsing compete with the diff.
  const syntax = (left.text?.length ?? 0) + (right.text?.length ?? 0) <= 1024 * 1024
    ? await loadLanguage(right.path || left.path || props.target.path).catch(() => null)
    : null
  if (request !== drawVersion || !host.value) return
  const extensions = syntax ? [...readOnly, semanticHighlight, syntax] : readOnly
  if (props.revision?.snapshot && right.kind === 'text') {
    unified = new EditorView({ parent: host.value, doc: right.text ?? '', extensions })
    resumeScroll()
    return
  }
  if ([left.kind, right.kind].some(kind => kind !== 'text' && kind !== 'absent')) return
  if (display.value === 'side') {
    merge = new MergeView({
      parent: host.value, a: { doc: left.text ?? '', extensions },
      // The overview belongs to the target side so there is one map per comparison.
      b: { doc: right.text ?? '', extensions: [...extensions, codeOverview] }, collapseUnchanged,
    })
    count.value = getChunks(merge.b.state)?.chunks.length ?? 0
  } else {
    unified = new EditorView({
      parent: host.value, doc: right.text ?? '',
      extensions: [...extensions, codeOverview, unifiedMergeView({ original: left.text ?? '', mergeControls: false, collapseUnchanged })],
    })
    count.value = getChunks(unified.state)?.chunks.length ?? 0
  }
  resumeScroll()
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

/** Reveals a real changed chunk. With no current location, next starts at the first and previous at the last. */
function navigate(direction: -1 | 1) {
  const view = merge?.b ?? unified
  if (!view || !(direction < 0 ? canPrevious.value : canNext.value)) return
  const next = block.value < 0 ? (direction > 0 ? 0 : count.value - 1) : block.value + direction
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
onBeforeUnmount(() => {
  if (props.viewKey && !props.fixed) {
    const columns = liveScrollers()
    // A fast tab switch can unmount during a renderer rebuild. Preferences still belong to the tab.
    emit('retain', props.viewKey, {
      mode: mode.value,
      display: display.value,
      codec: codec.value,
      top: merge?.dom.scrollTop ?? unified?.scrollDOM.scrollTop ?? props.savedView?.top ?? 0,
      horizontal: columns.length ? columns.map(column => column.scrollLeft) : (props.savedView?.horizontal ?? []),
    })
  }
  version++
  hunkRequest++
  if (!props.fixed) cancelHistory('file', 'diff')
  destroy()
})
</script>

<template>
  <section class="git-diff" aria-label="Git 差异">
    <!-- Headline, renderer tools and version identities each have a stable place in the comparison. -->
    <div class="document-bar git-diff-heading">
      <NIcon :component="FileDiff" />
      <div class="git-diff-file" :title="target.path">
        <strong class="file-name">{{ target.path.split('/').at(-1) }}</strong>
        <small v-if="target.path.includes('/')" class="file-name">{{ target.path.slice(0, target.path.lastIndexOf('/')) }}</small>
      </div>
      <span v-if="revision" class="side-note">{{ revision.snapshot ? '历史快照' : '历史比较' }} · 只读</span>
      <div class="git-diff-file-actions">
        <slot name="review-actions" />
        <NButton v-if="!revision && !fixed" quaternary size="tiny" title="上一个文件" @click="emit('step', -1)">上一文件</NButton>
        <NButton v-if="!revision && !fixed" quaternary size="tiny" title="下一个文件" @click="emit('step', 1)">下一文件</NButton>
        <NButton size="tiny" quaternary aria-label="关闭 Diff" title="关闭 Diff" @click="emit('close')"><NIcon :component="X" /></NButton>
      </div>
    </div>
    <div class="document-bar git-diff-control">
      <div class="git-diff-base">
        <NSelect v-if="!revision && !fixed" v-model:value="mode" size="small" :options="diffModes" class="git-diff-mode" aria-label="比较基线" />
        <span v-else-if="diff && !revision?.snapshot" class="file-name">{{ diff.left.label }} → {{ diff.right.label }}</span>
      </div>
      <div v-if="!revision?.snapshot" class="diff-view-toggle" role="group" aria-label="Diff 视图">
        <NButton v-for="option in displayOptions" :key="option.value" size="small" quaternary
          :aria-pressed="display === option.value" @click="display = option.value">{{ option.label }}</NButton>
      </div>
      <div class="git-diff-hunk-actions">
        <span v-if="count" class="diff-block-count" role="status" :title="count + ' 个差异块'">{{ block < 0 ? count + ' 处差异' : (block + 1) + ' / ' + count }}</span>
        <NButton quaternary size="tiny" :disabled="!canPrevious" title="上一差异" aria-label="上一差异" @click="navigate(-1)"><NIcon :component="ArrowUp" /></NButton>
        <NButton quaternary size="tiny" :disabled="!canNext" title="下一差异" aria-label="下一差异" @click="navigate(1)"><NIcon :component="ArrowDown" /></NButton>
        <NPopover v-if="!fixed" trigger="click" placement="bottom-end" :show-arrow="false">
          <template #trigger><NButton size="small" quaternary title="比较操作" aria-label="比较操作"><NIcon :component="SlidersHorizontal" /></NButton></template>
          <div class="diff-options">
            <NSelect v-if="!fixed" v-model:value="codec" size="small" :options="codecs" clearable placeholder="自动编码" aria-label="比较编码" />
            <NButton v-if="diff && pathFor(target.path) && diff.right.label === 'Working Tree' && diff.right.kind === 'text'" size="small"
              @click="emit('open', pathFor(target.path)!)">打开工作区文件</NButton>
            <NButton v-if="diff && !revision && !fixed && mode === 'working' && git.snapshot.value?.writable && diff.right.kind !== 'large'"
              size="small" :disabled="!!git.action.value || !pathFor(target.path) || dirty.includes(pathFor(target.path) ?? '')"
              @click="discard">处理未暂存改动</NButton>
          </div>
        </NPopover>
        <NButton v-if="diff && hunkAllowed && diff.left.kind === 'text' && diff.right.kind === 'text'" size="tiny"
          @click="openHunks = !openHunks">{{ openHunks ? '收起 Git 差异块' : '查看 Git 差异块' }}</NButton>
      </div>
    </div>
    <!-- Renames need both paths visible. Ordinary comparisons already show the common path in the header. -->
    <div v-if="diff" class="git-diff-identities" :class="{ 'is-unified': revision?.snapshot || display === 'unified' }">
      <span v-if="!revision?.snapshot" :title="[diff.left.path, revision?.left].filter(Boolean).join(' · ')">
        <strong>{{ diff.left.label }}</strong><small v-if="diff.left.path !== diff.right.path">{{ diff.left.path }}</small>
        <small>{{ revision?.left?.slice(0, 12) ?? diff.left.encoding ?? (diff.left.kind === 'absent' ? '无文件' : '') }}</small>
      </span>
      <span :title="[diff.right.path, revision?.right].filter(Boolean).join(' · ')">
        <strong>{{ diff.right.label }}</strong><small v-if="!revision?.snapshot && diff.left.path !== diff.right.path">{{ diff.right.path }}</small>
        <small>{{ revision?.right.slice(0, 12) ?? diff.right.encoding ?? (diff.right.kind === 'absent' ? '无文件' : '') }}</small>
      </span>
    </div>
    <NAlert v-if="error" class="notice" type="warning">{{ error }}</NAlert>
    <div v-if="busy" class="notice" role="status"><BlLoading size="small" /> 正在读取比较版本…</div>
    <div v-else-if="diff && count === 0 && !revision?.snapshot && diff.left.kind === 'text' && diff.right.kind === 'text'"
      class="side-note">当前比较基线没有文本差异</div>
    <div v-if="diff" class="git-diff-metadata">
      <span v-if="kindLabel[diff.left.kind]">{{ diff.left.label }} · {{ kindLabel[diff.left.kind] }}</span>
      <span v-if="kindLabel[diff.right.kind]">{{ diff.right.label }} · {{ kindLabel[diff.right.kind] }}</span>
    </div>
    <div v-if="openHunks" class="git-hunk-list" aria-label="按块暂存">
      <div class="actions">
        <BlLoading v-if="hunkBusy" size="small" />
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
