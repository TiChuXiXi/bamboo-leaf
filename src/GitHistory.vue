<!-- Render real Git references, virtualized history graph and read-only version details. -->
<script setup lang="ts">
import BlLoading from './BlLoading.vue'
import { CircleCheck, Clock3, Copy, Folder, GitBranch, GitCommitHorizontal, Search, SlidersHorizontal, Tag, UserRound, X } from '@lucide/vue'
import FileTypeIcon from './FileTypeIcon.vue'
import { NIcon } from 'naive-ui'
// Present native commit pages, bounded on-screen graph rows, and exact revision navigation.
import { NAlert, NButton, NCheckbox, NDropdown, NInput, NInputNumber, NSelect, NSplit, NTree } from 'naive-ui'
import type { TreeOption } from 'naive-ui'
import { filterTree, insertTreeLeaf, treeGroup } from './git-tree'
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { cancelHistory, historyError, historyRead } from './git-history'
import type { ChangeSet, Commit, CommitDetail, FileHistoryTarget, HistoryChange, HistoryReference, HistoryNavigation, RevisionDiff } from './git-history'
import { createGraph, DEFAULT_GRAPH_WIDTH, drawGraph, GRAPH_LANE_WIDTH, requiredGraphWidth, ROW_HEIGHT } from './history-graph'
import type { GraphRow } from './history-graph'
import { diagnostics } from './appearance-client'
import type { Activity } from './appearance-client'

// The details region may override the palette of its neighboring history list.
const props = defineProps<{ repo: string; repositoryRoot?: string; remotes?: string[]; branch?: string | null; opened: boolean; generation: number; paletteVersion: string; target?: FileHistoryTarget; navigation?: HistoryNavigation; detailsStyle?: Record<string, string> }>()
const emit = defineEmits<{ close: []; diff: [target: RevisionDiff]; back: []; refMenu: [reference: string, event: MouseEvent]; manage: [oid: string, operation?: 'cherry_pick' | 'revert' | 'tags'] }>()
const rows = shallowRef<Commit[]>([])
const graphRows = shallowRef<GraphRow[]>([])
// An absent snapshot is still loading; an empty snapshot is a verified Git result.
const references = shallowRef<HistoryReference[]>()
const pathLimited = ref(false)
const reference = ref('all')
const excludedRef = ref<string>()
const writer = ref('')
const search = ref('')
const since = ref('')
const until = ref('')
const fileFilter = ref('')
const follow = ref(false)
const filtersShown = defineModel<boolean>('filtersShown', { required: true })
const refSearch = ref('')
const refsPane = ref<HTMLElement>()
const expandedRefs = ref<Array<string | number>>(['local', 'remote'])
// Keep reference rows compact without changing tree density elsewhere in the workbench.
const referenceTreeTheme = { nodeHeight: '20px', nodeWrapperPadding: '0', fontSize: '13px', lineHeight: '1.35' }
const detailLayout = ref(0.53)
const detailTree = ref(false)
const selectedFile = shallowRef<HistoryChange>()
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
const columnHeaders = ref<HTMLElement>()
const canvas = ref<HTMLCanvasElement>()
const scroll = ref(0)
const viewport = ref(220)
const graphLimit = ref(DEFAULT_GRAPH_WIDTH)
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
const currentRef = computed(() => props.branch ? 'refs/heads/' + props.branch : 'HEAD')
const referenceTree = computed<TreeOption[]>(() => {
  const local: TreeOption[] = []
  const tags: TreeOption[] = []
  const remotes = new Map<string, { rows: TreeOption[]; count: number }>()
  let localCount = 0
  let tagCount = 0
  for (const item of references.value ?? []) {
    const [_, kind, ...parts] = item.name.split('/')
    const label = parts.at(-1) ?? item.name
    const leaf = { key: item.name, fullName: item.name, label: item.symbolic
      ? label + ' → ' + item.symbolic.split('/').slice(3).join('/') : label }
    if (kind === 'heads') {
      insertTreeLeaf(local, 'local', parts.slice(0, -1), leaf)
      localCount++
    } else if (kind === 'tags') {
      insertTreeLeaf(tags, 'tags', parts.slice(0, -1), leaf)
      tagCount++
    } else if (kind === 'remotes') {
      const short = parts.join('/')
      const remote = props.remotes?.filter(name => short.startsWith(name + '/')).sort((a, b) => b.length - a.length)[0] ?? parts[0] ?? ''
      const group = remotes.get(remote) ?? { rows: [], count: 0 }
      insertTreeLeaf(group.rows, 'remote/' + remote, short.slice(remote.length + 1).split('/').slice(0, -1), leaf)
      group.count++
      remotes.set(remote, group)
    }
  }
  const remoteGroups = [...remotes].map(([name, group]) => treeGroup('remote/' + name, name, group.rows, group.count))
  return [
    { key: 'all', label: '全部提交' },
    treeGroup('local', '本地分支', local, localCount),
    treeGroup('remote', '远程分支', remoteGroups, [...remotes.values()].reduce((sum, group) => sum + group.count, 0)),
    treeGroup('tags', '标签', tags, tagCount),
  ]
})
const decorations = computed(() => {
  const byCommit = new Map<string, HistoryReference[]>()
  for (const item of references.value ?? []) {
    // The symbolic alias has its own tree entry. Decorating with both aliases would repeat the target.
    if (item.symbolic) continue
    const entries = byCommit.get(item.oid) ?? []
    entries.push(item)
    byCommit.set(item.oid, entries)
  }
  return byCommit
})
const followAllowed = computed(() => !!fileFilter.value.trim() && !/[\\/]$/.test(fileFilter.value.trim()) && reference.value !== 'all')
const filterCount = computed(() => [writer.value, since.value, until.value, fileFilter.value,
  follow.value && followAllowed.value].filter(Boolean).length)
