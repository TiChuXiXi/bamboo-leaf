<script setup lang="ts">
import BlLoading from './BlLoading.vue'
// Use recognizable ref, filter and commit controls without altering Git history selection.
import { Clock3, Copy, GitBranch, Search, SlidersHorizontal, Tag, UserRound, X } from '@lucide/vue'
import FileTypeIcon from './FileTypeIcon.vue'
import { NIcon } from 'naive-ui'
// Present native commit pages, bounded on-screen graph rows, and exact revision navigation.
import { NAlert, NButton, NCheckbox, NDropdown, NInput, NInputNumber, NSelect } from 'naive-ui'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { cancelHistory, historyError, historyRead } from './git-history'
import type { ChangeSet, Commit, CommitDetail, FileHistoryTarget, HistoryChange, RevisionDiff } from './git-history'
import { createGraph, drawGraph, ROW_HEIGHT } from './history-graph'
import type { GraphRow } from './history-graph'
import { diagnostics } from './appearance-client'
import type { Activity } from './appearance-client'

// The details region may override the palette of its neighboring history list.
const props = defineProps<{ repo: string; opened: boolean; generation: number; paletteVersion: string; target?: FileHistoryTarget; detailsStyle?: Record<string, string> }>()
const emit = defineEmits<{ close: []; diff: [target: RevisionDiff]; back: []; manage: [oid: string, operation?: 'cherry_pick' | 'revert' | 'tags'] }>()
const rows = shallowRef<Commit[]>([])
const graphRows = shallowRef<GraphRow[]>([])
const references = ref<string[]>([])
const reference = ref('all')
const writer = ref('')
const search = ref('')
const since = ref('')
const until = ref('')
const fileFilter = ref('')
const follow = ref(false)
const filtersShown = ref(false)
const selected = ref('')
const selectionPath = ref<string | null>(null)
const detail = shallowRef<CommitDetail>()
const compared = shallowRef<ChangeSet>()
const parent = ref<string | null>(null)
const left = ref<string | null>(null)
const right = ref<string | null>(null)
const compareControls = ref(false)
const mergeBase = ref(false)
const list = ref<HTMLElement>()
const canvas = ref<HTMLCanvasElement>()
const scroll = ref(0)
const viewport = ref(220)
const graphWidth = ref(92)
const pageStart = ref(0)
const rowNumber = ref<number | null>(null)
const nextPage = ref<number | null>(null)
const loading = ref(false)
const loadingDetail = ref(false)
const failure = ref('')
const detailFailure = ref('')
const positionalHint = ref('')
const compactPane = ref<'refs' | 'log' | 'detail'>('log')
const activityVisible = ref(false)
const activity = shallowRef<Activity[]>()
const activityError = ref(false)
const refGroups = computed(() => {
  const groups = new Map<string, Array<{ value: string; label: string }>>([
    ['范围', [{ value: 'HEAD', label: '当前 HEAD' }, { value: 'all', label: '所有分支与标签' }]],
  ])
  for (const value of references.value) {
    const parts = value.split('/')
    const group = parts[1] === 'heads' ? '本地分支' : parts[1] === 'tags' ? '标签' : '远程 · ' + (parts[2] ?? '')
    const label = parts.slice(parts[1] === 'remotes' ? 3 : 2).join('/')
    groups.set(group, [...(groups.get(group) ?? []), { value, label }])
  }
  return [...groups]
})
let activityRequest = 0
let reloadOnOpen = false

/** Loads the bounded Git operation log already exposed by local diagnostics for this window. */
async function loadActivity() {
  const id = ++activityRequest
  activityError.value = false
  try {
    const result = await diagnostics()
    if (id === activityRequest) activity.value = result.operations
  } catch { if (id === activityRequest) activityError.value = true }
}

