<!-- Render real Git references, virtualized history graph and read-only version details. -->
<script setup lang="ts">
import BlLoading from './BlLoading.vue'
import { CircleCheck, Clock3, Copy, Folder, GitBranch, GitCommitHorizontal, Search, SlidersHorizontal, Tag, Tags, UserRound, X } from '@lucide/vue'
import FileTypeIcon from './FileTypeIcon.vue'
import { NIcon } from 'naive-ui'
// Present native commit pages, bounded on-screen graph rows, and exact revision navigation.
import { NAlert, NButton, NCheckbox, NDropdown, NInput, NInputNumber, NSelect, NSplit, NTag, NTree } from 'naive-ui'
import type { TreeOption } from 'naive-ui'
import { filterTree, insertTreeLeaf, treeGroup } from './git-tree'
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { cancelHistory, historyError, historyRead } from './git-history'
import type { ChangeSet, Commit, CommitDetail, FileHistoryTarget, GraphArrow, GraphLine, GraphRow, HistoryChange, HistoryReference, HistoryNavigation, RevisionDiff } from './git-history'
import { DEFAULT_GRAPH_WIDTH, drawGraph, graphArrowTargets, GRAPH_LANE_WIDTH, requiredGraphWidth, ROW_HEIGHT } from './history-graph'
import { diagnostics } from './appearance-client'
import type { Activity } from './appearance-client'