const commitActions = computed(() => [
  { label: '复制完整提交编号', key: 'copy' },
  { label: '查看文件快照', key: 'snapshot', disabled: !selectedFile.value && !preferredChange.value && !selectionPath.value },
  { label: '设为左侧', key: 'left' },
  { label: '设为右侧', key: 'right' },
  { label: '应用指定提交', key: 'cherry_pick' },
  { label: '新建提交撤销该修改', key: 'revert' },
  { label: '创建版本标签', key: 'tags' },
] as const)
const contextMenu = ref<{ x: number; y: number }>()

/** Selects a real ref as a history query. Folder clicks expand without making a Git write. */
function selectReference(keys: Array<string | number>, options: Array<TreeOption | null>) {
  if (!keys.length || options[0]?.children || typeof keys[0] !== 'string') return
  excludedRef.value = undefined
  reference.value = keys[0]
  compactPane.value = 'log'
}

/** Returns accessible full ref labels and the existing context action. Does not select or change a ref. */
function refNodeProps({ option }: { option: TreeOption }) {
  const key = option.key
  if (typeof key !== 'string' || typeof option.fullName !== 'string') return {}
  return {
    'aria-label': String(option.label) + ' · ' + option.fullName,
    'aria-current': key === currentRef.value ? 'true' as const : undefined,
    onContextmenu: key.startsWith('refs/') ? (event: MouseEvent) => {
      event.preventDefault()
      emit('refMenu', key, event)
    } : undefined,
  }
}

/** Expands the current branch's folder path so its marker is visible without changing the history scope. */
function revealCurrentRef() {
  const parts = props.branch?.split('/').slice(0, -1) ?? []
  expandedRefs.value = [...new Set([...expandedRefs.value, 'local', ...parts.map((_, i) => 'local/' + parts.slice(0, i + 1).join('/'))])]
}

watch(() => props.branch, revealCurrentRef, { immediate: true })

/** Clears branch search, scopes the log to the current ref, and scrolls its leaf into view when attached. */
async function locateCurrent() {
  refSearch.value = ''
  excludedRef.value = undefined
  reference.value = currentRef.value
  revealCurrentRef()
  await nextTick()
  refsPane.value?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
}