/** Clears the temporary Blame filter and returns to real complete-history pagination. */
function clearAttributionFilter() {
  search.value = ''
  positionalHint.value = ''
  fileFilter.value = ''
  follow.value = false
  reference.value = 'all'
}
const referenceOptions = computed(() => [
  { label: '所有分支与标签', value: 'all' },
  { label: '当前 HEAD', value: 'HEAD' },
  ...references.value.map(value => ({ value, label: value.replace(/^refs\/(heads|remotes|tags)\//, '$1/').replace(/^heads\//, '') })),
])
const comparisonOptions = computed(() => [
  ...referenceOptions.value.slice(2),
  ...rows.value.map(row => ({ value: row.oid, label: row.oid.slice(0, 10) + ' · ' + row.subject })),
])
const sparse = computed(() => !!(writer.value || search.value || since.value || until.value || fileFilter.value))
const visibleStart = computed(() => Math.max(0, Math.floor(scroll.value / ROW_HEIGHT) - 3))
const visibleEnd = computed(() => Math.ceil((scroll.value + viewport.value) / ROW_HEIGHT) + 3)
const visible = computed(() => rows.value.slice(visibleStart.value, visibleEnd.value))
const changes = computed(() => compared.value ?? detail.value?.changes)
const paths = computed(() => {
  const files = changes.value?.files ?? []
  if (compared.value || !selectionPath.value) return files
  return files.filter(file => file.path === selectionPath.value || file.old_path === selectionPath.value)
})
const preferredChange = computed(() => paths.value[0])
// Git can repeat the subject at the start of the full message. The heading already shows it.
const messageBody = computed(() => {
  const commit = detail.value
  const text = commit?.message.trim() ?? ''
  const [first, ...body] = text.split(/\r?\n/)
  return first === commit?.commit.subject ? body.join('\n').trim() : text
})
const filePage = ref(0)
const detailFiles = computed(() => paths.value.slice(filePage.value * 128, (filePage.value + 1) * 128))
let snapshot: string | null = null
let logRequest = 0
let detailRequest = 0
let queryTimer: ReturnType<typeof setTimeout> | undefined
let observer: ResizeObserver | undefined
let frame = 0
let graph = createGraph()

/** Reads a native page and updates only the current view. Keeps a bounded segment of 8,192 rows. */
async function loadPage(offset: number, replace: boolean) {
  const id = ++logRequest
  loading.value = true
  failure.value = ''
  if (replace) {
    snapshot = null
    // Keep the currently displayed page until the replacement request succeeds.
  }
  try {
    const result = await historyRead(props.repo, 'log', {
      reference: reference.value, offset, stamp: snapshot,
      author: writer.value.trim(), text: search.value.trim(), since: since.value.trim(), until: until.value.trim(),
      path: fileFilter.value.trim(), follow: follow.value,
    })
    if (id !== logRequest) return
    snapshot = result.stamp
    if (replace) {
      rows.value = []
      graphRows.value = []
      graph = createGraph()
      pageStart.value = offset
      if (list.value) list.value.scrollTop = 0
      scroll.value = 0
    }
    rows.value = [...rows.value, ...result.rows]
    if (sparse.value) {
      const known = new Set(rows.value.map(row => row.oid))
      graph = createGraph()
      graphRows.value = rows.value.map(row => graph.append(row, known))
    } else {
      graphRows.value = [...graphRows.value, ...result.rows.map(row => graph.append(row))]
    }
    references.value = result.references
    nextPage.value = result.next
    if (!selected.value && rows.value[0]) void selectRow(rows.value[0])
    if (selected.value) {
      const index = rows.value.findIndex(row => row.oid === selected.value)
      if (replace && index >= 0 && list.value) list.value.scrollTop = index * ROW_HEIGHT
      if (index >= 0 && selectionPath.value === null) selectionPath.value = rows.value[index]?.filePath ?? null
    }
  } catch (error) {
    if (id === logRequest) {
      failure.value = historyError(error)
      if (String(error) === 'git_history_changed' && !replace) queueReload()
    }
  } finally {
    if (id === logRequest) loading.value = false
  }
}

/** Cancels the old filter immediately and coalesces typed changes before querying Git. */
function queueReload() {
  logRequest++
  cancelHistory('log')
  if (queryTimer) clearTimeout(queryTimer)
  if (!props.opened) { reloadOnOpen = true; return }
  queryTimer = setTimeout(() => { void loadPage(0, true) }, 150)
}

/** Reads the requested commit or merge parent. Highlights the exact selection even outside the loaded page. */
async function selectCommit(oid: string, filePath: string | null, base: string | null = null) {
  const id = ++detailRequest
  cancelHistory('compare')
  selected.value = oid
  selectionPath.value = filePath
  parent.value = base
  detail.value = undefined
  compared.value = undefined
  detailFailure.value = ''
  loadingDetail.value = true
  try {
    const result = await historyRead(props.repo, 'detail', { oid, parent: base })
    if (id === detailRequest) {
      detail.value = result
      parent.value = result.changes.left
    }
  } catch (error) {
    if (id === detailRequest) detailFailure.value = historyError(error)
  } finally {
    if (id === detailRequest) loadingDetail.value = false
  }
}

/** Selects this displayed real commit and keeps the path returned by the rename-follow query. */
function selectRow(row: Commit) {
  positionalHint.value = ''
  return selectCommit(row.oid, row.filePath)
}

/** Repeats the detail read with the chosen explicit merge parent. */
function selectParent(oid: string) {
  if (selected.value) void selectCommit(selected.value, selectionPath.value, oid)
}

/** Emits the compared paths and exact commit IDs for the workbench's read-only Diff. */
function openDiff(file: HistoryChange) {
  if (!changes.value) return
  emit('diff', {
    repository: props.repo, left: changes.value.left, right: changes.value.right,
    oldPath: file.old_path, path: file.path,
  })
}

/** Emits a single read-only file snapshot at the exact historical path. */
function openSnapshot() {
  const path = selectionPath.value ?? preferredChange.value?.path ?? preferredChange.value?.old_path
  if (!path || !changes.value) return
  const deleted = preferredChange.value?.code === 'D'
  const oid = deleted ? changes.value.left : changes.value.right
  if (oid) emit('diff', { repository: props.repo, left: null, right: oid, oldPath: null, path, snapshot: true })
}

/** Compares the two supplied revisions directly or resolves their merge-base first. */
async function compare() {
  if (!left.value || !right.value) return
  const id = ++detailRequest
  cancelHistory('detail')
  loadingDetail.value = true
  detailFailure.value = ''
  try {
    const result = await historyRead(props.repo, 'compare', { left: left.value, right: right.value, mergeBase: mergeBase.value })
    if (id === detailRequest) compared.value = result
  } catch (error) {
    if (id === detailRequest) detailFailure.value = historyError(error)
  } finally {
    if (id === detailRequest) loadingDetail.value = false
  }
}

/** Sets one comparison endpoint from the selected commit without changing the history filter. */
function setEndpoint(side: 'left' | 'right') {
  if (!selected.value) return
  if (side === 'left') left.value = selected.value
  else right.value = selected.value
  compareControls.value = true
}

/** Copies the full selected hash. Reports clipboard errors in the detail section. */
async function copyHash() {
  try { await navigator.clipboard.writeText(selected.value) }
  catch { detailFailure.value = '无法访问剪贴板。' }
}

/** Moves the list when a page boundary is reached. The next segment starts with a fresh graph frontier. */
function loadNext() {
  const offset = nextPage.value
  if (loading.value || offset === null) return
  void loadPage(offset, rows.value.length >= 8192)
}

/** Jumps to a 1-based record offset for deep history without holding every intervening commit. */
function gotoRow() {
  const target = rowNumber.value
  if (!target || !Number.isSafeInteger(target) || target < 1) return
  const index = target - pageStart.value - 1
  if (index >= 0 && index < rows.value.length && list.value) list.value.scrollTop = index * ROW_HEIGHT
  else void loadPage(target - 1, true)
}

/** Synchronizes the visible rows with the canvas and preloads only near the current page boundary. */
function scrolled() {
  if (!list.value) return
  scroll.value = list.value.scrollTop
  if (scroll.value + viewport.value + ROW_HEIGHT * 8 >= rows.value.length * ROW_HEIGHT) loadNext()
}

/** Redraws the current viewport at the next animation frame using the app's semantic colors. */
function queueDraw() {
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(() => {
    if (!canvas.value) return
    const page = getComputedStyle(canvas.value)
    const palette = ['--accent', '--warning', '--text', '--success', '--muted']
      .map(token => page.getPropertyValue(token).trim()).filter(Boolean)
    drawGraph(canvas.value, graphRows.value.slice(visibleStart.value, visibleEnd.value),
      graphWidth.value, viewport.value, scroll.value - visibleStart.value * ROW_HEIGHT, palette)
  })
}

/** Applies a file-history or Blame jump target, keeping the complete object ID selected. */
function applyTarget() {
  const target = props.target
  if (!target) return
  detailRequest++
  cancelHistory('detail', 'compare')
  if (target.oid) {
    reference.value = 'all'
    search.value = target.oid
    fileFilter.value = ''
    follow.value = false
    positionalHint.value = '归因提交筛选'
    void selectCommit(target.oid, target.path || null)
  } else {
    selected.value = ''
    selectionPath.value = null
    detail.value = undefined
    compared.value = undefined
    fileFilter.value = target.path
    reference.value = 'HEAD'
    follow.value = true
    search.value = ''
    positionalHint.value = ''
  }
  queueReload()
}

watch(() => [reference.value, writer.value, search.value, since.value, until.value, fileFilter.value, follow.value], queueReload)
watch(() => props.generation, () => {
  queueReload()
  if (activityVisible.value && props.opened) void loadActivity()
})
watch(() => props.opened, opened => {
  if (opened) {
    if (reloadOnOpen) { reloadOnOpen = false; queueReload() }
    if (activityVisible.value) void loadActivity()
    return
  }
  reloadOnOpen ||= loading.value
  ++logRequest
  ++activityRequest
  if (queryTimer) clearTimeout(queryTimer)
  cancelHistory('log')
  loading.value = false
})
watch(activityVisible, visible => { if (visible) void loadActivity() })
watch(changes, () => { filePage.value = 0 })
watch(() => props.repo, () => {
  detailRequest++
  cancelHistory('detail', 'compare')
  selected.value = ''
  detail.value = undefined
  compared.value = undefined
  selectionPath.value = null
  left.value = null
  right.value = null
  search.value = ''
  reference.value = 'all'
  fileFilter.value = ''
  follow.value = false
  applyTarget()
  queueReload()
})
watch(() => props.target?.nonce, applyTarget)
watch([scroll, viewport, graphRows, graphWidth, () => props.paletteVersion], queueDraw)
onMounted(async () => {
  await nextTick()
  observer = new ResizeObserver(() => {
    if (!list.value) return
    viewport.value = list.value.clientHeight
    graphWidth.value = Math.max(65, Math.min(104, Math.floor(list.value.clientWidth * 0.20)))
    queueDraw()
  })
  if (list.value) observer.observe(list.value)
  if (props.target) applyTarget()
  else void loadPage(0, true)
})
onBeforeUnmount(() => {
  logRequest++
  detailRequest++
  activityRequest++
  if (queryTimer) clearTimeout(queryTimer)
  observer?.disconnect()
  cancelAnimationFrame(frame)
  cancelHistory('log', 'detail', 'compare')
})
</script>

<template>
  <section class="git-history" aria-label="Git 历史">
    <!-- The parent supplies dock controls so history needs only one main header. -->
    <div class="history-toolbar history-main-toolbar">
      <slot name="heading" />
      <div class="history-view-tabs" aria-label="历史视图">
        <NButton size="small" quaternary :aria-pressed="!activityVisible" @click="activityVisible = false">提交记录</NButton>
        <NButton size="small" quaternary :aria-pressed="activityVisible" @click="activityVisible = true">操作日志</NButton>
      </div>
      <div class="history-query">
        <NSelect v-model:value="reference" size="small" :options="referenceOptions" filterable aria-label="历史引用" />
        <NInput v-model:value="search" size="small" clearable placeholder="搜索提交" aria-label="搜索提交">
          <template #prefix><NIcon :component="Search" /></template>
        </NInput>
      </div>
      <div class="history-commands">
        <NButton size="tiny" quaternary :aria-pressed="filtersShown" aria-label="筛选" title="筛选" @click="filtersShown = !filtersShown"><NIcon :component="SlidersHorizontal" /></NButton>
        <NDropdown trigger="click" :options="[{ label: '比较版本', key: 'compare' }, { label: '刷新历史', key: 'refresh' }]"
          @select="key => key === 'compare' ? (compareControls = !compareControls) : queueReload()">
          <NButton size="tiny" quaternary aria-label="更多历史操作">⋯</NButton>
        </NDropdown>
        <NButton v-if="positionalHint || fileFilter" size="tiny" quaternary @click="clearAttributionFilter">返回完整历史</NButton>
        <NButton size="tiny" quaternary class="history-back" @click="emit('back')">返回当前文件</NButton>
        <slot name="window-actions" />
        <NButton size="tiny" quaternary aria-label="关闭历史" @click="emit('close')"><NIcon :component="X" /></NButton>
      </div>
    </div>
    <div v-if="filtersShown || follow" class="history-toolbar history-filters">
      <NInput v-model:value="writer" size="tiny" clearable placeholder="作者" />
      <NInput v-model:value="since" size="tiny" clearable placeholder="起始日期 (YYYY-MM-DD)" />
      <NInput v-model:value="until" size="tiny" clearable placeholder="截止日期 (YYYY-MM-DD)" />
      <NInput v-model:value="fileFilter" size="tiny" clearable placeholder="仓库相对路径" />
      <NCheckbox v-model:checked="follow" :disabled="!fileFilter" size="small">跟随重命名</NCheckbox>
    </div>
    <div v-if="compareControls" class="history-toolbar history-filters">
      <NSelect v-model:value="left" :options="comparisonOptions" size="tiny" filterable clearable placeholder="左侧提交或引用" />
      <NInput v-model:value="left" size="tiny" placeholder="或输入左侧完整 Hash" />
      <NSelect v-model:value="right" :options="comparisonOptions" size="tiny" filterable clearable placeholder="右侧提交或引用" />
      <NInput v-model:value="right" size="tiny" placeholder="或输入右侧完整 Hash" />
      <NCheckbox v-model:checked="mergeBase" size="small">以共同祖先为左侧</NCheckbox>
      <NButton size="tiny" :disabled="!left || !right" @click="compare">比较</NButton>
    </div>
    <NAlert v-if="failure" type="warning">{{ failure }}</NAlert>
    <div v-if="activityVisible" class="history-activity" aria-label="Git 操作日志">
      <NAlert v-if="activityError" type="warning">暂时无法读取操作日志。</NAlert>
      <p v-else-if="activity && !activity.length" class="side-note">本窗口暂无 Git 操作。</p>
      <div v-for="(item, index) in activity" :key="index" class="diagnostic-event">
        {{ new Date(item.startedAt * 1000).toLocaleTimeString() }} · {{ item.operation }} · {{ item.result }} · {{ item.durationMs }} ms
      </div>
    </div>
    <div v-show="!activityVisible" class="history-compact-nav" aria-label="历史区域">
      <NButton v-for="pane in [{ key: 'refs', label: '分支' }, { key: 'log', label: '提交' }, { key: 'detail', label: '提交详情' }] as const"
        :key="pane.key" size="tiny" quaternary :aria-pressed="compactPane === pane.key" @click="compactPane = pane.key">{{ pane.label }}</NButton>
    </div>
    <div v-show="!activityVisible" class="history-content" :data-pane="compactPane">
      <aside class="history-refs" aria-label="分支与标签">
        <strong class="history-side-title">分支与标签</strong>
        <div v-for="[group, items] in refGroups" :key="group" class="history-ref-group">
          <h3>{{ group }}<small v-if="group !== '范围'">{{ items.length }}</small></h3>
          <NButton v-for="item in items" :key="item.value" quaternary size="tiny" :title="item.value"
            :aria-pressed="reference === item.value" @click="reference = item.value; compactPane = 'log'">
            <template #icon><NIcon :component="group === '标签' ? Tag : GitBranch" /></template>{{ item.label }}
          </NButton>
        </div>
      </aside>
      <div class="history-list-region">
        <div class="history-labels" :style="{ '--graph-width': graphWidth + 'px' }">
          <span>拓扑</span><span>提交说明</span><span>作者</span><span>日期</span><span>Hash</span>
        </div>
        <div class="history-list-frame">
          <div ref="list" class="history-scroll" tabindex="0" aria-label="提交列表" @scroll="scrolled">
            <div v-if="rows.length" :style="{ height: rows.length * ROW_HEIGHT + 'px' }">
              <div :style="{ transform: 'translateY(' + visibleStart * ROW_HEIGHT + 'px)', '--graph-width': graphWidth + 'px' }">
                <button v-for="row in visible" :key="row.oid" type="button" class="history-row"
                  :data-commit="row.oid" :aria-pressed="row.oid === selected" :style="{ height: ROW_HEIGHT + 'px' }"
                  @click="selectRow(row)" @contextmenu.prevent="selectRow(row)">
                  <span /><span :title="row.subject"><small v-if="row.refs" class="history-ref">{{ row.refs }}</small>{{ row.subject }}</span>
                  <span :title="row.author">{{ row.author }}</span><span :title="row.date">{{ row.date.slice(0, 10) }}</span>
                  <code :title="row.oid">{{ row.oid.slice(0, 9) }}</code>
                </button>
              </div>
            </div>
            <div v-else-if="loading" class="history-skeleton" role="status" aria-label="正在读取提交">
              <!-- Placeholder rows reserve the list while its first page is loading. -->
              <span v-for="index in 6" :key="index" />
            </div>
            <div v-else class="notice">没有符合条件的提交</div>
          </div>
          <canvas ref="canvas" class="history-canvas" :style="{ width: graphWidth + 'px', height: viewport + 'px' }" aria-hidden="true" />
        </div>
        <div class="history-toolbar history-footer">
          <span>{{ rows.length ? (pageStart + 1) + '–' + (pageStart + rows.length) : '0' }}</span>
          <NButton size="tiny" quaternary :disabled="nextPage === null || loading" @click="loadNext">下一页</NButton>
          <NInputNumber v-model:value="rowNumber" size="tiny" :min="1" :show-button="false" placeholder="记录序号" />
          <NButton size="tiny" quaternary :disabled="!rowNumber || loading" @click="gotoRow">跳转</NButton>
          <BlLoading v-if="loading" size="small" />
          <span v-if="sparse || pageStart" class="side-note">筛选或分页边界</span>
        </div>
      </div>
      <aside class="history-details" :style="detailsStyle" aria-label="提交详情">
        <NAlert v-if="detailFailure" type="warning">{{ detailFailure }}</NAlert>
        <BlLoading v-if="loadingDetail" />
        <template v-if="detail || compared">
          <div v-if="positionalHint" class="side-note">{{ positionalHint }}</div>
          <template v-if="detail && !compared">
            <div class="history-detail-heading"><strong>{{ detail.commit.subject }}</strong></div>
            <div class="history-meta">
              <span><NIcon :component="Copy" /><code :title="detail.commit.oid">{{ detail.commit.oid }}</code></span>
              <span><NIcon :component="UserRound" />{{ detail.commit.author }}</span>
              <span><NIcon :component="Clock3" /><time :datetime="detail.commit.date" :title="detail.commit.date">{{ detail.commit.date.replace('T', ' ').slice(0, 16) }}</time></span>
              <span v-if="detail.commit.refs" class="history-meta-refs" :title="detail.commit.refs"><NIcon :component="GitBranch" /><span class="file-name">{{ detail.commit.refs }}</span></span>
            </div>
            <pre v-if="messageBody" class="history-message">{{ messageBody }}</pre>
            <NSelect v-if="detail.commit.parents.length > 1" :value="parent" size="tiny" aria-label="比较父提交"
              :options="detail.commit.parents.map((value, index) => ({ value, label: '父提交 ' + (index + 1) + ' · ' + value }))"
              @update:value="selectParent" />
          </template>
          <template v-if="compared">
            <div class="history-detail-heading"><strong>两版本比较</strong><code>{{ compared.left }} → {{ compared.right }}</code></div>
            <NButton size="tiny" quaternary @click="compared = undefined">返回提交详情</NButton>
          </template>
          <div v-if="paths.length" class="history-file-list">
            <div class="history-toolbar">
              <strong>变更文件（{{ paths.length }}）</strong>
              <NButton v-if="paths.length > 128" size="tiny" quaternary :disabled="filePage === 0" @click="filePage--">上一组</NButton>
              <NButton v-if="paths.length > 128" size="tiny" quaternary :disabled="(filePage + 1) * 128 >= paths.length" @click="filePage++">下一组</NButton>
            </div>
            <NButton v-for="file in detailFiles" :key="(file.path ?? '') + '|' + (file.old_path ?? '')"
              size="tiny" quaternary class="history-change" @click="openDiff(file)">
              <FileTypeIcon :path="file.path ?? file.old_path ?? ''" />
              <span class="history-file-path">{{ file.code }} · {{ file.old_path && file.path && file.old_path !== file.path ? file.old_path + ' → ' + file.path : (file.path ?? file.old_path) }}</span>
            </NButton>
          </div>
          <div v-else class="side-note">此比较范围内没有文件变更</div>
          <!-- Keep file-level actions next to the files and expose secondary commit commands below. -->
          <template v-if="detail && !compared">
            <div class="history-toolbar history-detail-actions">
              <NButton size="tiny" quaternary @click="copyHash">复制 Hash</NButton>
              <NDropdown trigger="click" :options="[{ label: '拣选提交', key: 'cherry_pick' }, { label: '反向提交', key: 'revert' }, { label: '创建标签', key: 'tags' }]"
                @select="key => detail && emit('manage', detail.commit.oid, key)">
                <NButton size="tiny" quaternary>对该提交执行 Git 操作</NButton>
              </NDropdown>
              <NButton size="tiny" quaternary @click="setEndpoint('left')">设为左侧</NButton>
              <NButton size="tiny" quaternary @click="setEndpoint('right')">设为右侧</NButton>
              <NButton v-if="selectionPath || preferredChange" size="tiny" quaternary @click="openSnapshot">查看文件快照</NButton>
            </div>
            <div v-if="detail.commit.parents.length === 0" class="side-note">根提交 · 空树</div>
            <NButton v-if="detail.commit.parents.length === 1" text size="tiny"
              @click="selectCommit(detail.commit.parents[0]!, null)">查看父提交 {{ detail.commit.parents[0]?.slice(0, 12) }}</NButton>
          </template>
        </template>
      </aside>
    </div>
  </section>
</template>
