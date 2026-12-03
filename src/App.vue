<script setup lang="ts">
// Coordinate a single project window, its lazy file tree, editor panes and recoverable layout.
import { FileText, Folder, FolderOpen, GitBranch, History, PanelLeft, Search, RefreshCw, Save } from '@lucide/vue'
import {
  NAlert, NButton, NCheckbox, NConfigProvider, NDropdown, NIcon, NInput, NModal, NPopover, NSelect, NSpin, NSplit, NTree,
} from 'naive-ui'
import type { TreeInst, TreeOption } from 'naive-ui'
import { computed, defineAsyncComponent, h, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { UnlistenFn } from '@tauri-apps/api/event'
import { useDocuments } from './documents'
import type { DocumentTab } from './documents'
import { useFileTree } from './file-tree'
import {
  changeEntry, closeWorkspace, errorMessage, loadLayout, onFilesChanged, recentWorkspaces,
  readDocument, recoverDrafts, saveDrafts, saveLayout, startWatcher, useRecent,
} from './ipc'
import type { FileChanges, SearchHit } from './ipc'
import { cssTokens, naiveTokens } from './theme'
import type { Appearance } from './theme'
import { useWorkspace } from './workspace-store'
import { useGitWorkspace } from './git-workspace'
import type { DiffTarget, Repository } from './git-workspace'
import type { FileHistoryTarget, RevisionDiff } from './git-history'
import { useBlame } from './blame'

const EditorPane = defineAsyncComponent(() => import('./EditorPane.vue'))
const SearchPanel = defineAsyncComponent(() => import('./SearchPanel.vue'))
const GitPanel = defineAsyncComponent(() => import('./GitPanel.vue'))
const GitDiff = defineAsyncComponent(() => import('./GitDiff.vue'))
const GitHistory = defineAsyncComponent(() => import('./GitHistory.vue'))
const GitAdvanced = defineAsyncComponent(() => import('./GitAdvanced.vue'))
const GitConflict = defineAsyncComponent(() => import('./GitConflict.vue'))
const BlameDialog = defineAsyncComponent(() => import('./BlameDialog.vue'))
const git = useGitWorkspace()
const gitVisible = ref(false)
const diffTarget = ref<DiffTarget>()
const revisionTarget = ref<RevisionDiff>()
const historyVisible = ref(false)
const historyTarget = ref<FileHistoryTarget>()
const historyGeneration = ref(0)
const blameMode = ref('line')
const blameDialog = ref(false)
let historyNonce = 0
const advancedOpen = ref(false)
const advancedSource = ref<string>()
const conflictPath = ref<string>()
const conflictDirty = ref(false)
const gitRepo = git.repo
const gitSnapshot = git.snapshot
const gitChosen = git.chosen
const gitCounts = computed(() => {
  const current = gitSnapshot.value
  if (!current) return null
  return {
    staged: current.changes.filter(row => !row.conflict && row.index !== '.').length,
    unstaged: current.changes.filter(row => !row.conflict && row.worktree !== '.').length,
    untracked: current.changes.filter(row => row.untracked).length,
  }
})
const ws = useWorkspace()
const documents = useDocuments()
const tree = useFileTree()
const { tabs, active, second, loading, error } = documents
const { data: nodes, limited: treeLimited, selected, expanded, generated } = tree
const treeView = ref<TreeInst>()
const appearance = ref<Appearance>('light')
const sideSize = ref<number | string>('244px')
const sidebarHidden = ref(false)
const splitSize = ref<number | string>(0.5)
const appearanceOptions = [
  { label: '浅色', value: 'light' }, { label: '深色', value: 'dark' }, { label: '暖色', value: 'warm' },
]
const styles = computed(() => cssTokens(appearance.value))
const naive = computed(() => naiveTokens(appearance.value))
const recent = ref<string[]>([])
const search = ref(false)
const searchScope = ref('')
const filter = ref('')
const status = ref('')
const focused = ref('')
const primary = computed(() => documents.find(active.value))
const secondary = computed(() => documents.find(second.value))
const current = computed(() => documents.find(focused.value) ?? primary.value)
const currentLine = computed(() => {
  const state = current.value?.state
  return state ? state.doc.lineAt(state.selection.main.head).number : 1
})
const blameDocument = computed(() => {
  const tab = current.value
  const repository = gitChosen.value
  if (!tab || !repository || tab.info.preview) return
  const path = repositoryPath(tab.path, repository)
  if (!path) return
  return { repo: repository.id, path, version: tab.info.version, dirty: tab.dirty, external: !!tab.external, line: currentLine.value }
})
const { attribution, hover: blameHover } = useBlame(blameDocument, historyGeneration, blameMode)
const tooltipBlame = attribution
const blameModes = [{ label: '行尾归因', value: 'line' }, { label: '悬停归因', value: 'hover' }, { label: '关闭归因', value: 'off' }]
const jump = ref<{ path: string; line: number; column: number; end: number; id: number }>()
const selectedPath = computed(() => selected.value[0] ?? '')
const selectedNode = ref<TreeOption>()
const dirtyPaths = computed(() => tabs.value.filter(tab => tab.dirty).map(tab => tab.path))
const gitMarks = computed(() => {
  const labels = new Map<string, string>()
  for (const row of gitSnapshot.value?.changes ?? []) {
    const path = projectGitPath(row.path)
    const original = row.original ? projectGitPath(row.original) : null
    const state = row.conflict ? '冲突' : row.untracked ? '新增' : row.ignored ? '忽略'
      : [row.index !== '.' ? '暂 ' + row.index : '', row.worktree !== '.' ? '工 ' + row.worktree : ''].filter(Boolean).join(' · ')
    if (path && state) labels.set(path, state)
    if (original && original !== path) labels.set(original, '已移动')
  }
  return labels
})
const controls = [
  { label: '新建文件', key: 'file' }, { label: '新建目录', key: 'directory' },
  { label: '移动或重命名', key: 'move' }, { label: '复制文件', key: 'copy' },
  { label: '移到回收站', key: 'delete' }, { label: '复制相对路径', key: 'path' }, { label: '在此目录搜索', key: 'search' },
  { label: '文件历史', key: 'history' },
]
const codepages = ['UTF-8', 'UTF-16LE', 'UTF-16BE', 'GBK', 'GB18030', 'Big5', 'windows-1252'].map(value => ({ label: value, value }))
const endings = ['CRLF', 'LF', 'CR'].map(value => ({ label: value, value }))
const propertyDialog = ref(false)
const compareDialog = ref(false)
const compareDisk = ref('')
const compareLocal = ref('')
const codec = ref<string | null>(null)
const newline = ref<string | null>(null)
const bom = ref(false)
const fileDialog = ref(false)
const fileAction = ref('')
const fileInput = ref('')
const confirmDialog = ref(false)
const confirmText = ref('')
let reply: ((answer: boolean) => void) | undefined
let lastMoveParent = ''
let subscriptions: UnlistenFn[] = []
let layoutReady = false
let layoutTimer: ReturnType<typeof setTimeout> | undefined
let lastPersist = Promise.resolve()
let lastRecovery = Promise.resolve()
let recoveryTimer: ReturnType<typeof setTimeout> | undefined
let processingBatch = false
let batchWaiting: FileChanges | undefined
let closing = false
let preventPollUntil = 0

/** Formats disk and IPC failures for the current window. */
function report(failure: unknown) { status.value = errorMessage(failure) }

/** Reads persisted recent roots for the launcher. */
async function loadRecent() {
  try { recent.value = await recentWorkspaces() } catch (failure) { report(failure) }
}

/** Opens or removes a previously selected project, refreshing the current window when needed. */
async function recentAction(root: string, remove = false) {
  status.value = ''
  try {
    if (await useRecent(root, remove)) await ws.refresh()
    if (remove) await loadRecent()
  } catch (failure) { report(failure) }
}

/** Returns the directory portion of a relative path, including the empty project root. */
function parent(path: string) { return path.split('/').slice(0, -1).join('/') }

/** Returns the final file name for tab captions and the virtual tree. */
function leaf(path: string) { return path.split('/').at(-1) ?? path }

/** Renders the directory/file icon for an already available virtual tree option. */
function treePrefix({ option }: { option: Record<string, unknown> }) {
  return h(NIcon, { component: option.entryKind === 'directory' ? Folder : FileText })
}

/** Maps a Git-repository-relative path into this workspace's visible tree and editor scope. */
function projectGitPath(path: string): string | null {
  const selected = gitChosen.value
  const workspace = ws.snapshot?.root.replaceAll('\\', '/').replace(/\/$/, '')
  if (!selected || !workspace) return null
  const root = selected.root.replaceAll('\\', '/').replace(/\/$/, '')
  if (workspace.toLowerCase() === root.toLowerCase()) return path
  const workPrefix = workspace.toLowerCase() + '/'
  if (root.toLowerCase().startsWith(workPrefix)) return root.slice(workPrefix.length) + '/' + path
  const scopedPrefix = workspace.slice(root.length + 1)
  if (workspace.toLowerCase().startsWith(root.toLowerCase() + '/') &&
      path.toLowerCase().startsWith(scopedPrefix.toLowerCase() + '/')) return path.slice(scopedPrefix.length + 1)
  return null
}

/** Converts a project-relative file into the selected Git worktree's relative path. */
function repositoryPath(path: string, selectedRepo: Repository): string | null {
  const workspace = ws.snapshot?.root.replaceAll('\\', '/').replace(/\/$/, '')
  const root = selectedRepo.root.replaceAll('\\', '/').replace(/\/$/, '')
  if (!workspace || !path) return null
  const full = workspace + '/' + path
  if (!full.toLowerCase().startsWith(root.toLowerCase() + '/')) return null
  return full.slice(root.length + 1)
}

/** Opens file history in its closest discovered repository, or locates a full Blame ID. */
async function showFileHistory(path?: string, oid?: string, original?: string | null) {
  const projectPath = path ?? current.value?.path
  if (!projectPath) return
  const matching = git.repos.value.filter(item => repositoryPath(projectPath, item))
  const repository = oid ? gitChosen.value : matching.sort((a, b) => b.root.length - a.root.length)[0]
  const gitPath = repository && repositoryPath(projectPath, repository)
  if (!repository || !gitPath) return
  if (gitRepo.value !== repository.id) await git.select(repository.id)
  if (gitRepo.value !== repository.id) return
  blameDialog.value = false
  historyTarget.value = { path: original ?? gitPath, oid, nonce: ++historyNonce }
  historyVisible.value = true
}

/** Opens advanced Git for this repository with an optional previously selected commit. */
function openAdvanced(source?: string) {
  if (gitRepo.value === null) return
  advancedSource.value = source
  advancedOpen.value = true
}

/** Opens one real unmerged path. The conflict modal owns its editable result buffer. */
function openConflict(path: string) {
  if (gitRepo.value === null) return
  advancedOpen.value = false
  conflictDirty.value = false
  conflictPath.value = path
}

/** Returns to the advanced controls after resolving or closing a conflict. */
function closeConflict() {
  conflictPath.value = undefined
  conflictDirty.value = false
  openAdvanced()
}

/** Opens a stash comparison and returns focus to the central read-only Diff. */
function openStashDiff(revision: RevisionDiff) {
  advancedOpen.value = false
  showRevision(revision)
}

/** Opens historical data in the central pane while preserving all live editor tabs. */
function showRevision(revision: RevisionDiff) {
  revisionTarget.value = revision
  diffTarget.value = { path: revision.path ?? revision.oldPath ?? '', mode: 'index' }
}

/** Returns from any Diff or historical snapshot to the existing live editor tab. */
function closeDiff() {
  diffTarget.value = undefined
  revisionTarget.value = undefined
}

/** Opens or collapses the bottom history panel for the current Git repository. */
function toggleHistory() {
  historyTarget.value = undefined
  historyVisible.value = !historyVisible.value
}

/** Shows index and working codes separately beside a virtual file-tree row. */
function treeSuffix({ option }: { option: Record<string, unknown> }) {
  if (typeof option.key !== 'string') return
  const mark = gitMarks.value.get(option.key)
  return mark ? h('span', { class: 'tree-git-mark', title: mark }, mark) : undefined
}

/** Opens Git comparisons without changing any of the existing editor tabs. */
function showDiff(target: DiffTarget) {
  revisionTarget.value = undefined
  diffTarget.value = target
  gitVisible.value = true
  search.value = false
  sidebarHidden.value = false
}

/** Moves the comparison to a neighboring row in the same comparison group. */
function stepDiff(direction: number) {
  const current = diffTarget.value
  if (!current) return
  const changes = (gitSnapshot.value?.changes ?? []).filter(row => !row.ignored && !row.conflict &&
    (current.mode === 'index' ? row.index !== '.' : row.worktree !== '.' || row.untracked))
  const index = changes.findIndex(row => row.path === current.path)
  const candidate = changes[index + direction]
  if (candidate) showDiff({ path: candidate.path, mode: current.mode })
}

/** Records the tree selection and opens files or another page. Links remain visible with a clear error. */
function selectTree(keys: Array<string | number>, options: Array<TreeOption | null>) {
  const node = options[0]
  if (!node || typeof node.key !== 'string') return
  if (node.entryKind === 'more') {
    void tree.load(parent(node.key), true).catch(report)
    return
  }
  selected.value = keys.map(String)
  selectedNode.value = node
  if (node.entryKind === 'file') void choose(node.key)
  if (node.entryKind === 'link') status.value = '链接或目录联接已跳过。'
}

/** Loads child entries of a tree option using its project-relative key. */
async function expandTree(node: TreeOption) {
  if (typeof node.key !== 'string') return
  try { await tree.load(node.key) } catch (failure) { report(failure); throw failure }
}

/** Selects path in the primary pane without destroying the other tabs' editor state. */
async function choose(path: string, encoding?: string) {
  closeDiff()
  const tab = await documents.open(path, undefined, true, encoding)
  if (tab && active.value === path) focused.value = path
  return tab
}

/** Expands cached ancestors, selects the current document and scrolls the virtual tree to it. */
async function locate(path: string) {
  try {
    search.value = false
    gitVisible.value = false
    filter.value = ''
    await tree.locate(path)
    await nextTick()
    treeView.value?.scrollTo({ key: path })
  } catch (failure) { report(failure) }
}

/** Opens a search hit and selects its UTF-16 range after restoring the correct text encoding. */
async function showHit(hit: SearchHit, encoding?: string) {
  const tab = await choose(hit.path, encoding)
  if (tab && active.value === hit.path && hit.line) jump.value = {
    path: hit.path, line: hit.line, column: hit.column ?? 0, end: hit.end ?? 0, id: (jump.value?.id ?? 0) + 1,
  }
}

/** Returns the user's response to a local workbench confirmation. */
function confirmAction(message: string): Promise<boolean> {
  if (reply) return Promise.resolve(false)
  confirmText.value = message
  confirmDialog.value = true
  return new Promise(resolve => { reply = resolve })
}

/** Completes one confirmation and closes the dialog. */
function resolveConfirm(answer: boolean) {
  confirmDialog.value = false
  const done = reply
  reply = undefined
  done?.(answer)
}

/** Closes one editor after confirming the fate of unsaved content. */
async function closeTab(tab: DocumentTab) {
  if (tab.saving) return
  if (tab.dirty && !(await confirmAction('放弃 ' + leaf(tab.path) + ' 的未保存修改？'))) return
  documents.remove(tab)
  if (focused.value === tab.path) focused.value = active.value
}

/** Opens or closes a secondary pane while keeping a separate editable tab in each pane. */
function toggleSplit() {
  if (second.value) { second.value = ''; focused.value = active.value; return }
  const next = tabs.value.find(tab => tab.path !== active.value)
  if (next) second.value = next.path
}

/** Opens the encoding dialog with the current disk format. */
function openProperties() {
  const tab = current.value
  if (!tab) return
  codec.value = tab.info.encoding
  newline.value = tab.info.eol === 'mixed' || tab.info.eol === 'none' ? null : tab.info.eol
  bom.value = tab.info.bom
  propertyDialog.value = true
}

/** Reopens disk bytes using codec, asking before discarding a dirty tab. */
async function reinterpret() {
  const tab = current.value
  if (!tab || !codec.value) return
  if (tab.dirty && !(await confirmAction('重新解码将放弃本地修改，是否继续？'))) return
  propertyDialog.value = false
  await documents.reload(tab, codec.value, true)
}

/** Performs an explicit conversion and preserves the tab's content if conversion fails. */
async function convert() {
  const tab = current.value
  if (!tab || !codec.value) return
  if (await documents.save(tab, {
    encoding: codec.value, ...(newline.value ? { eol: newline.value } : {}), bom: bom.value,
  })) propertyDialog.value = false
}

/** Reloads an external change, or discards local edits only after a confirmation. */
async function reloadCurrent() {
  const tab = current.value
  if (!tab) return
  if (tab.dirty && !(await confirmAction('放弃本地修改并重新读取磁盘文件？'))) return
  await documents.reload(tab, tab.readEncoding, true)
}

/** Opens a comparison of the actual disk and in-memory versions without changing either. */
async function compareCurrent() {
  const tab = current.value
  if (!tab || tab.external !== 'changed') return
  try {
    const disk = await readDocument(tab.path, tab.readEncoding)
    compareDisk.value = disk.text
    compareLocal.value = tab.state.doc.toString()
    compareDialog.value = true
  } catch (failure) { report(failure) }
}

/** Requests a fresh disk baseline after the user explicitly confirms an overwrite. */
async function overwrite() {
  const tab = current.value
  if (!tab || tab.external !== 'changed' || !(await confirmAction('覆盖磁盘版本并保留当前编辑内容？'))) return
  await documents.overwrite(tab)
}

/** Opens the scoped file operation dialog or applies an immediate non-writing tree action. */
async function chooseOperation(action: string) {
  const node = selectedNode.value
  const path = selectedPath.value
  const folder = node?.entryKind === 'directory' ? path : parent(path)
  if (action === 'search') { searchScope.value = folder; search.value = true; return }
  if (action === 'history' && node?.entryKind === 'file') { await showFileHistory(path); return }
  if (action === 'path' && path) {
    try { await navigator.clipboard.writeText(path) } catch (failure) { report(failure) }
    return
  }
  if (action === 'delete') {
    if (!path || path !== node?.key) return
    if (tabs.value.some(tab => tab.dirty && (tab.path === path || tab.path.startsWith(path + '/')))) {
      status.value = '先处理所选路径下的未保存文件。'
      return
    }
    if (!(await confirmAction('将 ' + path + ' 移到回收站？'))) return
    try {
      await changeEntry(action, path)
      await refresh({ paths: [path], rescan: false })
    } catch (failure) { report(failure) }
    return
  }
  if (['move', 'copy'].includes(action) && (!path || path !== node?.key)) return
  if (action === 'copy' && node?.entryKind !== 'file') { status.value = '请选择要复制的普通文件。'; return }
  lastMoveParent = path
  fileInput.value = action === 'file' || action === 'directory' ? (folder ? folder + '/' : '')
    : (action === 'saveAs' ? (current.value?.path ?? '') + '.copy' : path)
  fileAction.value = action
  fileDialog.value = true
}

/** Applies the chosen create, copy, move or save-as operation and refreshes affected paths. */
async function applyOperation() {
  const name = fileInput.value
  const op = fileAction.value
  if (!name) return
  try {
    if (op === 'saveAs') {
      const tab = current.value
      if (!tab || !await documents.save(tab, {
        newFile: name, encoding: tab.info.encoding, bom: tab.info.bom,
        eol: tab.info.eol === 'mixed' ? (newline.value ?? 'mixed') : tab.info.eol,
      })) return
    } else {
      await changeEntry(op, op === 'file' || op === 'directory' ? name : lastMoveParent, name)
      if (op === 'move') documents.moved(lastMoveParent, name)
    }
    fileDialog.value = false
    await refresh({ paths: [name, lastMoveParent], rescan: false })
    if (op === 'file') void choose(name)
  } catch (failure) { report(failure) }
}

/** Serializes event-driven tree and document reconciliation with one bounded pending batch. */
async function refresh(batch: FileChanges = { rescan: true, paths: [] }) {
  const paths = [...new Set([...(batchWaiting?.paths ?? []), ...batch.paths])]
  batchWaiting = { paths: paths.slice(0, 2048), rescan: batch.rescan || !!batchWaiting?.rescan || paths.length > 2048 }
  if (processingBatch) return
  processingBatch = true
  try {
    while (batchWaiting) {
      const next = batchWaiting
      batchWaiting = undefined
      await documents.sync(next)
      await tree.refresh(next)
    }
  } catch (failure) { report(failure) }
  finally { processingBatch = false }
}

/** Refreshes the visible project including its live Git summary. */
async function refreshAll() {
  await refresh()
  await ws.refresh()
  await git.refresh()
}

/** Persists the latest bounded set of tab positions and layout without writing document content. */
function persist() {
  if (!layoutReady) return lastPersist
  if (layoutTimer) clearTimeout(layoutTimer)
  const value = {
    appearance: appearance.value, sidebar: parseFloat(String(sideSize.value)) || 244,
    sidebarHidden: sidebarHidden.value, splitSize: Number(splitSize.value) || 0.5, second: second.value || null, active: active.value || null,
    gitRepo: gitRepo.value,
    tabs: tabs.value.map(tab => ({
      path: tab.path, anchor: tab.state.selection.main.anchor, head: tab.state.selection.main.head, scroll: tab.scroll,
    })), expanded: expanded.value.slice(0, 128),
  }
  lastPersist = lastPersist.then(() => saveLayout(value)).catch(report)
  return lastPersist
}

/** Serializes local recovery writes. Clearing on confirmed close prevents discarded edits from returning. */
function recoverable(clear = false) {
  if (!layoutReady) return lastRecovery
  if (recoveryTimer) clearTimeout(recoveryTimer)
  const drafts = clear ? [] : tabs.value.filter(tab => tab.dirty).map(tab => ({
    path: tab.path, version: tab.info.version, text: tab.state.doc.toString(),
    encoding: tab.info.encoding, bom: tab.info.bom, eol: tab.info.eol,
  }))
  lastRecovery = lastRecovery.then(() => saveDrafts(drafts)).catch(report)
  return lastRecovery
}

/** Initializes one workspace once its root is bound and restores the working layout. */
async function initialize() {
  let preferredGit: string | undefined
  try { await tree.load() } catch (failure) { report(failure) }
  try {
    const layout = await loadLayout()
    appearance.value = layout.appearance
    preferredGit = layout.gitRepo ?? undefined
    sideSize.value = layout.sidebar + 'px'
    sidebarHidden.value = layout.sidebarHidden
    splitSize.value = layout.splitSize
    for (const path of layout.expanded) {
      try { await tree.load(path); expanded.value.push(path) } catch { /* Stale folder. */ }
    }
    for (const position of layout.tabs) await documents.open(position.path, position, false)
    for (const draft of await recoverDrafts()) await documents.recover(draft)
    const restore = documents.find(layout.active ?? '') ?? tabs.value[0]
    active.value = restore?.path ?? ''
    if (layout.second !== active.value) second.value = documents.find(layout.second ?? '')?.path ?? ''
  } catch (failure) { report(failure) }
  layoutReady = true
  void git.discover(preferredGit)
  try { await startWatcher() } catch (failure) { status.value = '文件监听不可用。聚焦窗口或手动刷新可核对磁盘。' + errorMessage(failure) }
}

/** Handles the window close request, retaining open work when the user cancels. */
async function closeWindow() {
  if (closing) return
  closing = true
  try {
    if (git.action.value && !(await confirmAction('关闭窗口将取消正在运行的 Git 任务。请重新打开仓库核对已发生的变更。'))) return
    if (git.action.value) git.cancel()
    if (tabs.value.some(tab => tab.saving)) { status.value = '请等文件保存完成。'; return }
    if (conflictDirty.value && !(await confirmAction('关闭窗口并放弃当前未经保存的冲突解决草稿？'))) return
    if (tabs.value.some(tab => tab.dirty) && !(await confirmAction('关闭窗口并放弃未保存的改动？'))) return
    await persist()
    await recoverable(true)
    await closeWorkspace()
  } catch (failure) { report(failure) }
  finally { closing = false }
}

/** Handles project shortcuts independently of the active input component. */
function keyboard(event: KeyboardEvent) {
  if (!event.ctrlKey || event.altKey) return
  const key = event.key.toLowerCase()
  if (key === 's' && current.value) { event.preventDefault(); void documents.save(current.value) }
  else if (key === 'o') { event.preventDefault(); void ws.pick() }
  else if (key === 'p' || (key === 'f' && event.shiftKey)) {
    event.preventDefault()
    search.value = true
    gitVisible.value = false
    searchScope.value = ''
  } else if (key === 'w' && current.value) { event.preventDefault(); void closeTab(current.value) }
}

/** Reconciles open files when focus returns after a missed notification. */
function focusedWindow() {
  if (layoutReady && Date.now() >= preventPollUntil) {
    preventPollUntil = Date.now() + 500
    void refresh()
    git.schedule()
  }
}

watch(() => ws.snapshot?.root, root => { if (root) void initialize() })
watch(gitRepo, () => { closeDiff(); historyTarget.value = undefined })
watch(() => [active.value, second.value], () => { blameDialog.value = false })
watch(() => gitSnapshot.value?.head, () => { historyGeneration.value++ })
watch(() => [appearance.value, sideSize.value, sidebarHidden.value, splitSize.value, active.value, second.value, gitRepo.value,
  expanded.value.join('\0'), tabs.value.map(tab => tab.path + ':' + tab.state.selection.main.anchor + ':' + tab.scroll).join('\0')], () => {
  if (!layoutReady) return
  if (layoutTimer) clearTimeout(layoutTimer)
  layoutTimer = setTimeout(() => { void persist() }, 500)
})
watch(() => tabs.value.map(tab => [tab.path, tab.dirty, tab.state.doc]), () => {
  if (!layoutReady || closing) return
  if (recoveryTimer) clearTimeout(recoveryTimer)
  recoveryTimer = setTimeout(() => { void recoverable() }, 900)
})
onMounted(async () => {
  window.addEventListener('keydown', keyboard)
  window.addEventListener('focus', focusedWindow)
  try {
    subscriptions = await Promise.all([
      onFilesChanged(batch => { void refresh(batch); git.schedule() }),
      getCurrentWindow().listen('workspace-git-changed', () => { historyGeneration.value++; git.schedule() }),
      getCurrentWindow().onCloseRequested(event => { event.preventDefault(); void closeWindow() }),
    ])
  } catch (failure) { report(failure) }
  void loadRecent()
  await ws.refresh()
})
onBeforeUnmount(() => {
  if (layoutTimer) clearTimeout(layoutTimer)
  if (recoveryTimer) clearTimeout(recoveryTimer)
  subscriptions.forEach(unlisten => unlisten())
  window.removeEventListener('keydown', keyboard)
  window.removeEventListener('focus', focusedWindow)
})
</script>

<template>
  <NConfigProvider :theme="naive.theme" :theme-overrides="naive.overrides" inline-theme-disabled>
    <div class="workbench" :style="styles">
      <header class="toolbar">
        <NButton size="small" secondary :disabled="ws.loading" :loading="ws.picking" @click="ws.pick()">
          <template #icon><NIcon :component="FolderOpen" /></template>
          打开文件夹
        </NButton>
        <template v-if="ws.snapshot">
          <NButton size="small" quaternary title="切换侧栏" aria-label="切换侧栏" @click="sidebarHidden = !sidebarHidden">
            <template #icon><NIcon :component="PanelLeft" /></template>
          </NButton>
          <NButton size="small" quaternary title="刷新" aria-label="刷新" @click="refreshAll">
            <template #icon><NIcon :component="RefreshCw" /></template>
          </NButton>
          <NButton size="small" quaternary title="搜索项目" aria-label="搜索项目"
            @click="search = !search; gitVisible = false; sidebarHidden = false; searchScope = ''">
            <template #icon><NIcon :component="Search" /></template>
          </NButton>
          <NButton size="small" quaternary title="Git 变更" aria-label="Git 变更"
            @click="gitVisible = !gitVisible; search = false; sidebarHidden = false">
            <template #icon><NIcon :component="GitBranch" /></template>
          </NButton>
          <NButton v-if="gitRepo !== null" size="small" quaternary title="Git 历史" aria-label="Git 历史" @click="toggleHistory">
            <template #icon><NIcon :component="History" /></template>
          </NButton>
          <NButton v-if="gitRepo !== null" size="small" quaternary @click="openAdvanced()">高级 Git</NButton>
          <span class="root-path" :title="ws.snapshot.root">{{ ws.snapshot.root }}</span>
        </template>
        <NSelect v-model:value="appearance" class="appearance" size="small" aria-label="主题" :options="appearanceOptions" />
      </header>

      <NAlert v-if="ws.error || error || status" type="warning" closable class="notice"
        @close="status = ''; error = ''; ws.error = ''">{{ error || status || ws.error }}</NAlert>

      <main v-if="ws.snapshot" class="main" :class="{ 'main-with-history': historyVisible && gitRepo !== null }">
        <NSplit :size="sidebarHidden ? '0px' : sideSize" :disabled="sidebarHidden" min="160px" max="460px"
          :resize-trigger-size="4" @update:size="(value: string | number) => sideSize = value">
          <template #1>
            <SearchPanel v-if="search && !sidebarHidden" :directory="searchScope" @result="showHit" />
            <GitPanel v-else-if="gitVisible && !sidebarHidden" :git="git" :dirty="dirtyPaths" :path-for="projectGitPath"
              :confirm="confirmAction" @diff="showDiff" @open="choose" @advanced="openAdvanced()" @conflict="openConflict" />
            <aside v-else-if="!sidebarHidden" class="files" aria-label="项目文件">
              <div class="file-controls">
                <NInput v-model:value="filter" placeholder="筛选已加载文件" size="small" aria-label="筛选文件" />
                <NDropdown :options="controls" trigger="click" @select="chooseOperation">
                  <NButton quaternary size="small">文件操作</NButton>
                </NDropdown>
              </div>
              <NCheckbox v-model:checked="generated" size="small" @update:checked="tree.reset().catch(report)">显示生成目录</NCheckbox>
              <NTree ref="treeView" block-line virtual-scroll :data="nodes" :pattern="filter" :render-prefix="treePrefix" :render-suffix="treeSuffix"
                :expanded-keys="expanded" :selected-keys="selected" :on-load="expandTree"
                @update:expanded-keys="(keys: Array<string | number>) => expanded = keys.map(String)"
                @update:selected-keys="selectTree" class="project-tree" />
              <p v-if="treeLimited" class="side-note">目录达到枚举上限</p>
            </aside>
          </template>

          <template #2>
            <GitDiff v-if="diffTarget" :git="git" :target="diffTarget" :revision="revisionTarget" :dirty="dirtyPaths" :path-for="projectGitPath"
              :confirm="confirmAction" @close="closeDiff" @open="choose" @step="stepDiff" />
            <section v-else class="document" aria-label="文档编辑器">
              <div class="document-bar tab-bar" aria-label="打开的标签">
                <div v-for="tab in tabs" :key="tab.path" class="editor-tab" :class="{ active: active === tab.path }">
                  <NButton quaternary size="small" :title="tab.path" @click="choose(tab.path)">
                    {{ leaf(tab.path) }}{{ tab.dirty ? ' · 未保存' : '' }}{{ tab.external ? ' ⚠' : '' }}
                  </NButton>
                  <NButton quaternary size="tiny" :aria-label="'关闭 '+leaf(tab.path)" @click="closeTab(tab)">×</NButton>
                </div>
              </div>
              <div v-if="current" class="document-bar actions">
                <NButton size="tiny" secondary :loading="current.saving" :disabled="current.info.preview || !!current.external"
                  @click="documents.save(current)">
                  <template #icon><NIcon :component="Save" /></template>保存
                </NButton>
                <NButton quaternary size="tiny" @click="chooseOperation('saveAs')">另存</NButton>
                <NButton quaternary size="tiny" @click="locate(current.path)">定位</NButton>
                <NButton quaternary size="tiny" :disabled="tabs.length < 2" @click="toggleSplit">
                  {{ second ? '关闭分屏' : '分屏' }}
                </NButton>
                <NButton quaternary size="tiny" @click="current.wrapped = !current.wrapped">换行显示</NButton>
                <NButton v-if="gitRepo !== null" quaternary size="tiny" @click="showFileHistory()">文件历史</NButton>
                <NSelect v-if="blameDocument" v-model:value="blameMode" size="tiny" class="blame-setting"
                  aria-label="Blame 显示方式" :options="blameModes" />
                <NButton v-if="blameDocument" quaternary size="tiny" @click="blameDialog = true">逐行归因</NButton>
                <NPopover v-if="tooltipBlame" trigger="hover" @update:show="show => show && blameHover()">
                  <template #trigger>
                    <NButton size="tiny" quaternary :aria-label="tooltipBlame.entry?.oid ? '定位归因提交 ' + tooltipBlame.entry.oid : '当前行归因'"
                      @click="tooltipBlame.entry?.oid && showFileHistory(undefined, tooltipBlame.entry.oid, tooltipBlame.entry.path)">
                      第 {{ tooltipBlame.line }} 行归因
                    </NButton>
                  </template>
                  <pre class="blame-tooltip">{{ tooltipBlame.title }}</pre>
                </NPopover>
                <NSelect v-model:value="current.languageName" size="tiny" class="language-select" aria-label="语法高亮"
                  :options="['', '纯文本', 'Java', 'JavaScript', 'TypeScript', 'Vue', 'Rust', 'Python', 'JSON', 'XML', 'HTML', 'SQL'].map(value => ({ value, label: value || '自动高亮' }))" />
                <NSpin v-if="loading" size="small" aria-label="正在读取文件" />
              </div>
              <NAlert v-if="current?.external" type="warning" class="notice">
                {{ current.external === 'deleted' ? '磁盘文件已删除，当前缓冲仍保留。' : '磁盘内容已修改。' }}
                <div class="actions">
                  <NButton size="tiny" @click="reloadCurrent">重载磁盘内容</NButton>
                  <NButton v-if="current.external === 'changed'" size="tiny" @click="compareCurrent">比较</NButton>
                  <NButton v-if="current.external === 'changed'" size="tiny" @click="overwrite">确认覆盖</NButton>
                </div>
              </NAlert>
              <div v-if="!primary" class="editor-empty">选择文件以读取内容</div>
              <div v-else class="editors">
                <NSplit v-if="secondary" :size="splitSize" :min="0.2" :max="0.8" @update:size="value => splitSize = value">
                  <template #1><EditorPane :tab="primary" :jump="jump" :blame="current === primary && blameMode === 'line' ? attribution : undefined"
                    :blame-hover="blameHover" @blame="oid => showFileHistory(undefined, oid, attribution?.entry?.path)" @update="documents.update"
                    @focus="tab => focused = tab.path" @save="documents.save" /></template>
                  <template #2><EditorPane :tab="secondary" :jump="jump" :blame="current === secondary && blameMode === 'line' ? attribution : undefined"
                    :blame-hover="blameHover" @blame="oid => showFileHistory(undefined, oid, attribution?.entry?.path)" @update="documents.update"
                    @focus="tab => focused = tab.path" @save="documents.save" /></template>
                </NSplit>
                <EditorPane v-else :tab="primary" :jump="jump" :blame="blameMode === 'line' ? attribution : undefined"
                  :blame-hover="blameHover" @blame="oid => showFileHistory(undefined, oid, attribution?.entry?.path)" @update="documents.update"
                  @focus="tab => focused = tab.path" @save="documents.save" />
              </div>
            </section>
          </template>
        </NSplit>
        <BlameDialog v-if="blameDialog && blameDocument && current" :document="blameDocument" :text="current.state.doc.toString()"
          :generation="historyGeneration" @close="blameDialog = false" @select="(oid, original) => showFileHistory(undefined, oid, original)" />
        <GitHistory v-if="historyVisible && gitRepo !== null" :repo="gitRepo" :target="historyTarget"
          :generation="historyGeneration" :palette-version="appearance" @close="historyVisible = false"
          @diff="showRevision" @back="closeDiff" @manage="openAdvanced" />
      </main>

      <main v-else class="launcher">
        <NSpin v-if="ws.loading" size="small" />
        <template v-else>
          <NIcon :component="FolderOpen" size="30" />
          <h1>代码工作台</h1>
          <div v-if="recent.length" class="recent" aria-label="最近项目">
            <h2>最近项目</h2>
            <div v-for="root in recent" :key="root" class="recent-row">
              <NButton quaternary size="small" :title="root" @click="recentAction(root)">{{ root }}</NButton>
              <NButton quaternary size="tiny" aria-label="移除最近项目" @click="recentAction(root, true)">×</NButton>
            </div>
          </div>
        </template>
      </main>

      <footer v-if="ws.snapshot" class="status" aria-label="工作区状态">
        <NIcon :component="GitBranch" />
        <span v-if="gitCounts" :title="gitChosen?.root">
          已暂存 {{ gitCounts.staged }} · 未暂存 {{ gitCounts.unstaged }} · 未跟踪 {{ gitCounts.untracked }}
        </span>
        <span v-else-if="ws.snapshot.git.kind === 'repository'" :title="ws.snapshot.git.root">
          已暂存 {{ ws.snapshot.git.staged }} · 未暂存 {{ ws.snapshot.git.unstaged }} · 未跟踪 {{ ws.snapshot.git.untracked }}
        </span>
        <span v-else-if="ws.snapshot.git.kind === 'ordinaryDirectory'">普通目录</span>
        <span v-else-if="ws.snapshot.git.kind === 'unavailable'">Git 不可用</span>
        <span v-else :title="ws.snapshot.git.reason">Git 状态读取失败</span>
        <span v-if="current?.info.preview" class="dirty">大文件 · 只读预览</span>
        <span v-else-if="current?.info.readOnly" class="dirty">只读</span>
        <NButton v-if="current" quaternary size="tiny" class="encoding" @click="openProperties">
          {{ current.info.encoding }}{{ current.info.guessed ? '（推测）' : '' }}
          {{ current.info.bom ? ' · BOM' : '' }} · {{ current.info.eol }}
        </NButton>
      </footer>

      <GitAdvanced v-if="advancedOpen && gitRepo !== null" :style="styles" :git="git" :dirty="dirtyPaths" :source="advancedSource"
        :generation="historyGeneration" :confirm="confirmAction" @close="advancedOpen = false"
        @diff="openStashDiff" @conflict="openConflict" />
      <GitConflict v-if="conflictPath && gitRepo !== null" :style="styles" :git="git" :path="conflictPath" :dirty="dirtyPaths"
        :path-for="projectGitPath" :confirm="confirmAction" @close="closeConflict" @dirty="value => conflictDirty = value" />

      <NModal v-model:show="compareDialog" preset="card" title="磁盘版本与本地缓冲" class="compare-dialog">
        <div class="compare-columns">
          <NInput type="textarea" readonly :value="compareDisk" :rows="14" aria-label="磁盘版本" />
          <NInput type="textarea" readonly :value="compareLocal" :rows="14" aria-label="本地缓冲" />
        </div>
      </NModal>
      <NModal v-model:show="propertyDialog" preset="card" title="编码与换行" class="operation-dialog">
        <div class="dialog-fields">
          <NSelect v-model:value="codec" :options="codepages" aria-label="编码" />
          <NSelect v-model:value="newline" clearable :options="endings" placeholder="保持原换行" aria-label="换行" />
          <NCheckbox v-model:checked="bom">包含 BOM</NCheckbox>
          <div class="actions">
            <NButton @click="reinterpret">按编码重新读取</NButton>
            <NButton type="primary" @click="convert">转换保存</NButton>
          </div>
        </div>
      </NModal>
      <NModal v-model:show="fileDialog" preset="card" title="项目内相对路径" class="operation-dialog">
        <div class="dialog-fields">
          <NInput v-model:value="fileInput" aria-label="项目内相对路径" @keydown.enter="applyOperation" />
          <NButton type="primary" @click="applyOperation">确认</NButton>
        </div>
      </NModal>
      <NModal :show="confirmDialog" preset="dialog" title="确认操作" :content="confirmText"
        positive-text="确认" negative-text="取消" @positive-click="resolveConfirm(true)"
        @negative-click="resolveConfirm(false)" @close="resolveConfirm(false)"
        @mask-click="resolveConfirm(false)" @esc="resolveConfirm(false)" />
    </div>
  </NConfigProvider>
</template>