/** Shows the commit timestamp in the user's local timezone, matching the date filters. */
const localDayAndTime = new Intl.DateTimeFormat('sv-SE', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
/** Formats a native Git timestamp. Falls back to the original timestamp if it cannot be parsed. */
function logTime(value: string) {
  const parsed = new Date(value)
  return Number.isNaN(parsed.valueOf()) ? value : localDayAndTime.format(parsed)
}

/** Returns a compact text label for a tree option, with truncation for real refs. No side effects. */
function renderReference({ option }: { option: TreeOption }) {
  const label = String(option.label)
  return typeof option.fullName === 'string' ? h('span', { class: 'file-name' }, label) : label
}

/** Returns a decorative icon for a tree option. The node itself exposes checkout state to assistive technology. */
function renderReferenceIcon({ option }: { option: TreeOption }) {
  let icon = Folder
  if (option.key === currentRef.value) icon = CircleCheck
  else if (option.key === 'all') icon = GitCommitHorizontal
  else if (typeof option.fullName === 'string') icon = option.fullName.startsWith('refs/tags/') ? Tag : GitBranch
  return h(icon, { class: 'history-ref-icon', size: 13, 'aria-hidden': 'true' })
}

/** Clears explicit query conditions while keeping the selected history scope. */
function clearFilters() {
  writer.value = ''
  since.value = ''
  until.value = ''
  fileFilter.value = ''
  search.value = ''
  follow.value = false
  positionalHint.value = ''
}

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
  excludedRef.value = undefined
  reference.value = 'all'
}
const referenceOptions = computed(() => [
  { label: '所有分支与标签', value: 'all' },
  { label: '当前 HEAD', value: 'HEAD' },
  ...(references.value ?? []).map(({ name }) => ({ value: name, label: name.replace(/^refs\/(heads|remotes|tags)\//, '$1/').replace(/^heads\//, '') })),
])
const comparisonOptions = computed(() => [
  ...referenceOptions.value.slice(2),
  ...rows.value.map(row => ({ value: row.oid, label: row.oid.slice(0, 10) + ' · ' + row.subject })),
])
const sparse = computed(() => !!(writer.value || search.value || since.value || until.value || fileFilter.value))
const visibleStart = computed(() => Math.max(0, Math.floor(scroll.value / ROW_HEIGHT) - 3))
const visibleEnd = computed(() => Math.ceil((scroll.value + viewport.value) / ROW_HEIGHT) + 3)
const visible = computed(() => rows.value.slice(visibleStart.value, visibleEnd.value))
const visibleGraph = computed(() => graphRows.value.slice(visibleStart.value, visibleEnd.value))
// Size each subject independently, while the common canvas spans the widest visible row.
const visibleGraphWidths = computed(() => visibleGraph.value.map(row => Math.min(requiredGraphWidth(row), graphLimit.value)))
const canvasWidth = computed(() => Math.max(DEFAULT_GRAPH_WIDTH, ...visibleGraphWidths.value))
const changes = computed(() => compared.value ?? detail.value?.changes)
const paths = computed(() => {
  const files = changes.value?.files ?? []
  if (compared.value || !selectionPath.value) return files
  return files.filter(file => file.path === selectionPath.value || file.old_path === selectionPath.value)
})
const preferredChange = computed(() => selectedFile.value ?? paths.value[0])
// Git can repeat the subject at the start of the full message. The heading already shows it.
const messageBody = computed(() => {
  const commit = detail.value
  const text = commit?.message.trim() ?? ''
  const [first, ...body] = text.split(/\r?\n/)
  return first === commit?.commit.subject ? body.join('\n').trim() : text
})
const filePage = ref(0)
const detailFiles = computed(() => paths.value.slice(filePage.value * 128, (filePage.value + 1) * 128))
const fileTree = computed<TreeOption[]>(() => {
  const nodes: TreeOption[] = []
  for (const [index, file] of detailFiles.value.entries()) {
    const path = file.path ?? file.old_path ?? ''
    const parts = path.split('/')
    insertTreeLeaf(nodes, 'files', parts.slice(0, -1), { key: index, label: file.code + ' · ' + parts.at(-1), fullName: path })
  }
  return nodes
})

/** Selects the exact changed file and reserves opening its Diff for a double click. */
function fileNodeProps({ option }: { option: TreeOption }) {
  const file = typeof option.key === 'number' ? detailFiles.value[option.key] : undefined
  if (!file) return {}
  return {
    onClick: () => { selectedFile.value = file },
    onDblclick: () => openDiff(file),
    onKeydown: (event: KeyboardEvent) => { if (event.key === 'Enter') openDiff(file) },
  }
}

/** Dispatches the explicit action selected from a commit's context menu. */
function commitCommand(key: string) {
  contextMenu.value = undefined
  if (key === 'copy') void copyHash()
  else if (key === 'snapshot') openSnapshot()
  else if (key === 'left' || key === 'right') setEndpoint(key)
  else if (selected.value && (key === 'cherry_pick' || key === 'revert' || key === 'tags')) emit('manage', selected.value, key)
}

/** Opens a commit's action menu at the pointer and starts the ordinary selection read. */
function showCommitMenu(event: MouseEvent, row: Commit) {
  void selectRow(row)
  contextMenu.value = { x: event.clientX, y: event.clientY }
}
let snapshot: string | null = null
let logRequest = 0
let detailRequest = 0
let queryTimer: ReturnType<typeof setTimeout> | undefined
let observer: ResizeObserver | undefined
let palette: string[] = []
let graph = createGraph()

/** Reads a native page and updates only the current view. Keeps a bounded segment of 8,192 rows. */
async function loadPage(offset: number, replace: boolean) {
  const id = ++logRequest
  loading.value = true
  failure.value = ''
  if (replace) {
    snapshot = null
    nextPage.value = null
    // Keep the currently displayed page until the replacement request succeeds.
  }
  try {
    const result = await historyRead(props.repo, 'log', {
      reference: reference.value, exclude: excludedRef.value, offset, stamp: snapshot,
      author: writer.value.trim(), text: search.value.trim(), since: since.value.trim(), until: until.value.trim(),
      path: fileFilter.value, follow: follow.value && followAllowed.value,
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
    pathLimited.value = result.pathLimited
    // Git's verified edges follow the display order, including a child whose timestamp is older than its parent.
    graphRows.value = [...graphRows.value, ...result.graph.map((links, index) => graph.append(result.rows[index]!.oid, links))]
    references.value = result.references
    nextPage.value = result.next
    if (replace && !positionalHint.value && !rows.value.some(row => row.oid === selected.value)) {
      if (rows.value[0]) void selectRow(rows.value[0])
      else {
        ++detailRequest
        cancelHistory('detail', 'compare')
        selected.value = ''
        detail.value = undefined
        compared.value = undefined
        loadingDetail.value = false
      }
    }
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
  queryTimer = undefined
  if (!props.opened) { reloadOnOpen = true; return }
  queryTimer = setTimeout(() => {
    queryTimer = undefined
    void loadPage(0, true)
  }, 150)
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
async function copyHash(oid = selected.value) {
  try { await navigator.clipboard.writeText(oid) }
  catch { detailFailure.value = '无法访问剪贴板。' }
}

/** Moves the list when a page boundary is reached. The next segment starts with a fresh graph frontier. */
function loadNext() {
  const offset = nextPage.value
  if (queryTimer || loading.value || offset === null) return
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

/** Paints the overscanned rows into their own scrolling layer. Palette reads happen on theme changes. */
function paintGraph() {
  if (!canvas.value) return
  if (!palette.length) {
    const style = getComputedStyle(canvas.value)
    palette = ['--accent', '--warning', '--text', '--success', '--muted']
      .map(token => style.getPropertyValue(token).trim()).filter(Boolean)
  }
  drawGraph(canvas.value, visibleGraph.value, canvasWidth.value, visible.value.length * ROW_HEIGHT, palette)
}

/** Applies a file-history or Blame jump target, keeping the complete object ID selected. */
function applyTarget() {
  const target = props.target
  if (!target) return
  excludedRef.value = undefined
  detailRequest++
  cancelHistory('detail', 'compare')
  if (target.oid) {
    reference.value = 'all'
    search.value = target.oid
    fileFilter.value = ''
    follow.value = false
    positionalHint.value = '已定位到该行提交'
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

/** Routes a branch comparison or a two-tip range to the existing history workflow. */
function applyNavigation() {
  const target = props.navigation
  if (!target) return
  if ('reference' in target) {
    clearFilters()
    excludedRef.value = target.exclude
    reference.value = target.reference
    compactPane.value = 'log'
    queueReload()
  } else {
    left.value = target.left
    right.value = target.right
    mergeBase.value = false
    compareControls.value = true
    compactPane.value = 'detail'
    void compare()
  }
}

watch(() => [reference.value, excludedRef.value, writer.value, search.value, since.value, until.value, fileFilter.value, follow.value], queueReload)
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
  queryTimer = undefined
  cancelHistory('log')
  loading.value = false
})
watch(activityVisible, visible => { if (visible) void loadActivity() })
watch(changes, () => { filePage.value = 0; selectedFile.value = undefined })
watch(filePage, () => { selectedFile.value = undefined })
watch(followAllowed, allowed => { if (!allowed) follow.value = false })
watch(() => props.repo, () => {
  detailRequest++
  cancelHistory('detail', 'compare')
  selected.value = ''
  detail.value = undefined
  compared.value = undefined
  selectionPath.value = null
  left.value = null
  right.value = null
  rows.value = []
  graphRows.value = []
  references.value = undefined
  nextPage.value = null
  clearFilters()
  excludedRef.value = undefined
  reference.value = 'all'
  applyTarget()
  queueReload()
})
watch(() => props.target?.nonce, applyTarget)
watch(() => props.navigation?.nonce, applyNavigation)
watch(() => props.paletteVersion, () => { palette = [] }, { flush: 'sync' })
watch([canvas, visibleGraph, canvasWidth, () => props.paletteVersion], paintGraph, { flush: 'post' })
onMounted(async () => {
  await nextTick()
  observer = new ResizeObserver(() => {
    if (!list.value) return
    viewport.value = list.value.clientHeight
    // Leave room for the real fixed columns and a readable start to the subject in narrow windows.
    const columns = columnHeaders.value?.querySelectorAll<HTMLElement>('.history-fixed-column') ?? []
    const fixedWidth = Array.from(columns).reduce((width, cell) => width + cell.offsetWidth, 0)
    const room = list.value.clientWidth - fixedWidth - 84
    graphLimit.value = Math.max(DEFAULT_GRAPH_WIDTH, Math.floor(room / GRAPH_LANE_WIDTH) * GRAPH_LANE_WIDTH)
  })
  if (list.value) observer.observe(list.value)
  if (props.target) applyTarget()
  else if (props.navigation && 'reference' in props.navigation) applyNavigation()
  else {
    void loadPage(0, true)
    if (props.navigation) applyNavigation()
  }
})
onBeforeUnmount(() => {
  logRequest++
  detailRequest++
  activityRequest++
  if (queryTimer) clearTimeout(queryTimer)
  observer?.disconnect()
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
        <NSelect :value="reference" size="small" :options="referenceOptions" filterable aria-label="历史引用"
          @update:value="value => { excludedRef = undefined; reference = value }" />
        <NInput v-model:value="search" size="small" clearable placeholder="搜索提交" aria-label="搜索提交">
          <template #prefix><NIcon :component="Search" /></template>
        </NInput>
      </div>
      <div class="history-commands">
        <NButton size="tiny" quaternary :aria-pressed="filtersShown" aria-label="筛选" title="筛选" @click="filtersShown = !filtersShown"><NIcon :component="SlidersHorizontal" />{{ filterCount || '' }}</NButton>
        <NDropdown trigger="click" :options="[{ label: '比较版本', key: 'compare' }, { label: '刷新历史', key: 'refresh' }]"
          @select="key => key === 'compare' ? (compareControls = !compareControls) : queueReload()">
          <NButton size="tiny" quaternary aria-label="更多历史操作">⋯</NButton>
        </NDropdown>
        <NButton v-if="positionalHint || fileFilter || excludedRef" size="tiny" quaternary @click="clearAttributionFilter">返回完整历史</NButton>
        <NButton size="tiny" quaternary class="history-back" @click="emit('back')">返回当前文件</NButton>
        <slot name="window-actions" />
        <NButton size="tiny" quaternary aria-label="关闭历史" @click="emit('close')"><NIcon :component="X" /></NButton>
      </div>
    </div>
    <div v-if="filtersShown" class="history-toolbar history-filters">
      <NInput v-model:value="writer" size="tiny" clearable placeholder="作者" />
      <NInput v-model:value="since" size="tiny" clearable placeholder="起始日期 (YYYY-MM-DD)" />
      <NInput v-model:value="until" size="tiny" clearable placeholder="截止日期 (YYYY-MM-DD)" />
      <NInput v-model:value="fileFilter" size="tiny" clearable placeholder="仓库相对路径" />
      <NCheckbox v-model:checked="follow" :disabled="!followAllowed" size="small"
        :aria-describedby="!followAllowed ? 'history-follow-hint' : undefined">跟随重命名</NCheckbox>
      <small v-if="!followAllowed" id="history-follow-hint" class="side-note">选择引用并填写文件路径后可用</small>
      <NButton size="tiny" quaternary :disabled="!filterCount && !search" @click="clearFilters">清除筛选</NButton>
    </div>
    <div v-if="compareControls" class="history-toolbar history-filters">
      <NSelect v-model:value="left" :options="comparisonOptions" size="tiny" filterable clearable placeholder="左侧提交或引用" />
      <NInput v-model:value="left" size="tiny" placeholder="或输入左侧完整 Hash" />
      <NSelect v-model:value="right" :options="comparisonOptions" size="tiny" filterable clearable placeholder="右侧提交或引用" />
      <NInput v-model:value="right" size="tiny" placeholder="或输入右侧完整 Hash" />
      <NCheckbox v-model:checked="mergeBase" size="small">以共同祖先为左侧</NCheckbox>
      <NButton size="tiny" :disabled="!left || !right" @click="compare">比较</NButton>
    </div>
    <div v-if="excludedRef" class="history-toolbar side-note">比较 {{ reference }} 与 {{ excludedRef }}，显示前者独有的提交</div>
    <NAlert v-if="failure" type="warning">
      {{ failure }} <NButton size="tiny" quaternary @click="queueReload">重新读取</NButton>
    </NAlert>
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
      <aside ref="refsPane" class="history-refs" aria-label="分支与标签">
        <div class="history-ref-header">
          <strong class="history-side-title file-name" :aria-description="repositoryRoot">{{ repo || '当前仓库' }}</strong>
          <NButton size="tiny" quaternary :aria-label="branch ? '定位当前分支' : '定位当前提交'" @click="locateCurrent"><NIcon :component="GitBranch" /></NButton>
        </div>
        <NInput v-model:value="refSearch" size="tiny" clearable placeholder="搜索分支或标签" aria-label="搜索分支或标签" />
        <!-- Checkout and refs can arrive separately; skip transitions for branches missing from the current tree. -->
        <NTree v-if="references" v-model:expanded-keys="expandedRefs" :animated="false" block-line expand-on-click
          :indent="14" :theme-overrides="referenceTreeTheme" :data="referenceTree" :pattern="refSearch.trim()"
          :filter="filterTree" :selected-keys="[reference]" :node-props="refNodeProps" :render-label="renderReference"
          :render-prefix="renderReferenceIcon" @update:selected-keys="selectReference" />
        <span v-else-if="loading" class="side-note" role="status">正在读取分支与标签…</span>
      </aside>
      <div class="history-list-region" :style="{ '--graph-width': DEFAULT_GRAPH_WIDTH + 'px' }">
        <div ref="columnHeaders" class="history-labels">
          <span class="history-fixed-column" aria-label="提交时间，从新到旧">提交时间 ↓</span><span>拓扑</span><span>提交说明</span>
          <span class="history-fixed-column">作者</span><span class="history-fixed-column">编号</span>
        </div>
        <div class="history-list-frame">
          <div ref="list" class="history-scroll" tabindex="0" aria-label="提交列表" @scroll="scrolled">
            <div v-if="rows.length" :style="{ height: rows.length * ROW_HEIGHT + 'px' }">
              <div :style="{ transform: 'translateY(' + visibleStart * ROW_HEIGHT + 'px)' }">
                <div v-for="(row, index) in visible" :key="row.oid" role="button" tabindex="0" class="history-row"
                  :data-commit="row.oid" :aria-pressed="row.oid === selected"
                  :style="{ height: ROW_HEIGHT + 'px', '--graph-width': (visibleGraphWidths[index] ?? DEFAULT_GRAPH_WIDTH) + 'px' }"
                  @click="selectRow(row)" @keydown.enter.self="selectRow(row)" @keydown.space.self.prevent="selectRow(row)"
                  @contextmenu.prevent="showCommitMenu($event, row)">
                  <time :datetime="row.date">{{ logTime(row.date) }}</time>
                  <span aria-hidden="true" />
                  <span class="history-subject">
                    <span class="file-name">{{ row.subject }}</span>
                    <small v-if="decorations.has(row.oid)" class="history-ref">
                      {{ decorations.get(row.oid)?.map(item => item.name.replace(/^refs\/(heads|remotes|tags)\//, '')).join(' · ') }}
                    </small>
                  </span>
                  <span>{{ row.author }}</span>
                  <button class="history-hash" type="button" aria-label="复制提交编号" @click.stop="copyHash(row.oid)">{{ row.oid.slice(0, 9) }}</button>
                </div>
                <!-- The graph and rows share a scroll layer, so they move together between paints. -->
                <canvas ref="canvas" class="history-canvas"
                  :style="{ width: canvasWidth + 'px', height: visible.length * ROW_HEIGHT + 'px' }" aria-hidden="true" />
              </div>
            </div>
            <div v-else-if="loading" class="history-skeleton" role="status" aria-label="正在读取提交">
              <!-- Placeholder rows reserve the list while its first page is loading. -->
              <span v-for="index in 6" :key="index" />
            </div>
            <div v-else class="notice">没有符合条件的提交</div>
          </div>
        </div>
        <div class="history-toolbar history-footer">
          <span>{{ rows.length ? (pageStart + 1) + '–' + (pageStart + rows.length) : '0' }}</span>
          <NButton size="tiny" quaternary :disabled="nextPage === null || loading" @click="loadNext">{{ failure ? '重试' : '加载更多' }}</NButton>
          <NInputNumber v-model:value="rowNumber" size="tiny" :min="1" :show-button="false" placeholder="记录序号" />
          <NButton size="tiny" quaternary :disabled="!rowNumber || loading" @click="gotoRow">跳转</NButton>
          <BlLoading v-if="loading" size="small" />
          <span v-if="pathLimited && !fileFilter" class="side-note">仅显示已打开目录内的提交</span>
          <span v-if="sparse || excludedRef || pathLimited || pageStart" class="side-note">虚线表示当前筛选或分页范围外的父提交</span>
        </div>
      </div>
      <aside class="history-details" :style="detailsStyle" aria-label="提交详情">
        <NAlert v-if="detailFailure" type="warning">{{ detailFailure }}</NAlert>
        <BlLoading v-if="loadingDetail" />
        <NSplit v-if="detail || compared" class="history-detail-split" direction="vertical" v-model:size="detailLayout" :min="0.24" :max="0.76">
          <template #1>
            <section class="history-detail-files" aria-label="提交变更文件">
              <div class="history-toolbar history-detail-bar">
                <strong>变更文件（{{ paths.length }}）</strong>
                <NButton size="tiny" quaternary :aria-pressed="detailTree" @click="detailTree = !detailTree">{{ detailTree ? '列表' : '目录树' }}</NButton>
                <NButton v-if="paths.length > 128" size="tiny" quaternary :disabled="filePage === 0" @click="filePage--">上一组</NButton>
                <NButton v-if="paths.length > 128" size="tiny" quaternary :disabled="(filePage + 1) * 128 >= paths.length" @click="filePage++">下一组</NButton>
              </div>
              <div v-if="!paths.length" class="side-note">此比较范围内没有文件变更</div>
              <NTree v-else-if="detailTree" block-line expand-on-click :data="fileTree" :node-props="fileNodeProps" />
              <div v-else class="history-file-list">
                <NButton v-for="file in detailFiles" :key="(file.path ?? '') + '|' + (file.old_path ?? '')"
                  size="tiny" quaternary class="history-change" :aria-pressed="selectedFile === file" @click="selectedFile = file"
                  @dblclick="openDiff(file)" @keydown.enter.stop="openDiff(file)">
                  <FileTypeIcon :path="file.path ?? file.old_path ?? ''" />
                  <span class="history-file-path">{{ file.code }} · {{ file.old_path && file.path && file.old_path !== file.path ? file.old_path + ' → ' + file.path : (file.path ?? file.old_path) }}</span>
                </NButton>
              </div>
            </section>
          </template>
          <template #2>
            <section class="history-detail-info" aria-label="提交说明与资料">
              <div class="history-toolbar history-detail-bar">
                <strong>{{ compared ? '两版本比较' : '提交详情' }}</strong>
                <NDropdown v-if="detail && !compared" trigger="click" :options="[...commitActions]" @select="commitCommand">
                  <NButton size="tiny" quaternary aria-label="提交操作" title="提交操作">⋯</NButton>
                </NDropdown>
                <NButton v-if="compared" size="tiny" quaternary @click="compared = undefined">返回提交详情</NButton>
              </div>
              <code v-if="compared" class="history-compare-ids">{{ compared.left }} → {{ compared.right }}</code>
              <template v-else-if="detail">
                <div v-if="positionalHint" class="side-note">{{ positionalHint }}</div>
                <div class="history-detail-heading"><strong>{{ detail.commit.subject }}</strong></div>
                <div class="history-meta">
                  <span><NIcon :component="UserRound" />{{ detail.commit.author }}</span>
                  <span><NIcon :component="Clock3" /><time :datetime="detail.commit.date" :title="detail.commit.date">{{ detail.commit.date.replace('T', ' ') }}</time></span>
                  <span class="history-full-oid">
                    <NButton quaternary size="tiny" aria-label="复制完整提交编号" @click="copyHash()"><NIcon :component="Copy" /></NButton>
                    <code>{{ detail.commit.oid }}</code>
                  </span>
                  <span v-if="decorations.has(detail.commit.oid)" class="history-meta-refs"><NIcon :component="GitBranch" />{{ decorations.get(detail.commit.oid)?.map(item => item.name).join(' · ') }}</span>
                </div>
                <pre v-if="messageBody" class="history-message">{{ messageBody }}</pre>
                <NSelect v-if="detail.commit.parents.length > 1" :value="parent" size="tiny" aria-label="比较父提交"
                  :options="detail.commit.parents.map((value, index) => ({ value, label: '父提交 ' + (index + 1) + ' · ' + value }))"
                  @update:value="selectParent" />
                <div v-if="detail.commit.parents.length === 0" class="side-note">根提交 · 空树</div>
                <NButton v-if="detail.commit.parents.length === 1" text size="tiny"
                  @click="selectCommit(detail.commit.parents[0]!, null)">查看父提交 {{ detail.commit.parents[0]?.slice(0, 12) }}</NButton>
              </template>
            </section>
          </template>
        </NSplit>
        <div v-else-if="!loadingDetail" class="history-detail-empty">选择一个提交查看修改</div>
      </aside>
      <NDropdown trigger="manual" :options="[...commitActions]" :show="!!contextMenu" :x="contextMenu?.x" :y="contextMenu?.y"
        @clickoutside="contextMenu = undefined" @select="commitCommand" />
    </div>
  </section>
</template>