// The details region may override the palette of its neighboring history list.
const props = defineProps<{ repo: string; repositoryRoot?: string; remotes?: string[]; branch?: string | null; opened: boolean; generation: number; paletteVersion: string; target?: FileHistoryTarget; navigation?: HistoryNavigation; detailsStyle?: Record<string, string> }>()
const emit = defineEmits<{ close: []; diff: [target: RevisionDiff]; back: []; refMenu: [reference: string, event: MouseEvent]; manage: [oid: string, operation?: 'cherry_pick' | 'revert' | 'tags'] }>()
// The native log returns up to 128 rows per request. Limit the resident window in either direction.
const HISTORY_PAGE_SIZE = 128
const MAX_HISTORY_ROWS = 8192
type PageMode = 'reset' | 'seek' | 'newer' | 'older'
const rows = shallowRef<Commit[]>([])
const graphRows = shallowRef<GraphRow[]>([])
const graphTail = shallowRef<GraphLine[]>([])
// An absent snapshot is still loading; an empty snapshot is a verified Git result.
const references = shallowRef<HistoryReference[]>()
const pathLimited = ref(false)
// Tree selection is local navigation until the user explicitly applies that reference.
const selectedRef = ref('all')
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
const referenceTreeTheme = {
  nodeHeight: '20px', nodeWrapperPadding: '0', fontSize: '13px', lineHeight: '1.35',
  nodeColorHover: 'color-mix(in srgb, var(--accent) 21%, var(--panel))',
  nodeColorPressed: 'color-mix(in srgb, var(--accent) 30%, var(--panel))',
  nodeColorActive: 'color-mix(in srgb, var(--accent) 28%, var(--panel))',
}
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
    // Detached worktrees still expose HEAD as a concrete ref to activate from the tree.
    ...(props.branch === null ? [{ key: 'HEAD', fullName: 'HEAD', label: '当前 HEAD' }] : []),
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
// Compute reference badges once per Git snapshot. Counts include only real refs of the displayed kind.
const referenceBadges = computed(() => {
  const badges = new Map<string, Array<{ kind: string; text: string; names: string; count: number; icon: typeof Tag }>>()
  for (const [oid, refs] of decorations.value) {
    const groups = [
      { kind: '分支', items: refs.filter(item => !item.name.startsWith('refs/tags/')), icon: GitBranch },
      { kind: '标签', items: refs.filter(item => item.name.startsWith('refs/tags/')), icon: Tag },
    ]
    badges.set(oid, groups.filter(group => group.items.length).map(({ kind, items, icon }) => ({
      kind,
      text: shortReference(items[0]!.name),
      names: items.length + ' 个' + kind + '：' + items.map(item => item.name).join(' · '),
      count: items.length,
      icon: items.length > 1 ? Tags : icon,
    })))
  }
  return badges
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

/** Returns the display name of a full Git ref or HEAD. Has no side effects. */
function shortReference(name: string) {
  if (name === 'HEAD') return '当前 HEAD'
  return name.replace(/^refs\/(heads|remotes|tags)\//, '')
}

const activeReferenceLabel = computed(() => excludedRef.value
  ? shortReference(reference.value) + ' · 排除 ' + shortReference(excludedRef.value)
  : shortReference(reference.value))

/** Applies a reference tree leaf key and switches narrow layouts to the resulting commit list. Returns nothing. */
function applyReference(key: string) {
  selectedRef.value = key
  excludedRef.value = undefined
  reference.value = key
  compactPane.value = 'log'
}

/** Removes only the reference and range filters, returning the tree selection to all commits. Returns nothing. */
function clearReference() {
  applyReference('all')
}

/** Maps a tree option to either expansion or selection. Has no side effects. */
function referenceClickBehavior({ option }: { option: TreeOption }) {
  return option.children ? 'toggleExpand' : 'toggleSelect'
}

/** Applies the keyboard-highlighted leaf on Enter, letting Naive UI handle folder expansion. Returns nothing. */
function activatePendingReference(event: KeyboardEvent) {
  if (!(event.currentTarget instanceof HTMLElement) || event.repeat) return
  const key = event.currentTarget.querySelector<HTMLElement>('.n-tree-node--pending')?.dataset.historyRef
  if (key === 'all' || key === 'HEAD' || key?.startsWith('refs/')) {
    event.preventDefault()
    event.stopPropagation()
    applyReference(key)
  }
}

/** Builds labels and event handlers for a reference option. The handlers apply the filter or open the existing ref menu. */
function refNodeProps({ option }: { option: TreeOption }) {
  const key = option.key
  if (typeof key !== 'string' || option.children) return {}
  return {
    'aria-label': typeof option.fullName === 'string' ? String(option.label) + ' · ' + option.fullName : String(option.label),
    'data-history-ref': key,
    'aria-current': key === currentRef.value ? 'true' as const : undefined,
    onDblclick: () => applyReference(key),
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

/** Reveals and selects the checkout in the tree. Resolves after scrolling the current ref into view. */
async function locateCurrent() {
  refSearch.value = ''
  selectedRef.value = currentRef.value
  compactPane.value = 'refs'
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
  clearReference()
}
const comparisonOptions = computed(() => [
  ...(references.value ?? []).map(({ name }) => ({
    value: name, label: name.startsWith('refs/heads/') ? shortReference(name) : name.slice('refs/'.length),
  })),
  ...rows.value.map(row => ({ value: row.oid, label: row.oid.slice(0, 10) + ' · ' + row.subject })),
])
const sparse = computed(() => !!(writer.value || search.value || since.value || until.value || fileFilter.value))
const visibleStart = computed(() => Math.max(0, Math.floor(scroll.value / ROW_HEIGHT) - 3))
const visibleEnd = computed(() => Math.ceil((scroll.value + viewport.value) / ROW_HEIGHT) + 3)
const visible = computed(() => rows.value.slice(visibleStart.value, visibleEnd.value))
const visibleGraph = computed(() => graphRows.value.slice(visibleStart.value, visibleEnd.value))
// Continue with the next loaded row, or use the native exit frame at the end of the page.
const visibleGraphTail = computed(() => graphRows.value[visibleEnd.value]?.incoming ?? graphTail.value)
// Size each subject independently, while the common canvas spans the widest visible row.
const visibleGraphWidths = computed(() => visibleGraph.value.map(row => Math.min(requiredGraphWidth(row), graphLimit.value)))
const canvasWidth = computed(() => Math.max(DEFAULT_GRAPH_WIDTH, ...visibleGraphWidths.value))
// Identify each arrow by its history row so keyboard focus survives a virtual window shift.
const visibleArrows = computed(() => graphArrowTargets(visibleGraph.value, visibleGraphTail.value, canvasWidth.value)
  .map(arrow => ({
    ...arrow,
    key: (pageStart.value + visibleStart.value + Math.floor(arrow.y / ROW_HEIGHT)) + ':' + arrow.x + ':' + arrow.target.oid,
  })))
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

/**
 * Reads a page at the given offset. A reset starts a fresh query, a seek replaces the loaded window,
 * and directional reads join the current snapshot. An arrow must match the returned full ID.
 * Resolves after updating the view, or reports the native read error without applying a stale page.
 */
async function loadPage(offset: number, mode: PageMode, jump?: GraphArrow) {
  const id = ++logRequest
  const selectionAtStart = detailRequest
  loading.value = true
  failure.value = ''
  if (mode === 'reset') {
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
    if (id !== logRequest || (jump && selectionAtStart !== detailRequest)) return
    const landing = jump && result.rows[jump.offset - offset]
    if (jump && landing?.oid !== jump.oid) throw 'git_history_changed'

    const before = mode === 'newer'
    const after = mode === 'older'
    const previousStart = pageStart.value
    const head = before ? previousStart - offset : 0
    if (before && (head <= 0 || result.rows.length < head)
      || after && offset !== previousStart + rows.value.length) throw 'git_history_changed'

    const joinedRows = before ? [...result.rows.slice(0, head), ...rows.value]
      : after ? [...rows.value, ...result.rows] : result.rows
    const joinedGraph = before ? [...result.graph.slice(0, head), ...graphRows.value]
      : after ? [...graphRows.value, ...result.graph] : result.graph
    const joinedStart = after ? previousStart : offset
    // At capacity free space at the opposite end. The first discarded graph row supplies the tail.
    const from = after ? Math.max(0, joinedRows.length - MAX_HISTORY_ROWS) : 0
    const to = Math.min(joinedRows.length, from + MAX_HISTORY_ROWS)
    const start = joinedStart + from
    const previousTop = list.value?.scrollTop ?? scroll.value

    snapshot = result.stamp
    pageStart.value = start
    rows.value = joinedRows.slice(from, to)
    graphRows.value = joinedGraph.slice(from, to)
    graphTail.value = joinedGraph[to]?.incoming ?? (before ? graphTail.value : result.graphTail)
    references.value = result.references
    pathLimited.value = result.pathLimited
    nextPage.value = to < joinedRows.length ? joinedStart + to : before ? nextPage.value : result.next

    if (jump && landing) {
      void revealGraphCommit(landing, jump.offset)
      return
    }
    if (mode === 'reset' && !positionalHint.value && !rows.value.some(row => row.oid === selected.value)) {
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
    const selectedIndex = rows.value.findIndex(row => row.oid === selected.value)
    if (selectedIndex >= 0 && selectionPath.value === null) selectionPath.value = rows.value[selectedIndex]?.filePath ?? null

    // Preserve the visible commit's pixel position when records are added above it or evicted.
    const wantedTop = before || after ? previousTop + (previousStart - start) * ROW_HEIGHT
      : mode === 'reset' ? Math.max(0, selectedIndex) * ROW_HEIGHT : 0
    const top = Math.max(0, Math.min(wantedTop, rows.value.length * ROW_HEIGHT - viewport.value))
    scroll.value = top
    await nextTick()
    if (id === logRequest && list.value) {
      list.value.scrollTop = top
      scroll.value = list.value.scrollTop
    }
  } catch (error) {
    if (id === logRequest) {
      failure.value = historyError(error)
      if (String(error) === 'git_history_changed' && (mode === 'newer' || mode === 'older') && !jump) queueReload()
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
    void loadPage(0, 'reset')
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

/** Appends the next older page in the current history when a read can start. Returns nothing. */
function loadNext() {
  const offset = nextPage.value
  if (queryTimer || loading.value || offset === null) return
  void loadPage(offset, 'older')
}

/** Prepends newer commits when the loaded range starts partway through history. Returns nothing. */
function loadPrevious() {
  if (queryTimer || loading.value || !snapshot || !pageStart.value) return
  void loadPage(Math.max(0, pageStart.value - HISTORY_PAGE_SIZE), 'newer')
}

/** Jumps to the entered 1-based record number, scrolling locally or fetching its window. */
function gotoRow() {
  const target = rowNumber.value
  if (!target || !Number.isSafeInteger(target) || target < 1) return
  const index = target - pageStart.value - 1
  if (index >= 0 && index < rows.value.length && list.value) list.value.scrollTop = index * ROW_HEIGHT
  else void loadPage(target - 1, 'seek')
}

/** Returns a readable destination label for an arrow, using the subject when the target row is loaded. */
function graphArrowLabel(target: GraphArrow) {
  const commit = rows.value[target.offset - pageStart.value]
  const name = commit?.oid === target.oid ? commit.subject + ' · ' : ''
  return '跳转到提交 ' + name + target.oid.slice(0, 9)
}

/**
 * Brings the exact commit at its absolute history offset into view, selects it and transfers focus.
 * Resolves after the virtualized list updates. The local index can change if a page joined meanwhile.
 */
async function revealGraphCommit(row: Commit, offset: number) {
  void selectRow(row)
  await nextTick()
  const index = offset - pageStart.value
  if (!list.value || !props.opened || selected.value !== row.oid || rows.value[index]?.oid !== row.oid) return
  list.value.scrollTop = index * ROW_HEIGHT - (viewport.value - ROW_HEIGHT) / 2
  scroll.value = list.value.scrollTop
  await nextTick()
  if (props.opened && selected.value === row.oid) {
    list.value?.querySelector<HTMLElement>('[data-commit="' + CSS.escape(row.oid) + '"]')?.focus({ preventScroll: true })
  }
}

/** Reveals the arrow's exact target, extending nearby pages or seeking a distant window. */
function jumpGraphArrow(target: GraphArrow, key?: KeyboardEvent) {
  if (key?.repeat || queryTimer || !snapshot || !props.opened) return
  const index = target.offset - pageStart.value
  const row = rows.value[index]
  if (row?.oid === target.oid) {
    void revealGraphCommit(row, target.offset)
    return
  }
  const next = nextPage.value
  if (next !== null && target.offset >= next && target.offset < next + HISTORY_PAGE_SIZE) {
    void loadPage(next, 'older', target)
  } else if (index < 0 && index >= -HISTORY_PAGE_SIZE) {
    void loadPage(Math.max(0, pageStart.value - HISTORY_PAGE_SIZE), 'newer', target)
  } else {
    // Include newer context immediately and leave earlier pages reachable by scrolling up.
    void loadPage(Math.max(0, target.offset - HISTORY_PAGE_SIZE / 2), 'seek', target)
  }
}

/** Keeps the graph in sync and prefetches commits at the edge the user is moving toward. */
function scrolled() {
  if (!list.value) return
  const previousTop = scroll.value
  scroll.value = list.value.scrollTop
  const preload = ROW_HEIGHT * 8
  if (scroll.value < previousTop && scroll.value <= preload) loadPrevious()
  if (scroll.value > previousTop && scroll.value + viewport.value + preload >= rows.value.length * ROW_HEIGHT) loadNext()
}

/** Handles upward wheel input already clamped at the top, where no scroll event is fired. */
function wheelHistory(event: WheelEvent) {
  if (event.deltaY < 0 && list.value?.scrollTop === 0) loadPrevious()
}

/** Paints the overscanned rows into their own scrolling layer. Palette reads happen on theme changes. */
function paintGraph() {
  if (!canvas.value) return
  if (!palette.length) {
    const style = getComputedStyle(canvas.value)
    palette = ['--accent', '--warning', '--syntax-type', '--success', '--muted']
      .map(token => style.getPropertyValue(token).trim()).filter(Boolean)
  }
  drawGraph(canvas.value, visibleGraph.value, visibleGraphTail.value, canvasWidth.value, visible.value.length * ROW_HEIGHT, palette)
}

/** Applies a file-history or Blame jump target, keeping the complete object ID selected. */
function applyTarget() {
  const target = props.target
  if (!target) return
  excludedRef.value = undefined
  detailRequest++
  cancelHistory('detail', 'compare')
  if (target.oid) {
    selectedRef.value = reference.value = 'all'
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
    selectedRef.value = reference.value = 'HEAD'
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
    selectedRef.value = reference.value = target.reference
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
  graphTail.value = []
  references.value = undefined
  pageStart.value = 0
  nextPage.value = null
  clearFilters()
  clearReference()
  applyTarget()
  queueReload()
})
watch(() => props.target?.nonce, applyTarget)
watch(() => props.navigation?.nonce, applyNavigation)
watch(() => props.paletteVersion, () => { palette = [] }, { flush: 'sync' })
watch([canvas, visibleGraph, visibleGraphTail, canvasWidth, () => props.paletteVersion], paintGraph, { flush: 'post' })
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
    void loadPage(0, 'reset')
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
      <div class="history-commands">
        <NButton size="tiny" quaternary :aria-pressed="filtersShown" aria-label="筛选" title="筛选" @click="filtersShown = !filtersShown"><NIcon :component="SlidersHorizontal" />{{ filterCount || '' }}</NButton>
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
          :filter="filterTree" :selected-keys="[selectedRef]" :node-props="refNodeProps" :render-label="renderReference"
          :render-prefix="renderReferenceIcon" :override-default-node-click-behavior="referenceClickBehavior"
          @update:selected-keys="keys => { if (typeof keys[0] === 'string') selectedRef = keys[0] }"
          @keydown.enter.capture="activatePendingReference" />
        <span v-else-if="loading" class="side-note" role="status">正在读取分支与标签…</span>
      </aside>
      <div class="history-list-region" :style="{ '--graph-width': DEFAULT_GRAPH_WIDTH + 'px' }">
        <!-- Keep the search at the time column origin across wide and compact history layouts. -->
        <div class="history-query">
          <NInput v-model:value="search" size="small" clearable placeholder="搜索提交" aria-label="搜索提交">
            <template #prefix><NIcon :component="Search" /></template>
          </NInput>
          <NTag v-if="reference !== 'all'" size="small" closable class="history-active-ref" @close="clearReference">
            <template #icon><NIcon :component="reference.startsWith('refs/tags/') ? Tag : GitBranch" /></template>
            <span class="file-name" :title="excludedRef ? reference + ' · 排除 ' + excludedRef : reference">{{ activeReferenceLabel }}</span>
          </NTag>
        </div>
        <div ref="columnHeaders" class="history-labels">
          <span class="history-fixed-column" aria-label="提交时间，从新到旧">提交时间 ↓</span><span aria-hidden="true" /><span>提交说明</span>
          <span class="history-fixed-column">作者</span><span class="history-fixed-column">编号</span>
        </div>
        <div class="history-list-frame">
          <div ref="list" class="history-scroll" tabindex="0" aria-label="提交列表" @scroll="scrolled" @wheel.passive="wheelHistory">
            <div v-if="rows.length" :style="{ height: rows.length * ROW_HEIGHT + 'px' }">
              <div :style="{ transform: 'translateY(' + visibleStart * ROW_HEIGHT + 'px)' }">
                <div v-for="(row, index) in visible" :key="row.oid" role="button" tabindex="0" class="history-row"
                  :data-commit="row.oid" :data-merge="row.parents.length > 1 || undefined" :aria-pressed="row.oid === selected"
                  :style="{ height: ROW_HEIGHT + 'px', '--graph-width': (visibleGraphWidths[index] ?? DEFAULT_GRAPH_WIDTH) + 'px' }"
                  @click="selectRow(row)" @keydown.enter.self="selectRow(row)" @keydown.space.self.prevent="selectRow(row)"
                  @contextmenu.prevent="showCommitMenu($event, row)">
                  <time :datetime="row.date">{{ logTime(row.date) }}</time>
                  <span aria-hidden="true" />
                  <span class="history-subject">
                    <!-- Keep the icon and exact count visible when the reference name is truncated. -->
                    <span v-for="badge in referenceBadges.get(row.oid)" :key="badge.kind"
                      class="history-ref" :style="{ '--history-ref-digits': badge.count > 1 ? String(badge.count).length : 0 }"
                      role="img" :aria-label="badge.names" :title="badge.names">
                      <NIcon :component="badge.icon" aria-hidden="true" />
                      <span v-if="badge.count > 1" class="history-ref-count">{{ badge.count }}</span>
                      <span class="file-name">{{ badge.text }}</span>
                    </span>
                    <span class="file-name">{{ row.subject }}</span>
                  </span>
                  <span>{{ row.author }}</span>
                  <button class="history-hash" type="button" aria-label="复制提交编号" @click.stop="copyHash(row.oid)">{{ row.oid.slice(0, 9) }}</button>
                </div>
                <!-- The graph and rows share a scroll layer, so they move together between paints. -->
                <canvas ref="canvas" class="history-canvas"
                  :style="{ width: canvasWidth + 'px', height: visible.length * ROW_HEIGHT + 'px' }" aria-hidden="true" />
                <!-- Each visible arrow shares the Canvas coordinates and is keyboard and pointer accessible. -->
                <NButton v-for="arrow in visibleArrows" :key="arrow.key"
                  text class="history-arrow-hit" :style="{ '--arrow-x': arrow.x + 'px', top: arrow.y + 'px' }"
                  :title="graphArrowLabel(arrow.target)" :aria-label="graphArrowLabel(arrow.target)"
                  :data-target-commit="arrow.target.oid" @click="jumpGraphArrow(arrow.target)"
                  @keydown.enter.prevent="jumpGraphArrow(arrow.target, $event)"
                  @keydown.space.prevent="jumpGraphArrow(arrow.target, $event)" />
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
          <NButton v-if="pageStart > 0" size="tiny" quaternary :disabled="loading" @click="loadPrevious">加载较新</NButton>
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
