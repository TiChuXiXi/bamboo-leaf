<script setup lang="ts">
import BlLoading from './BlLoading.vue'
// Coordinate a single project window, its lazy file tree, editor panes and recoverable layout.
import { BookOpen, ChevronDown, Columns2, FileCode, FileDiff, Folder, FolderOpen, GitBranch, History, LocateFixed, Minus, Paintbrush, Pin, Search, RefreshCw, Settings, Square, X } from '@lucide/vue'
import {
  NAlert, NButton, NCheckbox, NConfigProvider, NDropdown, NIcon, NInput, NModal, NPopover, NSelect, NSplit, NTree,
} from 'naive-ui'
import type { TreeInst, TreeOption } from 'naive-ui'
import { computed, defineAsyncComponent, h, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { invoke } from '@tauri-apps/api/core'
import { getVersion } from '@tauri-apps/api/app'
import windowMark from '../src-tauri/icons/window-icon.png'
import type { UnlistenFn } from '@tauri-apps/api/event'
import { useDocuments } from './documents'
import type { DocumentTab } from './documents'
import { useFileTree } from './file-tree'
import FileTypeIcon from './FileTypeIcon.vue'
import {
  changeEntry, closeWorkspace, errorMessage, loadLayout, onFilesChanged, recentProjectInfo, relocateRecent, setRecentPin,
  readDocument, recoverDrafts, saveDrafts, saveLayout, startWatcher, useRecent,
} from './ipc'
import type { FileChanges, RecentProject, SearchHit } from './ipc'
import { cssTokens, naiveTokens, regionTokens, resolveTheme } from './theme'
import { emptyBook, readAppearance } from './appearance-client'
import type { AppearanceView, Theme } from './appearance-client'
import type { Appearance } from './theme'
import { useWorkspace } from './workspace-store'
import { useGitWorkspace } from './git-workspace'
import type { Branch, Comparison, DiffTarget, DiffViewState, Repository } from './git-workspace'
import type { AdvancedPane } from './git-advanced'
import { branchCommands, branchRef, remoteBranch } from './git-branches'
import type { BranchCommand } from './git-branches'
import type { FileHistoryTarget, HistoryNavigation, RevisionDiff } from './git-history'
import { useBlame } from './blame'

const EditorPane = defineAsyncComponent(() => import('./EditorPane.vue'))
const SearchPanel = defineAsyncComponent(() => import('./SearchPanel.vue'))
const QuickSearch = defineAsyncComponent(() => import('./QuickSearch.vue'))
const GitPanel = defineAsyncComponent(() => import('./GitPanel.vue'))
const GitDiff = defineAsyncComponent(() => import('./GitDiff.vue'))
const GitHistory = defineAsyncComponent(() => import('./GitHistory.vue'))
const GitAdvanced = defineAsyncComponent(() => import('./GitAdvanced.vue'))
const GitBranches = defineAsyncComponent(() => import('./GitBranches.vue'))
const GitSync = defineAsyncComponent(() => import('./GitSync.vue'))
const GitRemotes = defineAsyncComponent(() => import('./GitRemotes.vue'))
const GitConflict = defineAsyncComponent(() => import('./GitConflict.vue'))
const BlameDialog = defineAsyncComponent(() => import('./BlameDialog.vue'))
const GitReview = defineAsyncComponent(() => import('./GitReview.vue'))
const AppearanceSettings = defineAsyncComponent(() => import('./AppearanceSettings.vue'))
const ProjectPreview = defineAsyncComponent(() => import('./ProjectPreview.vue'))
const WallpaperLayer = defineAsyncComponent(() => import('./WallpaperLayer.vue'))
const git = useGitWorkspace()
const reviewVisible = ref(false)
const reviewGeneration = ref(0)
const reviewComparison = shallowRef<{ path: string; data: Comparison }>()
const reviewPanel = ref<InstanceType<typeof GitReview>>()
const filePreview = shallowRef<{ path: string; kind: 'image' | 'markdown' }>()
const previewGeneration = ref(0)
const gitVisible = ref(false)
const gitPanelOpened = ref(false)
const preparingCommit = ref(false)
const professionalCommit = ref(false)
const reviewOpened = ref(false)
const searchOpened = ref(false)
const diffTarget = ref<DiffTarget>()
const revisionTarget = ref<RevisionDiff>()
interface DiffTab {
  key: string
  target: DiffTarget
  revision?: RevisionDiff
  view?: DiffViewState
}
const diffTabs = ref<DiffTab[]>([])
const selectedDiff = ref<DiffTab>()
const comparisonActive = computed(() => !!selectedDiff.value || !!reviewComparison.value)
const tabTrack = ref<HTMLElement>()
const tabScrollbar = ref<HTMLElement>()
const tabScrollWidth = ref(0)
const tabHasOverflow = ref(false)

// Keep the overlay scrollbar aligned with the real tab strip. The observer follows the mounted strip.
watch(tabTrack, (track, _previous, onCleanup) => {
  if (!track) return
  const update = () => {
    tabScrollWidth.value = track.scrollWidth
    tabHasOverflow.value = track.scrollWidth > track.clientWidth + 1
    // The overlay may be created by this update after the next render.
    void nextTick(syncTabScrollbar)
  }
  const resize = new ResizeObserver(update)
  const mutation = new MutationObserver(update)
  resize.observe(track)
  mutation.observe(track, { childList: true, subtree: true, characterData: true })
  update()
  onCleanup(() => { resize.disconnect(); mutation.disconnect() })
}, { flush: 'post' })

/** Copies the tab strip's scroll position to the overlay. Reads and updates only this window. */
function syncTabScrollbar() {
  if (tabTrack.value && tabScrollbar.value) tabScrollbar.value.scrollLeft = tabTrack.value.scrollLeft
}



const tabMenu = computed(() => [
  ...tabs.value.map(tab => ({ key: 'file:' + tab.path, label: leaf(tab.path) + (tab.dirty ? ' •' : '') })),
  ...diffTabs.value.map(tab => ({ key: 'diff:' + tab.key, label: leaf(tab.target.path) + ' · ' + diffTabContext(tab) })),
])

/** Returns the comparison layer for a tab's caption. Does not read or change Git state. */
function diffTabContext(tab: DiffTab): string {
  return tab.revision ? '历史' : tab.target.mode === 'index' ? '暂存' : '工作区'
}

/** Selects an open document or exact comparison key from the tab menu. Updates the central view. */
function selectTab(key: string): void {
  if (key.startsWith('file:')) { void choose(key.slice('file:'.length)); return }
  const tab = diffTabs.value.find(item => key === 'diff:' + item.key)
  if (tab) activateDiff(tab)
}

/** Moves to the adjacent tab in the current strip, wrapping at its edges. Keeps document and Diff navigation separate. */
function stepTab(direction: -1 | 1) {
  const comparison = comparisonActive.value
  const prefix = comparison ? 'diff:' : 'file:'
  const entries = tabMenu.value.filter(item => item.key.startsWith(prefix))
  if (!entries.length) return
  const activeKey = comparison ? selectedDiff.value?.key : active.value
  const currentIndex = entries.findIndex(item => item.key === prefix + activeKey)
  const nextIndex = currentIndex < 0 ? (direction > 0 ? 0 : entries.length - 1)
    : (currentIndex + direction + entries.length) % entries.length
  const next = entries[nextIndex]
  if (next && nextIndex !== currentIndex) selectTab(next.key)
}

/** Closes the visible surface and reuses the document's existing dirty-buffer confirmation when necessary. */
function closeVisibleSurface() {
  if (reviewComparison.value) reviewComparison.value = undefined
  else if (selectedDiff.value) removeDiffTab(selectedDiff.value)
  else if (filePreview.value) filePreview.value = undefined
  else if (current.value) void closeTab(current.value)
}

/** Activates a tab's exact Git comparison. File and review state stay in their own owners. */
function activateDiff(tab: DiffTab) {
  reviewComparison.value = undefined
  filePreview.value = undefined
  selectedDiff.value = tab
  diffTarget.value = tab.target
  revisionTarget.value = tab.revision
}

/** Opens a bounded Diff tab and reuses existing display state for the same scoped comparison. */
function openDiffTab(target: DiffTarget, revision?: RevisionDiff) {
  const key = JSON.stringify(revision ?? [gitRepo.value, target.path, target.mode])
  let tab = diffTabs.value.find(item => item.key === key)
  if (!tab) {
    tab = { key, target, revision }
    diffTabs.value = [...diffTabs.value.slice(-11), tab]
  }
  activateDiff(tab)
}

/** Stores only presentation state from the mounted Diff. Never retains comparison content. */
function retainDiff(key: string, state: DiffViewState) {
  const tab = diffTabs.value.find(candidate => candidate.key === key)
  if (tab) tab.view = state
}

/** Closes a specific comparison tab and selects its neighbor if it was active. */
function removeDiffTab(tab: DiffTab) {
  const index = diffTabs.value.findIndex(candidate => candidate.key === tab.key)
  if (index === -1) return
  diffTabs.value.splice(index, 1)
  if (selectedDiff.value?.key !== tab.key) return
  const neighbor = diffTabs.value[index] ?? diffTabs.value[index - 1]
  if (neighbor) activateDiff(neighbor)
  else closeDiff()
}
const historyVisible = ref(false)
const historyOpened = ref(false)
// New workspaces dock history under the file pane and editor. Restore explicit layout choices below.
const historyFullWidth = ref(true)
const historyFiltersShown = ref(false)
const historyMaximized = ref(false)
// Use the concept proportions for new layouts. The persisted ratio still takes precedence.
const historyRatio = ref(0.40)
const workArea = ref<HTMLElement>()
const historyDockStyle = computed(() => ({
  '--history-ratio': (historyRatio.value * 100) + '%',
  '--history-inset': historyFullWidth.value || overlaySidebar.value || !sidebarShown.value ? '0px' : String(shownSidebarSize.value),
}))
const historyTarget = ref<FileHistoryTarget>()
const historyNavigation = ref<HistoryNavigation>()
const historyGeneration = ref(0)
const blameMode = ref('line')
const blameDialog = ref(false)
const fileSearchNonce = ref(0)
// Keep editor-level selectors in the same menu as other document commands.
const languageOptions = ['', '纯文本', 'Java', 'JavaScript', 'TypeScript', 'Vue', 'Rust', 'Python', 'JSON', 'XML', 'HTML', 'SQL']
const editorActions = computed(() => {
  const tab = current.value
  return [
    { label: '另存', key: 'saveAs' }, { label: '定位', key: 'locate' },
    { label: tab && bookmarks.value.includes(tab.path) ? '移除书签' : '添加书签', key: 'bookmark' },
    ...(/\.(md|markdown)$/i.test(tab?.path ?? '') ? [{ label: '预览 Markdown', key: 'preview' }] : []),
    { label: tab?.wrapped ? '关闭换行显示' : '换行显示', key: 'wrap' },
    { label: '文件历史', key: 'history', disabled: gitRepo.value === null },
    { label: '查看各行提交记录', key: 'blame', disabled: !blameDocument.value },
    { label: '行提交记录显示方式', key: 'blame-mode', disabled: !blameDocument.value, children: blameModes.map(option => ({
      label: option.label, key: 'blame-mode:' + option.value, disabled: blameMode.value === option.value,
    })) },
    { label: '语法高亮', key: 'syntax', children: languageOptions.map(value => ({
      label: value || '自动高亮', key: 'syntax:' + value, disabled: tab?.languageName === value,
    })) },
  ]
})

/** Runs the active editor's context command, reusing normal document and Git entry points. */
function selectEditorAction(action: string) {
  const tab = current.value
  if (!tab) return
  if (action.startsWith('syntax:')) {
    const language = action.slice('syntax:'.length)
    if (languageOptions.includes(language)) tab.languageName = language
    return
  }
  if (action.startsWith('blame-mode:')) {
    const mode = blameModes.find(option => 'blame-mode:' + option.value === action)
    if (mode) blameMode.value = mode.value
    return
  }
  switch (action) {
    case 'saveAs': void chooseOperation('saveAs'); break
    case 'locate': void locate(tab.path); break
    case 'bookmark': toggleBookmark(tab.path); break
    case 'preview': openPreview(tab.path, 'markdown'); break
    case 'wrap': tab.wrapped = !tab.wrapped; break
    case 'history': void showFileHistory(); break
    case 'blame': blameDialog.value = true; break
  }
}
let historyNonce = 0
const advancedOpen = ref(false)
const advancedSource = ref<string>()
const advancedPane = ref<AdvancedPane>('recovery')
const advancedScopeTitle = ref('')
const branchesOpen = ref(false)
const remotesOpen = ref(false)
const syncOperation = ref<'fetch' | 'pull' | 'push' | 'inspect'>()
const contextBranch = shallowRef<{ branch: Branch; x: number; y: number }>()
const branchDialog = shallowRef<{ operation: 'create' | 'rename' | 'track'; branch?: Branch }>()
const branchInput = ref('')
const conflictPath = ref<string>()
const conflictDirty = ref(false)
const gitRepo = git.repo
const historyDockShown = computed(() => historyVisible.value && gitRepo.value !== null)
const gitSnapshot = git.snapshot
const gitChosen = git.chosen
const gitCounts = computed(() => {
  const current = gitSnapshot.value
  if (!current) return null
  return {
    tracked: current.changes.filter(row => !row.conflict && !row.untracked && !row.ignored).length,
    staged: current.changes.filter(row => !row.conflict && row.index !== '.').length,
    unstaged: current.changes.filter(row => !row.conflict && !row.untracked && !row.ignored && row.worktree !== '.').length,
    untracked: current.changes.filter(row => row.untracked).length,
    conflicts: current.changes.filter(row => row.conflict).length,
  }
})
const ws = useWorkspace()
const documents = useDocuments(tab => gitSnapshot.value?.changes.some(change =>
  change.conflict && projectGitPath(change.path) === tab.path) ?? false)
const tree = useFileTree()
const { tabs, active, second, loading, error } = documents

// File tab actions always use the tab that opened the menu, including when that tab is inactive.
type FileTabAction = 'close' | 'others' | 'all' | 'unmodified' | 'left' | 'right'
  | 'copy-relative' | 'copy-absolute' | 'locate' | 'split-right' | 'history'
const fileTabContext = shallowRef<{ tab: DocumentTab; x: number; y: number }>()
const fileTabOptions = computed(() => {
  const tab = fileTabContext.value?.tab
  if (!tab) return []
  return [
    { label: '关闭', key: 'close', disabled: tab.saving },
    { label: '关闭其他标签页', key: 'others', disabled: !tabs.value.some(item => item !== tab && !item.saving) },
    { label: '关闭所有标签页', key: 'all', disabled: !tabs.value.some(item => !item.saving) },
    { label: '关闭未修改的标签页', key: 'unmodified', disabled: !tabs.value.some(item => !item.dirty && !item.saving) },
    { label: '关闭左侧标签页', key: 'left', disabled: !fileTabsToClose('left', tab).some(item => !item.saving) },
    { label: '关闭右侧标签页', key: 'right', disabled: !fileTabsToClose('right', tab).some(item => !item.saving) },
    { type: 'divider' as const, key: 'file-tab-divider' },
    { label: '复制路径', key: 'copy-path', children: [
      { label: '相对项目路径', key: 'copy-relative' },
      { label: '绝对路径', key: 'copy-absolute' },
    ] },
    { label: '在项目文件中定位', key: 'locate' },
    { label: '在右侧分屏打开', key: 'split-right', disabled: tabs.value.length < 2 },
    { label: '查看文件版本历史', key: 'history', disabled: !git.repos.value.some(item => repositoryPath(tab.path, item)) },
  ]
})

// Reveal the active tab after a file or comparison switches, without scrolling any ancestor pane.
watch([active, selectedDiff, reviewComparison], async () => {
  await nextTick()
  const track = tabTrack.value
  const tab = track?.querySelector<HTMLElement>('.editor-tab.active')
  if (!track || !tab) return
  const visible = track.getBoundingClientRect()
  const selected = tab.getBoundingClientRect()
  if (selected.left < visible.left) track.scrollLeft += selected.left - visible.left
  if (selected.right > visible.right) track.scrollLeft += selected.right - visible.right
})
const { data: nodes, limited: treeLimited, selected, expanded, generated } = tree
const treeView = ref<TreeInst>()
const appearance = ref<Appearance>('light')
const appearanceView = shallowRef<AppearanceView>({ book: emptyBook(), revision: '', warning: null })
const themeId = ref<string | null>(null)
// A minimized settings session still owns its draft, close guard and live theme.
const settingsSession = ref(false)
const settingsOpen = ref(false)
const settingsSection = ref<'simple' | 'behavior'>('simple')
const settingsPanel = ref<{ canClose: (exitWindow?: boolean) => Promise<boolean>; modified: boolean }>()
const settingsPending = computed(() => !settingsOpen.value && !!settingsPanel.value?.modified)
const pendingSettingsLabel = '有未保存的设置'
const previewChoice = shallowRef<{ selection: string; draft?: Theme }>()
const scheme = window.matchMedia('(prefers-color-scheme: dark)')
const systemDark = ref(scheme.matches)
const bookmarks = ref<string[]>([])
const recentFiles = ref<string[]>([])
const sideSize = ref<number | string>('350px')
const sidebarHidden = ref(false)
const integratedFrame = ref(false)
const viewportWidth = ref(window.innerWidth)
const splitSize = ref<number | string>(0.5)
const appearanceOptions = [
  { label: '浅色', value: 'light' }, { label: '深色', value: 'dark' }, { label: '暖色', value: 'warm' },
]
const behavior = computed(() => appearanceView.value.book.behavior)
const selectedTheme = computed(() => themeId.value ?? behavior.value.defaultTheme ?? appearance.value)
const activeTheme = computed(() => resolveTheme(
  previewChoice.value?.selection ?? selectedTheme.value, appearanceView.value.book.themes, systemDark.value, previewChoice.value?.draft,
))
const toolbarMenu = [
  { label: '打开文件夹   Ctrl+O', key: 'open' },
  { label: '复制项目路径', key: 'copy-root' },
  { label: '关闭项目窗口', key: 'close' },
  ...appearanceOptions.map(option => ({ label: option.label + '主题', key: option.value })),
]
// The branch and synchronization menus share the same repository command dispatcher.
const syncMenu = [
  { label: '获取远程信息', key: 'fetch' }, { label: '拉取更新', key: 'pull' },
  { label: '推送提交', key: 'push' }, { label: '查看待同步提交', key: 'inspect' },
]
const gitMenu = computed(() => [
  { type: 'group' as const, key: 'changes', label: '修改与提交', children: [
    { label: '提交  Ctrl+K', key: 'commit' }, { label: '提交并推送', key: 'commit-push' },
    { label: '查看工作区变更', key: 'changes-view' },
    ...(gitSnapshot.value?.operation ? [{ label: '处理进行中的操作', key: 'recovery' }] : []),
  ] },
  { type: 'group' as const, key: 'sync', label: '远程同步', children: syncMenu },
  { type: 'group' as const, key: 'versions', label: '分支与版本', children: [
    { label: '新建分支', key: 'branch-create' }, { label: '浏览分支', key: 'branches' },
    { label: '合并分支', key: 'merge' }, { label: '版本标签', key: 'tags' }, { label: '版本历史', key: 'history' },
  ] },
  { label: '临时保存修改与记录', key: 'stash' },
  { type: 'group' as const, key: 'configuration', label: '仓库设置', children: [
    { label: '远程仓库设置', key: 'remotes' },
    { label: professionalCommit.value ? '按文件选择提交' : '显示暂存区', key: 'commit-mode' },
  ] },
  { label: '重新整理提交历史（Rebase）', key: 'rebase' },
])
const branchWritable = computed(() => !!gitSnapshot.value?.writable && !gitSnapshot.value.operation && !git.action.value && !git.loading.value)
const branchClean = computed(() => !dirtyPaths.value.length && !gitSnapshot.value?.changes.some(row => !row.ignored))
const branchMenu = computed(() => contextBranch.value
  ? branchCommands(contextBranch.value.branch, gitSnapshot.value?.branch, branchWritable.value, branchWritable.value && branchClean.value,
    git.refs.value?.remotes ?? []).filter(item => item.key !== 'favorite') : [])
const syncTooltip = computed(() => git.refs.value?.lastFetch
  ? '跟踪信息 · 最近获取 ' + new Date(git.refs.value.lastFetch * 1000).toLocaleString()
  : '暂无获取时间，显示本地跟踪信息')

/** Opens the change tool and takes the user to the requested field without changing the editor tab. */
function showCommitPanel(focus: boolean, push = false) {
  if (!gitVisible.value || !sidebarShown.value) switchTool('changes')
  if (!focus) return
  void nextTick(() => {
    const field = document.querySelector<HTMLInputElement>('input[placeholder="提交说明"]')
    field?.focus()
    if (push) git.notice.value = '勾选本次提交的文件并填写说明后，选择「提交并推送」。'
  })
}

/** Routes one menu intent to its own view, range or explicit operation dialog. */
function selectGitMenu(key: string) {
  if (key === 'fetch' || key === 'pull' || key === 'push' || key === 'inspect') {
    git.notice.value = ''
    syncOperation.value = key
  } else if (key === 'remotes') openRemotes()
  else if (key === 'merge' || key === 'rebase' || key === 'stash' || key === 'tags' || key === 'recovery') {
    openAdvanced(undefined, key)
  } else if (key === 'branches') branchesOpen.value = true
  else if (key === 'history') showHistoryRange('all')
  else if (key === 'branch-create') openBranchDialog('create')
  else if (key === 'commit-mode') { professionalCommit.value = !professionalCommit.value; showCommitPanel(false) }
  else if (key === 'commit' || key === 'commit-push' || key === 'changes-view') showCommitPanel(key !== 'changes-view', key === 'commit-push')
}

/** Opens local remote addresses without starting any network operation. */
function openRemotes() {
  syncOperation.value = undefined
  git.notice.value = ''
  remotesOpen.value = true
}

/** Selects an explicit branch or two-tip synchronization range for history without checking it out. */
function showHistoryRange(reference: string, exclude?: string) {
  syncOperation.value = undefined
  historyTarget.value = undefined
  historyNavigation.value = { reference, exclude, nonce: ++historyNonce }
  historyVisible.value = true
}

/** Opens and prefills the form for create, rename, or remote tracking. */
function openBranchDialog(operation: 'create' | 'rename' | 'track', branch?: Branch) {
  if (!branchWritable.value) return
  branchDialog.value = { operation, branch }
  branchInput.value = operation === 'rename' ? branch?.name ?? '' : operation === 'track' && branch
    ? remoteBranch(branch, git.refs.value?.remotes ?? [])?.target ?? '' : ''
}

/** Executes the explicit naming action using the selected source version and current scope. */
async function applyBranchName() {
  const task = branchDialog.value
  const snapshot = gitSnapshot.value
  const name = branchInput.value.trim()
  if (!task || !snapshot || !name || !branchWritable.value || task.operation === 'track' && !branchClean.value) return
  const branch = task.branch
  const kind = task.operation === 'rename' ? 'branch_rename' : task.operation === 'track' ? 'branch_track' : branch ? 'branch_at' : 'branch_create'
  const options = branch ? { source: task.operation === 'track' ? branchRef(branch) : branch.oid, expected: branch.oid } : undefined
  const target = task.operation === 'rename' ? branch?.name : name
  if (await git.run(kind, { target, renamed: name, options, confirmed: true }, snapshot.stamp)) branchDialog.value = undefined
}

/** Shows a branch's available commands from the history reference tree. */
function showBranchContext(reference: string, event: MouseEvent) {
  const branch = git.refs.value?.branches.find(item => branchRef(item) === reference)
  if (branch) contextBranch.value = { branch, x: event.clientX, y: event.clientY }
}

/** Dispatches the context menu only if its original branch still belongs to this repository. */
function selectBranchContext(key: BranchCommand) {
  const branch = contextBranch.value?.branch
  contextBranch.value = undefined
  if (branch) void applyBranchCommand(key, branch)
}

/** Applies an action to this exact reference. Risky commands require separate confirmation. */
async function applyBranchCommand(key: BranchCommand, branch: Branch) {
  const snapshot = gitSnapshot.value
  const repo = gitRepo.value
  const reference = branchRef(branch)
  if (key === 'browse') { showHistoryRange(reference); return }
  if (key === 'compare' && snapshot?.head) {
    historyTarget.value = undefined
    historyNavigation.value = { left: snapshot.head, right: branch.oid, nonce: ++historyNonce }
    historyVisible.value = true
    return
  }
  if (!snapshot || repo === null || !branchWritable.value) return
  if (key === 'create' || key === 'rename' || key === 'track') { openBranchDialog(key, branch); return }
  if (key === 'merge' || key === 'rebase') {
    openAdvanced(branch.oid, key, branch.name + ' → ' + snapshot.branch)
    return
  }
  const remote = remoteBranch(branch, git.refs.value?.remotes ?? [])
  if (key === 'switch') {
    if (!branchClean.value) { git.notice.value = '请先处理未保存或未提交的改动。'; return }
    await git.run('branch_switch', { target: branch.name, options: { expected: branch.oid } }, snapshot.stamp)
  } else if (remote && (key === 'removeRemote' || key === 'forcePush')) {
    const heading = key === 'removeRemote' ? '删除服务器上的分支 ' : '强制推送 ' + snapshot.branch + ' 到 '
    if (!await confirmAction(heading + branch.name + '？\n\n服务器版本必须仍是 ' + branch.oid) || gitRepo.value !== repo) return
    await git.run(key === 'removeRemote' ? 'branch_delete_remote' : 'push_lease', {
      ...remote, options: { expected: branch.oid }, confirmed: true,
    }, snapshot.stamp)
  } else if (!branch.remote && (key === 'remove' || key === 'forceRemove')) {
    const message = key === 'remove' ? 'Git 会检查是否已经合并。' : '尚未合并的提交可能失去分支入口。'
    if (!await confirmAction('删除本地分支 ' + branch.name + '？\n\n' + message) || gitRepo.value !== repo) return
    await git.run(key === 'remove' ? 'branch_delete' : 'branch_delete_force', {
      target: branch.name, options: { expected: branch.oid }, confirmed: true,
    }, snapshot.stamp)
  }
}

/** Dispatches a compact toolbar entry. Reuses the same actions as the full-width toolbar. */
function selectToolbarEntry(key: string) {
  if (key === 'open') void ws.pick()
  else if (key === 'copy-root' && ws.snapshot) void navigator.clipboard.writeText(ws.snapshot.root).catch(report)
  else if (key === 'close') void closeWindow()
  else if (key === 'light' || key === 'dark' || key === 'warm') setQuickTheme(key)
}
const styles = computed(() => cssTokens(activeTheme.value))
const logicalWidth = computed(() => viewportWidth.value / (Number(styles.value['--ui-scale']) || 1))
const compactSidebar = computed(() => logicalWidth.value < 960)
const shownSidebarSize = computed(() => compactSidebar.value ? '200px' : sideSize.value)
const overlaySidebar = computed(() => logicalWidth.value < 760)
const overlayOpened = ref(false)
const sidebarShown = computed(() => overlaySidebar.value ? overlayOpened.value : !sidebarHidden.value)
const workspaceName = computed(() => leaf(ws.snapshot?.root.replaceAll('\\', '/') ?? ''))
const treeMenu = ref<{ x: number; y: number }>()

/** Opens the side panel in the current geometry without saving an automatic narrow-window state. */
function revealSidebar() {
  if (overlaySidebar.value) overlayOpened.value = true
  else sidebarHidden.value = false
}

/** Switches the active side tool or collapses it if the same tool was clicked. */
function switchTool(tool: 'files' | 'changes' | 'search') {
  const activeTool = search.value ? 'search' : gitVisible.value || reviewVisible.value ? 'changes' : 'files'
  if (sidebarShown.value && activeTool === tool) {
    if (overlaySidebar.value) overlayOpened.value = false
    else sidebarHidden.value = true
    return
  }
  closeReview()
  search.value = tool === 'search'
  gitVisible.value = tool === 'changes'
  if (search.value) searchScope.value = ''
  revealSidebar()
}

/** Exposes the existing scoped search through the workbench toolbar. */
function openSearch() {
  closeReview()
  search.value = true
  searchScope.value = ''
  gitVisible.value = false
  revealSidebar()
}

/** Records the space available to the current window. Does not write saved panel preferences. */
function updateViewport() { viewportWidth.value = window.innerWidth }
const naive = computed(() => naiveTokens(activeTheme.value))
const regions = computed(() => ({
  title: regionTokens(activeTheme.value, 'title'), tools: regionTokens(activeTheme.value, 'tools'),
  files: regionTokens(activeTheme.value, 'files'), editor: regionTokens(activeTheme.value, 'editor'),
  tabs: regionTokens(activeTheme.value, 'tabs'), git: regionTokens(activeTheme.value, 'git'),
  history: regionTokens(activeTheme.value, 'history'), details: regionTokens(activeTheme.value, 'details'),
  status: regionTokens(activeTheme.value, 'status'), divider: regionTokens(activeTheme.value, 'divider'),
  overlay: regionTokens(activeTheme.value, 'overlay'),
}))
const navigation = computed(() => [
  { type: 'group' as const, label: '书签', key: 'bookmarks', children: bookmarks.value.map(path => ({ label: path, key: 'bookmark:' + path })) },
  { type: 'group' as const, label: '最近文件', key: 'recent', children: recentFiles.value.map(path => ({ label: path, key: 'recent:' + path })) },
].filter(entry => entry.children.length))
const recent = ref<RecentProject[]>([])
const recentFilter = ref('')
const recentSearch = ref<InstanceType<typeof NInput>>()
const selectedRecentRoot = ref<string>()
const invalidRecent = ref(new Set<string>())
const appVersion = ref('')
const filteredRecent = computed(() => {
  const query = recentFilter.value.trim().toLowerCase()
  return recent.value.filter(item => item.root.toLowerCase().includes(query))
})
// Assign a real key even for the default selection, and only change it when filtering or removal hides it.
watch(filteredRecent, items => {
  if (!items.some(item => item.root === selectedRecentRoot.value)) selectedRecentRoot.value = items[0]?.root
}, { flush: 'sync' })
const selectedRecent = computed(() => filteredRecent.value.find(item => item.root === selectedRecentRoot.value))

const projectTones = ['type', 'keyword', 'accent', 'warning', 'function', 'success'] as const
const recentClock = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' })

/** Returns initials for the recent project name and a stable accent derived from its path. */
function projectMonogram(root: string): { text: string; tone: string } {
  const name = leaf(root.replaceAll('\\', '/'))
  const words = name.split(/[\s_.-]+/).filter(Boolean)
  const text = words.length > 1 ? words.slice(0, 2).map(word => Array.from(word)[0]).join('') : Array.from(name).slice(0, 2).join('')
  const id = [...root.toLowerCase()].reduce((sum, character) => sum + character.codePointAt(0)!, 0)
  return { text: text.toUpperCase(), tone: projectTones[id % projectTones.length]! }
}

/** Formats a saved open time relative to this view. Leaves the exact time in the row tooltip. */
function recentTime(seconds: number): string {
  const minutes = Math.max(0, Math.floor((Date.now() / 1000 - seconds) / 60))
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return recentClock.format(-minutes, 'minute')
  if (minutes < 1440) return recentClock.format(-Math.floor(minutes / 60), 'hour')
  if (minutes < 10080) return recentClock.format(-Math.floor(minutes / 1440), 'day')
  return new Date(seconds * 1000).toLocaleDateString('zh-CN')
}

/** Moves the active recent project by key. Search keeps its focus while row navigation follows the active row. */
function recentKey(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
  const target = event.target
  if (!(target instanceof HTMLElement)) return
  const searchField = target instanceof HTMLInputElement && !!target.closest('.welcome-list-heading')
  const projectRow = target.closest<HTMLButtonElement>('.welcome-project')
  const items = filteredRecent.value
  const activeProject = selectedRecent.value
  if ((!searchField && !projectRow) || !activeProject) return
  if (event.key === 'Enter' && searchField) {
    event.preventDefault()
    void recentAction(activeProject.root)
    return
  }
  const index = items.indexOf(activeProject)
  const choices: Record<string, number> = { ArrowUp: index - 1, ArrowDown: index + 1 }
  if (projectRow) { choices.Home = 0; choices.End = items.length - 1 }
  const next = choices[event.key]
  if (next === undefined) return
  const item = items[Math.min(items.length - 1, Math.max(0, next))]
  if (!item) return
  event.preventDefault()
  selectedRecentRoot.value = item.root
  const list = target.closest('.welcome-projects')
  void nextTick(() => {
    const row = list?.querySelector('[data-recent="active"]')
    if (projectRow) row?.querySelector<HTMLButtonElement>('.welcome-project')?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest' })
  })
}

/** Opens the selected project's existing action menu when its row receives a context click. */
function showRecentMenu(event: MouseEvent, root: string) {
  selectedRecentRoot.value = root
  const row = event.currentTarget
  if (row instanceof HTMLElement) row.querySelector<HTMLElement>('button[aria-haspopup]')?.click()
}

/** Applies a welcome list action to an existing recorded project and reloads the list on success. */
async function recentMenu(item: RecentProject, action: string) {
  try {
    if (action === 'pin') await setRecentPin(item.root, !item.pinned)
    else if (action === 'remove') await useRecent(item.root, true)
    else if (action === 'locate' && await relocateRecent(item.root)) await ws.refresh()
    await loadRecent()
  } catch (failure) {
    if (String(failure) === 'recent_pins_full') status.value = '已置顶 11 个项目，请先取消一个置顶。'
    else report(failure)
  }
}
const search = ref(false)
const quickSearchOpen = ref(false)

/** Closes quick navigation and opens one selected document through the normal editor path. */
function openQuickResult(path: string) {
  quickSearchOpen.value = false
  void choose(path)
}
const searchScope = ref('')
const filter = ref('')
const status = ref('')
const focused = ref('')
const primary = computed(() => documents.find(active.value))
const secondary = computed(() => documents.find(second.value))
const current = computed(() => documents.find(focused.value) ?? primary.value)
const markdownSource = computed(() => {
  const preview = filePreview.value
  return preview?.kind === 'markdown' ? documents.find(preview.path)?.state.doc.toString() : undefined
})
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
// Keep empty rows free of commit controls even if Git can attribute the blank line.
const tooltipBlame = computed(() => {
  const caption = attribution.value
  const doc = current.value?.state.doc
  return caption && doc && doc.line(caption.line).text.trim() ? caption : undefined
})
const blameModes = [{ label: '在行尾显示', value: 'line' }, { label: '悬停时显示', value: 'hover' }, { label: '隐藏记录', value: 'off' }]
const jump = ref<{ path: string; line: number; column: number; end: number; id: number }>()
const selectedPath = computed(() => selected.value[0] ?? '')
const selectedNode = ref<TreeOption>()
const dirtyPaths = computed(() => tabs.value.filter(tab => tab.dirty).map(tab => tab.path))
// Preserve the Git status code and its layer in every tree marker.
const gitMarks = computed(() => {
  const labels = new Map<string, { text: string; title: string; layer: string }>()
  for (const row of gitSnapshot.value?.changes ?? []) {
    const path = projectGitPath(row.path)
    const original = row.original ? projectGitPath(row.original) : null
    const indexed = row.index !== '.' && !row.untracked && !row.ignored
    const working = row.worktree !== '.' && !row.untracked && !row.ignored
    const title = [indexed && '已暂存 ' + row.index, working && '未暂存 ' + row.worktree].filter(Boolean).join(' · ')
    if (path) {
      if (row.conflict) labels.set(path, { text: '!', title: '冲突', layer: 'conflict' })
      else if (row.untracked) labels.set(path, { text: 'A', title: '未跟踪', layer: 'untracked' })
      else if (row.ignored) labels.set(path, { text: 'I', title: '已忽略', layer: 'ignored' })
      else if (indexed || working) labels.set(path, {
        text: indexed && working ? row.index + ' · ' + row.worktree : indexed ? row.index : row.worktree,
        title, layer: working ? 'working' : 'index',
      })
    }
    if (original && original !== path) labels.set(original, { text: 'R', title: '已移动', layer: 'working' })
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
const confirmKind = ref<'action' | 'settings'>('action')
let reply: ((answer: boolean | null) => void) | undefined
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

/** Opens the requested section on a fresh visit or restores the minimized draft. Resolves after opening or reporting a load failure. */
async function openSettings(section: 'simple' | 'behavior' = 'simple'): Promise<void> {
  if (closing) return
  if (settingsSession.value) {
    settingsOpen.value = true
    return
  }
  try {
    await reloadAppearance()
    if (closing || settingsSession.value) return
    settingsSection.value = section
    settingsSession.value = true
    settingsOpen.value = true
  } catch (failure) { report(failure) }
}

/** Refreshes the current library on native change notifications. */
async function reloadAppearance() {
  appearanceView.value = await readAppearance()
}

/** Updates the system theme preference using the browser's native media event. */
function systemThemeChanged(event: MediaQueryListEvent) { systemDark.value = event.matches }

/** Sets a built-in theme override for this project and updates the legacy selector. */
function setQuickTheme(value: Appearance) {
  appearance.value = value
  themeId.value = value
}

/** Saves the selected scope after a native settings update and dismisses the preview. */
async function applySettings(view: AppearanceView, selection: string | null) {
  appearanceView.value = view
  const previous = themeId.value
  themeId.value = selection
  if (!selection && !behavior.value.defaultTheme) appearance.value = 'light'
  try {
    if (ws.snapshot) await persist(true)
    previewChoice.value = undefined
  } catch (failure) {
    themeId.value = previous
    throw failure
  }
}

/** Ends the settings session and restores the saved appearance. Takes no arguments and returns nothing. */
function closeSettings() {
  settingsOpen.value = false
  settingsSession.value = false
  previewChoice.value = undefined
}

/** Stores the pending selection or editable draft for the current window only. */
function previewTheme(selection: string, draft?: Theme) {
  previewChoice.value = { selection, draft }
}

/** Records a successful file selection in this project's bounded recent list. */
function rememberFile(path: string) {
  recentFiles.value = [path, ...recentFiles.value.filter(existing => existing !== path)].slice(0, 32)
}

/** Toggles the active file's project bookmark without changing the file. */
function toggleBookmark(path: string) {
  bookmarks.value = bookmarks.value.includes(path)
    ? bookmarks.value.filter(existing => existing !== path) : [path, ...bookmarks.value].slice(0, 60)
}

/** Switches the sidebar to review or restores the regular file tree when already active. */
function toggleReview() {
  const show = !reviewVisible.value
  if (!show) { closeReview(); return }
  if (gitRepo.value === null) return
  closeDiff()
  filePreview.value = undefined
  search.value = false
  gitVisible.value = false
  revealSidebar()
  reviewVisible.value = true
}

/** Clears the review panel and any comparison it opened. */
function closeReview() {
  reviewVisible.value = false
  reviewComparison.value = undefined
}

/** Displays a verified comparison supplied by the active review file. */
function showReviewDiff(path: string, data: Comparison) {
  closeDiff()
  filePreview.value = undefined
  reviewComparison.value = { path, data }
}

/** Opens the read-only preview while leaving the editor's state available. */
function openPreview(path: string, kind: 'image' | 'markdown') {
  closeDiff()
  filePreview.value = { path, kind }
  rememberFile(path)
}

/** Formats disk and IPC failures for the current window. */
function report(failure: unknown) { status.value = errorMessage(failure) }

/** Reads persisted recent roots for the launcher. */
async function loadRecent() {
  try {
    recent.value = await recentProjectInfo()

  } catch (failure) { report(failure) }
}

/** Opens or removes a previously selected project, refreshing the current window when needed. */
async function recentAction(root: string, remove = false) {
  status.value = ''
  try {
    if (await useRecent(root, remove)) await ws.refresh()
    if (remove) await loadRecent()
  } catch (failure) {
    if (String(failure).startsWith('folder_')) {
      invalidRecent.value = new Set([...invalidRecent.value, root])
      status.value = '无法打开这个项目。可以在项目菜单中重新定位或移除记录。'
    } else report(failure)
  }
}

/** Returns the directory portion of a relative path, including the empty project root. */
function parent(path: string) { return path.split('/').slice(0, -1).join('/') }

/** Returns the final file name for tab captions and the virtual tree. */
function leaf(path: string) { return path.split('/').at(-1) ?? path }

/** Renders the directory/file icon for an already available virtual tree option. */
function treePrefix({ option }: { option: Record<string, unknown> }) {
  const path = String(option.key ?? '')
  const directory = option.entryKind === 'directory'
  return h(FileTypeIcon, { path, directory, expanded: directory && expanded.value.includes(path) })
}

/** Binds a row tooltip and scoped right-click menu. Does not open or alter files. */
function treeNodeProps({ option }: { option: TreeOption }) {
  const key = typeof option.key === 'string' ? option.key : ''
  return {
    title: key,
    onContextmenu(event: MouseEvent) {
      if (!key || option.entryKind === 'more') return
      event.preventDefault()
      selected.value = [key]
      selectedNode.value = option
      treeMenu.value = { x: event.clientX, y: event.clientY }
    },
  }
}

/** Applies a chosen tree context entry through the same guarded operation dispatcher. */
function selectTreeAction(action: string) {
  treeMenu.value = undefined
  if (action === 'open' && selectedNode.value?.entryKind === 'file') void choose(selectedPath.value)
  else if (action === 'generated') {
    generated.value = !generated.value
    void tree.reset().catch(report)
  } else if (action === 'fold') expanded.value = []
  else void chooseOperation(action)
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
  historyNavigation.value = undefined
  historyTarget.value = { path: original ?? gitPath, oid, nonce: ++historyNonce }
  historyVisible.value = true
}

/** Opens read-only history for the selected changed path in the active repository. */
function showChangeHistory(path: string) {
  if (gitRepo.value === null) return
  historyNavigation.value = undefined
  historyTarget.value = { path, nonce: ++historyNonce }
  historyVisible.value = true
}

/** Opens one dedicated Git operation, optionally bound to an already selected commit. */
function openAdvanced(source?: string, pane: AdvancedPane = 'recovery', scopeTitle = '') {
  if (gitRepo.value === null) return
  git.notice.value = ''
  advancedScopeTitle.value = scopeTitle
  advancedSource.value = source
  advancedPane.value = pane
  advancedOpen.value = true
}

/** Opens one real unmerged path. The conflict modal owns its editable result buffer. */
function openConflict(path: string) {
  if (gitRepo.value === null) return
  advancedOpen.value = false
  conflictDirty.value = false
  conflictPath.value = path
}

/** Returns to the operation's conflict and recovery controls after closing the resolver. */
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
  closeDiff()
  filePreview.value = undefined
  openDiffTab({ path: revision.path ?? revision.oldPath ?? '', mode: 'index' }, revision)
}

/** Returns from any Diff or historical snapshot to the existing live editor tab. */
function closeDiff() {
  selectedDiff.value = undefined
  diffTarget.value = undefined
  revisionTarget.value = undefined
  reviewComparison.value = undefined
}

/** Toggles the current repository's dock visibility. Has no return value and keeps the history view state. */
function toggleHistory() {
  historyVisible.value = !historyVisible.value
}

/** Hides the dock and focuses its reopen control after the close button disappears. Has no return value. */
function closeHistory(): void {
  historyVisible.value = false
  workArea.value?.querySelector<HTMLElement>('[aria-label="Git 历史"]')?.focus({ preventScroll: true })
}

/** Captures a primary pointer drag and adjusts the history ratio without selecting editor text. Returns nothing. */
function resizeHistory(event: PointerEvent): void {
  const handle = event.currentTarget
  const area = workArea.value
  const dock = handle instanceof HTMLElement ? handle.parentElement : null
  if (event.button !== 0 || !event.isPrimary || !area || !dock || !(handle instanceof HTMLElement) || historyMaximized.value) return
  // Cancel the implicit mouse press and any native text selection while the pointer owns the grip.
  event.preventDefault()
  handle.focus({ preventScroll: true })
  handle.setPointerCapture(event.pointerId)
  const startY = event.clientY
  const height = area.getBoundingClientRect().height
  const startHeight = dock.getBoundingClientRect().height
  const controller = new AbortController()
  const { signal } = controller
  area.addEventListener('selectstart', selection => selection.preventDefault(), { capture: true, signal })
  handle.addEventListener('pointermove', move => {
    if (move.pointerId === event.pointerId) {
      historyRatio.value = Math.max(0.22, Math.min(0.65, (startHeight + startY - move.clientY) / height))
    }
  }, { signal })
  handle.addEventListener('lostpointercapture', () => controller.abort(), { once: true, signal })
}

/** Resizes the dock in keyboard steps and consumes only its own navigation keys. */
function resizeHistoryByKey(event: KeyboardEvent) {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
  event.preventDefault()
  historyRatio.value = Math.max(0.22, Math.min(0.65, historyRatio.value + (event.key === 'ArrowUp' ? 0.04 : -0.04)))
}

/** Shows index and working codes separately beside a virtual file-tree row. */
function treeSuffix({ option }: { option: Record<string, unknown> }) {
  if (typeof option.key !== 'string') return
  const mark = gitMarks.value.get(option.key)
  return mark ? h('span', { class: 'tree-git-mark', title: mark.title, 'aria-label': mark.title, 'data-git-layer': mark.layer }, mark.text) : undefined
}

/** Opens Git comparisons without changing any of the existing editor tabs. */
function showDiff(target: DiffTarget) {
  closeReview()
  filePreview.value = undefined
  openDiffTab(target)
  gitVisible.value = true
  search.value = false
  revealSidebar()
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
  if (!encoding && behavior.value.previewImages && /\.(png|jpe?g|webp)$/i.test(path)) {
    openPreview(path, 'image')
    return
  }
  filePreview.value = undefined
  const tab = await documents.open(path, undefined, true, encoding ?? behavior.value.defaultEncoding ?? undefined)
  if (tab && active.value === path) {
    focused.value = path
    rememberFile(path)
  }
  return tab
}

/** Expands cached ancestors, selects the current document and scrolls the virtual tree to it. */
async function locate(path: string) {
  try {
    search.value = false
    gitVisible.value = false
    closeReview()
    revealSidebar()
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

/** Shows a local confirmation with the requested message and labels. Resolves to the chosen action or null on dismissal. */
function requestConfirmation(message: string, kind: 'action' | 'settings'): Promise<boolean | null> {
  if (reply) return Promise.resolve(null)
  confirmText.value = message
  confirmKind.value = kind
  confirmDialog.value = true
  return new Promise(resolve => { reply = resolve })
}

/** Shows the supplied confirmation message. Resolves to true only when its action is approved. */
async function confirmAction(message: string): Promise<boolean> {
  return (await requestConfirmation(message, 'action')) === true
}

/** Asks about unsaved settings before closing settings or the window. Resolves to save, discard or dismissal. */
function confirmUnsavedSettings(exitWindow: boolean): Promise<boolean | null> {
  const destination = exitWindow ? '关闭窗口' : '关闭设置'
  return requestConfirmation(destination + '前要保存当前的设置修改吗？', 'settings')
}

/** Closes the active confirmation and delivers its answer to the waiting caller. Returns nothing. */
function resolveConfirm(answer: boolean | null) {
  confirmDialog.value = false
  const done = reply
  reply = undefined
  done?.(answer)
}

/** Closes the specified editor after confirming unsaved changes. Resolves when the request is handled. */
async function closeTab(tab: DocumentTab): Promise<void> {
  if (tab.saving) return
  if (tab.dirty && !(await confirmAction('放弃 ' + leaf(tab.path) + ' 的未保存修改？'))) return
  if (!tab.saving) removeDocumentTab(tab)
}

/** Removes an approved tab and restores workbench focus state. Has no return value. */
function removeDocumentTab(tab: DocumentTab): void {
  documents.remove(tab)
  if (focused.value === tab.path) focused.value = active.value
}

/** Opens a context menu at the pointer or on the tab bounds for a keyboard context request. Returns nothing. */
function showFileTabMenu(tab: DocumentTab, event: MouseEvent): void {
  if (!(event.currentTarget instanceof HTMLElement)) return
  const bounds = event.currentTarget.getBoundingClientRect()
  const atPointer = event.clientX !== 0 || event.clientY !== 0
  fileTabContext.value = { tab, x: atPointer ? event.clientX : bounds.left, y: atPointer ? event.clientY : bounds.bottom }
}

/** Returns the current group selected by a close action relative to the target tab. Reads tab order without changing it. */
function fileTabsToClose(action: FileTabAction, tab: DocumentTab): DocumentTab[] {
  const index = tabs.value.indexOf(tab)
  if (index < 0) return []
  switch (action) {
    case 'others': return tabs.value.filter(item => item !== tab)
    case 'all': return tabs.value
    case 'unmodified': return tabs.value.filter(item => !item.dirty)
    case 'left': return tabs.value.slice(0, index)
    case 'right': return tabs.value.slice(index + 1)
    default: return []
  }
}

/** Confirms the affected unsaved tabs as one group. Leaves a newly changed or saving tab open. */
async function closeFileTabs(group: DocumentTab[]): Promise<void> {
  const candidates = group.filter(item => !item.saving)
  const unsaved = new Set(candidates.filter(item => item.dirty))
  if (unsaved.size && !(await confirmAction('关闭 ' + candidates.length + ' 个标签页，并放弃其中 ' + unsaved.size + ' 个文件的未保存修改？'))) return
  for (const tab of candidates) {
    if (!tab.saving && (!tab.dirty || unsaved.has(tab))) removeDocumentTab(tab)
  }
}

/** Applies an action to the captured tab if it is still open. Resolves after any local action or confirmation. */
async function applyFileTabAction(action: FileTabAction): Promise<void> {
  const tab = fileTabContext.value?.tab
  fileTabContext.value = undefined
  if (!tab || !tabs.value.includes(tab)) return
  switch (action) {
    case 'close': await closeTab(tab); return
    case 'copy-relative':
    case 'copy-absolute': {
      const root = ws.snapshot?.root
      if (!root) return
      const windowsRoot = root.replaceAll('/', '\\').replace(/\\$/, '')
      const path = action === 'copy-relative' ? tab.path : windowsRoot + '\\' + tab.path.replaceAll('/', '\\')
      try { await navigator.clipboard.writeText(path) } catch (failure) { report(failure) }
      return
    }
    case 'locate': await locate(tab.path); return
    case 'history': await showFileHistory(tab.path); return
    case 'split-right': {
      const partner = tabs.value.find(item => item.path === active.value && item !== tab) ?? tabs.value.find(item => item !== tab)
      if (partner) {
        filePreview.value = undefined
        active.value = partner.path
        second.value = tab.path
        focused.value = tab.path
      }
      return
    }
    default: await closeFileTabs(fileTabsToClose(action, tab))
  }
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
  if (action === 'search') { closeReview(); searchScope.value = folder; search.value = true; return }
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
  reviewGeneration.value++
  previewGeneration.value++
  await refresh()
  await ws.refresh()
  await git.refresh()
}

/** Persists the latest bounded set of tab positions and layout without writing document content. */
function persist(propagateFailure = false) {
  if (!layoutReady) return lastPersist
  if (layoutTimer) clearTimeout(layoutTimer)
  const value = {
    appearance: appearance.value, sidebar: parseFloat(String(sideSize.value)) || 300,
    sidebarHidden: sidebarHidden.value, splitSize: Number(splitSize.value) || 0.5, second: second.value || null, active: active.value || null,
    gitRepo: gitRepo.value, themeId: themeId.value, bookmarks: bookmarks.value, recentFiles: recentFiles.value,
    historyOpen: historyVisible.value, historyRatio: historyRatio.value, historyFullWidth: historyFullWidth.value,
    historyFiltersShown: historyFiltersShown.value, professionalCommit: professionalCommit.value,
    tabs: tabs.value.map(tab => ({
      path: tab.path, anchor: tab.state.selection.main.anchor, head: tab.state.selection.main.head, scroll: tab.scroll,
    })), expanded: expanded.value.slice(0, 128),
  }
  const write = lastPersist.then(() => saveLayout(value))
  lastPersist = write.catch(report)
  return propagateFailure ? write : lastPersist
}

/** Serializes recovery snapshots for the current window. Resolves after storage and can propagate errors on close. */
function recoverable(propagateFailure = false): Promise<void> {
  if (!layoutReady) return lastRecovery
  if (recoveryTimer !== undefined) clearTimeout(recoveryTimer)
  recoveryTimer = undefined
  // Take the snapshot as each write starts so overlapping edits don't queue copies of old buffers.
  const write = lastRecovery.then(() => saveDrafts(tabs.value.filter(tab => tab.dirty).map(tab => ({
    path: tab.path, version: tab.recoveryVersion ?? tab.info.version, text: tab.state.doc.toString(),
    encoding: tab.info.encoding, bom: tab.info.bom, eol: tab.info.eol,
  }))))
  lastRecovery = write.catch(report)
  return propagateFailure ? write : lastRecovery
}

/** Pauses disk writes while another operation owns the file decision. Has no return value. */
function syncAutoSavePause(): void {
  documents.pauseAutoSave(!layoutReady || closing || !!git.action.value || preparingCommit.value || confirmDialog.value ||
    fileDialog.value || propertyDialog.value || !!conflictPath.value)
}

/** Initializes one workspace once its root is bound and restores the working layout. */
async function initialize() {
  let preferredGit: string | undefined
  let recoveredDrafts = false
  generated.value = behavior.value.showGenerated
  try { await tree.load() } catch (failure) { report(failure) }
  try {
    const layout = await loadLayout()
    appearance.value = layout.appearance
    themeId.value = layout.themeId ?? null
    bookmarks.value = layout.bookmarks ?? []
    recentFiles.value = layout.recentFiles ?? []
    preferredGit = layout.gitRepo ?? undefined
    sideSize.value = layout.sidebar + 'px'
    sidebarHidden.value = layout.sidebarHidden
    splitSize.value = layout.splitSize
    historyRatio.value = layout.historyRatio ?? 0.40
    historyFullWidth.value = layout.historyFullWidth ?? true
    historyFiltersShown.value = layout.historyFiltersShown ?? false
    professionalCommit.value = layout.professionalCommit ?? false
    historyVisible.value = layout.historyOpen ?? false
    for (const path of layout.expanded) {
      try { await tree.load(path); expanded.value.push(path) } catch { /* Stale folder. */ }
    }
    if (behavior.value.restoreTabs) {
      for (const position of layout.tabs) await documents.open(position.path, position, false)
    }
    const drafts = await recoverDrafts()
    recoveredDrafts = drafts.length > 0
    for (const draft of drafts) await documents.recover(draft)
    const restore = documents.find(layout.active ?? '') ?? tabs.value[0]
    active.value = restore?.path ?? ''
    if (layout.second !== active.value) second.value = documents.find(layout.second ?? '')?.path ?? ''
  } catch (failure) { report(failure) }
  layoutReady = true
  syncAutoSavePause()
  if (recoveredDrafts) void recoverable()
  void git.discover(preferredGit)
  try { await startWatcher() } catch (failure) { status.value = '文件监听不可用。聚焦窗口或手动刷新可核对磁盘。' + errorMessage(failure) }
}

/** Dispatches a keyboard-activatable window button through the CURRENT Tauri window. */
function captionAction(action: 'minimize' | 'maximize' | 'close') {
  const desktop = getCurrentWindow()
  const request = action === 'minimize' ? desktop.minimize()
    : action === 'maximize' ? desktop.toggleMaximize() : desktop.close()
  void request.catch(report)
}

/** Handles the native or project-menu close request. Resolves after closing the window or retaining it on cancellation or failure. */
async function closeWindow() {
  if (closing || confirmDialog.value) return
  closing = true
  syncAutoSavePause()
  try {
    if (settingsPanel.value && !(await settingsPanel.value.canClose(true))) return
    if (git.action.value && !(await confirmAction('关闭窗口将取消正在运行的 Git 任务。请重新打开仓库核对已发生的变更。'))) return
    if (git.action.value) git.cancel()
    if (conflictDirty.value && !(await confirmAction('关闭窗口并放弃当前未经保存的冲突解决草稿？'))) return
    if (!git.action.value && !preparingCommit.value) await documents.flushAutoSave()
    if (tabs.value.some(tab => tab.dirty)) {
      await recoverable(true)
      if (!(await confirmAction('有文件未能保存到磁盘。恢复草稿已保留，仍要关闭窗口吗？'))) return
    }
    await persist()
    await recoverable(true)
    await closeWorkspace()
  } catch (failure) { report(failure) }
  finally { closing = false; syncAutoSavePause() }
}

/** Handles project shortcuts independently of the active input component. */
function keyboard(event: KeyboardEvent) {
  if (event.key === 'Escape' && fileTabContext.value) {
    fileTabContext.value = undefined
    event.preventDefault()
    return
  }
  if (event.defaultPrevented || event.isComposing || settingsOpen.value || confirmDialog.value || quickSearchOpen.value ||
      advancedOpen.value || branchesOpen.value || remotesOpen.value || syncOperation.value || branchDialog.value || conflictPath.value || fileDialog.value || propertyDialog.value || compareDialog.value || blameDialog.value) return
  const key = event.key.toLowerCase()
  if (reviewVisible.value && sidebarShown.value && !settingsOpen.value && !confirmDialog.value &&
      event.altKey && !event.ctrlKey && !(event.target instanceof HTMLInputElement) && !(event.target instanceof HTMLTextAreaElement)) {
    if (key === 'arrowup' || key === 'arrowdown') { event.preventDefault(); reviewPanel.value?.step(key === 'arrowup' ? -1 : 1) }
    else if (key === 'enter') { event.preventDefault(); void reviewPanel.value?.mark() }
    return
  }
  if (!event.ctrlKey || event.altKey) return
  if (key === 's' && ws.snapshot) {
    event.preventDefault()
    if (!comparisonActive.value && !filePreview.value && current.value) void documents.save(current.value)
  } else if (key === 'o') { event.preventDefault(); void ws.pick() }
  else if (key === 'f' && !event.shiftKey && !ws.snapshot) { event.preventDefault(); recentSearch.value?.focus() }
  else if (key === 'r' && event.shiftKey && behavior.value.reviewShortcut && gitRepo.value !== null) {
    event.preventDefault()
    toggleReview()
  } else if (key === 'k' && !event.shiftKey && gitRepo.value !== null && !settingsOpen.value && !confirmDialog.value) {
    event.preventDefault()
    showCommitPanel(true)
  } else if (key === 'p' && ws.snapshot && !settingsOpen.value && !confirmDialog.value) {
    event.preventDefault()
    quickSearchOpen.value = true
  } else if (key === 'f' && event.shiftKey && ws.snapshot && !settingsOpen.value) {
    event.preventDefault()
    openSearch()
  } else if (ws.snapshot && !event.shiftKey && (key === 'pageup' || key === 'pagedown')) {
    event.preventDefault()
    stepTab(key === 'pageup' ? -1 : 1)
  } else if (key === 'w' && (comparisonActive.value || filePreview.value || current.value)) {
    event.preventDefault()
    closeVisibleSurface()
  }
}

/** Reconciles open files when focus returns after a missed notification. */
function focusedWindow() {
  if (layoutReady && Date.now() >= preventPollUntil) {
    preventPollUntil = Date.now() + 500
    void refresh()
    if (reviewVisible.value) reviewGeneration.value++
    git.schedule()
  }
}

watch(() => ws.snapshot?.root, root => { if (root) void initialize() })
watch(gitRepo, () => {
  closeDiff()
  diffTabs.value = []
  historyTarget.value = undefined
  historyNavigation.value = undefined
  branchDialog.value = undefined
  branchesOpen.value = false
  remotesOpen.value = false
  contextBranch.value = undefined
  syncOperation.value = undefined
  advancedOpen.value = false
  if (gitRepo.value === null) closeReview()
})
watch(() => [active.value, second.value], () => { blameDialog.value = false })
watch(gitVisible, shown => { if (shown) gitPanelOpened.value = true })
watch(reviewVisible, shown => { if (shown) reviewOpened.value = true })
watch(search, shown => { if (shown) searchOpened.value = true })
watch(historyVisible, value => {
  if (value) historyOpened.value = true
  else historyMaximized.value = false
})
watch(() => gitSnapshot.value?.head, () => { historyGeneration.value++ })
watch(() => git.refs.value?.branches.map(item => item.name + ':' + item.oid + ':' + (item.symbolic ?? '')).join('\n'), (next, previous) => {
  if (next !== previous) historyGeneration.value++
})
watch(git.notice, message => { if (message && message !== 'Git 操作完成' && !syncOperation.value && !gitVisible.value) status.value = message })
watch(() => gitSnapshot.value?.stamp, () => { if (reviewVisible.value) reviewGeneration.value++ })
watch(() => [appearance.value, sideSize.value, sidebarHidden.value, splitSize.value, active.value, second.value, gitRepo.value,
  themeId.value, historyVisible.value, historyRatio.value, historyFullWidth.value, historyFiltersShown.value, professionalCommit.value,
  bookmarks.value.join('\0'), recentFiles.value.join('\0'),
  expanded.value.join('\0'), tabs.value.map(tab => tab.path + ':' + tab.state.selection.main.anchor + ':' + tab.scroll).join('\0')], () => {
  if (!layoutReady) return
  if (layoutTimer) clearTimeout(layoutTimer)
  layoutTimer = setTimeout(() => { void persist() }, 500)
})
watch(() => [git.action.value, gitSnapshot.value?.stamp, preparingCommit.value, confirmDialog.value, fileDialog.value, propertyDialog.value, conflictPath.value,
  tabs.value.some(tab => tab.composing)], syncAutoSavePause)
watch(() => tabs.value.filter(tab => tab.dirty).flatMap(tab => [tab.path, tab.recoveryVersion ?? tab.info.version, tab.state.doc]), (drafts, previous) => {
  if (!layoutReady || closing || recoveryTimer !== undefined ||
    (drafts.length === previous.length && drafts.every((item, index) => item === previous[index]))) return
  // Keep a recovery deadline even during uninterrupted editing. Selection-only updates require no write.
  recoveryTimer = setTimeout(() => { void recoverable() }, 200)
})
onMounted(async () => {
  window.addEventListener('keydown', keyboard)
  window.addEventListener('focus', focusedWindow)
  window.addEventListener('resize', updateViewport)
  // The OS frame may remain in use if composition is unavailable on this desktop.
  void invoke<boolean>('workbench_frame').then(value => { integratedFrame.value = value }).catch(() => {})
  scheme.addEventListener('change', systemThemeChanged)
  try {
    subscriptions = await Promise.all([
      onFilesChanged(batch => {
        if (filePreview.value && (batch.rescan || batch.paths.includes(filePreview.value.path))) previewGeneration.value++
        reviewGeneration.value++
        void refresh(batch)
        git.schedule()
      }),
      getCurrentWindow().listen('workspace-git-changed', () => { historyGeneration.value++; reviewGeneration.value++; git.schedule() }),
      getCurrentWindow().listen('workbench-appearance-changed', () => { void reloadAppearance().catch(report) }),
      getCurrentWindow().onCloseRequested(event => { event.preventDefault(); void closeWindow() }),
    ])
  } catch (failure) { report(failure) }
  void loadRecent()
  void getVersion().then(value => { appVersion.value = value }).catch(report)
  await reloadAppearance().catch(report)
  await ws.refresh()
})
onBeforeUnmount(() => {
  documents.pauseAutoSave(true)
  if (layoutTimer) clearTimeout(layoutTimer)
  if (recoveryTimer) clearTimeout(recoveryTimer)
  subscriptions.forEach(unlisten => unlisten())
  window.removeEventListener('keydown', keyboard)
  window.removeEventListener('focus', focusedWindow)
  window.removeEventListener('resize', updateViewport)
  scheme.removeEventListener('change', systemThemeChanged)
})
</script>

<template>
  <NConfigProvider :theme="naive.theme" :theme-overrides="naive.overrides" inline-theme-disabled>
    <div class="workbench" :style="styles" :class="{ 'with-native-caption': integratedFrame }">
      <WallpaperLayer v-if="activeTheme.theme?.wallpaper?.enabled" :wallpaper="activeTheme.theme.wallpaper" @asset-error="status = $event" />
      <header class="toolbar" :style="regions.title" :data-tauri-drag-region="integratedFrame ? '' : undefined">
        <!-- The search field and actions never overlap the native caption hit-test area. -->
        <div class="toolbar-project" :data-tauri-drag-region="integratedFrame ? '' : undefined">
          <div class="app-brand" :data-tauri-drag-region="integratedFrame ? '' : undefined">
            <img class="caption-brand" :src="windowMark" width="26" height="26" alt="" />
          </div>
          <NDropdown v-if="ws.snapshot" trigger="click" :options="toolbarMenu" @select="selectToolbarEntry">
            <NButton quaternary size="small" class="project-picker" :title="ws.snapshot.root" aria-label="项目菜单">
              <span class="file-name">{{ workspaceName }}</span><NIcon :component="ChevronDown" />
            </NButton>
          </NDropdown>
          <!-- Keep all three repository actions within reach of the project picker. -->
          <div v-if="gitRepo !== null" class="toolbar-git" role="group" aria-label="Git 工具" :data-tauri-drag-region="integratedFrame ? '' : undefined">
            <NPopover v-model:show="branchesOpen" trigger="click" placement="bottom-start" :show-arrow="false">
              <template #trigger>
                <NButton size="small" secondary class="toolbar-branch" aria-label="选择分支" :aria-expanded="branchesOpen">
                  <NIcon :component="GitBranch" /><span class="toolbar-extra file-name">{{ gitSnapshot?.branch ?? '未处于分支' }}</span><NIcon :component="ChevronDown" />
                </NButton>
              </template>
              <GitBranches v-if="branchesOpen" v-model:opened="branchesOpen" :git="git" :dirty="!!dirtyPaths.length" @command="applyBranchCommand" />
            </NPopover>
            <NDropdown trigger="click" :options="syncMenu" @select="selectGitMenu">
              <NButton size="small" quaternary :title="syncTooltip" aria-label="同步" class="toolbar-sync">
                <NIcon :component="RefreshCw" /><span class="toolbar-extra">同步</span>
                <span v-if="gitSnapshot?.ahead" class="sync-count">↑{{ gitSnapshot.ahead }}</span>
                <span v-if="gitSnapshot?.behind" class="sync-count">↓{{ gitSnapshot.behind }}</span>
              </NButton>
            </NDropdown>
            <NDropdown trigger="click" :options="gitMenu" @select="selectGitMenu">
              <NButton size="small" quaternary aria-label="Git 菜单">Git<NIcon :component="ChevronDown" /></NButton>
            </NDropdown>
          </div>
        </div>
        <div v-if="ws.snapshot" class="toolbar-search" :data-tauri-drag-region="integratedFrame ? '' : undefined">
          <NButton size="small" secondary title="查找文件 (Ctrl+P)" aria-label="查找文件" @click="quickSearchOpen = true">
            <NIcon :component="Search" /><span>搜索文件</span><kbd>Ctrl+P</kbd>
          </NButton>
        </div>
        <div v-else class="caption-drag" :data-tauri-drag-region="integratedFrame ? '' : undefined" />
        <div class="toolbar-commands" :data-tauri-drag-region="integratedFrame ? '' : undefined">
          <NButton v-if="!ws.snapshot" quaternary size="small" title="打开文件夹" aria-label="打开文件夹" :disabled="ws.loading" :loading="ws.picking" @click="ws.pick()">
            <NIcon :component="FolderOpen" />
          </NButton>
          <NButton quaternary size="small" :title="!ws.snapshot && settingsPending ? pendingSettingsLabel : '工作台设置'"
            :aria-label="ws.snapshot ? '顶栏设置' : '工作台设置'"
            :aria-description="!ws.snapshot && settingsPending ? pendingSettingsLabel : undefined" @click="openSettings()">
            <NIcon :component="Settings" />
            <span v-if="!ws.snapshot && settingsPending" class="settings-pending-dot" aria-hidden="true" />
          </NButton>
        </div>
        <!-- Glyphs are part of the toolbar surface. Windows still handles the caption hit tests and actions. -->
        <div v-if="integratedFrame" class="caption-controls" role="group" aria-label="窗口控制">
          <NButton quaternary aria-label="最小化窗口" @click="captionAction('minimize')"><NIcon :component="Minus" /></NButton>
          <NButton quaternary aria-label="最大化或还原窗口" @click="captionAction('maximize')"><NIcon :component="Square" /></NButton>
          <NButton quaternary aria-label="关闭窗口" @click="captionAction('close')"><NIcon :component="X" /></NButton>
        </div>
      </header>

      <NAlert v-if="ws.error || error || status" type="warning" closable class="notice"
        @close="status = ''; error = ''; ws.error = ''">{{ error || status || ws.error }}</NAlert>

      <main v-if="ws.snapshot" ref="workArea" class="main" :style="historyDockStyle"
        :class="{ 'history-expanded': historyDockShown, 'history-maximized': historyDockShown && historyMaximized,
          'sidebar-beside-history': historyDockShown && sidebarShown && !historyFullWidth && !overlaySidebar && !historyMaximized }">
        <!-- The rail switches a single side pane without taking focus from the editor or the history dock. -->
        <nav class="workbench-rail" :style="regions.tools" aria-label="工作区工具">
          <NButton quaternary class="rail-button" aria-label="项目文件" :aria-pressed="sidebarShown && !search && !gitVisible && !reviewVisible" @click="switchTool('files')">
            <NIcon :component="Folder" /><span>项目</span>
          </NButton>
          <NButton v-if="gitRepo !== null" quaternary class="rail-button" aria-label="Git 变更" :aria-pressed="sidebarShown && (gitVisible || reviewVisible)" @click="switchTool('changes')">
            <NIcon :component="GitBranch" /><span>变更</span>
          </NButton>
          <NButton quaternary class="rail-button" aria-label="搜索项目面板" :aria-pressed="sidebarShown && search" @click="switchTool('search')">
            <NIcon :component="Search" /><span>搜索</span>
          </NButton>
          <NButton v-if="gitRepo !== null" quaternary class="rail-button" aria-label="Git 历史" :aria-pressed="historyVisible" @click="toggleHistory">
            <NIcon :component="History" /><span>历史</span>
          </NButton>
          <!-- The dot mirrors the draft in the minimized settings session. -->
          <NButton quaternary class="rail-button rail-settings" :title="settingsPending ? pendingSettingsLabel : '工作台设置'" aria-label="工作台设置"
            :aria-description="settingsPending ? pendingSettingsLabel : undefined" @click="openSettings()">
            <NIcon :component="Settings" /><span>设置</span>
            <span v-if="settingsPending" class="settings-pending-dot" aria-hidden="true" />
          </NButton>
        </nav>
        <NSplit class="workbench-split" :class="{ 'sidebar-overlay': overlaySidebar, 'sidebar-collapsed': !sidebarShown }"
          :size="sidebarShown ? shownSidebarSize : '0px'" :disabled="!sidebarShown || compactSidebar" min="160px" max="460px"
          :style="regions.divider" :resize-trigger-size="1" @update:size="(value: string | number) => { if (!compactSidebar) sideSize = value }">
          <template #1>
            <GitReview v-if="reviewOpened" v-show="sidebarShown && reviewVisible" :opened="sidebarShown && reviewVisible" ref="reviewPanel" :style="regions.git" :git="git"
              :generation="reviewGeneration" :dirty="dirtyPaths" :confirm="confirmAction" :path-for="projectGitPath" :mark-in-diff="!!reviewComparison"
              @diff="showReviewDiff" @reset-diff="reviewComparison = undefined" @close="closeReview" />
            <SearchPanel v-if="searchOpened" v-show="sidebarShown && search && !reviewVisible" :opened="sidebarShown && search && !reviewVisible"
              :style="regions.files" :directory="searchScope"
              :default-glob="behavior.searchGlob" @result="showHit" />
            <GitPanel v-if="gitPanelOpened" v-model:professional="professionalCommit" v-show="sidebarShown && gitVisible && !reviewVisible && !search" :style="regions.git" :git="git" :dirty="dirtyPaths" :path-for="projectGitPath"
              :confirm="confirmAction" @diff="showDiff" @open="choose" @advanced="openAdvanced()" @conflict="openConflict" @history="showChangeHistory"
              @review="toggleReview" @preparing-commit="preparingCommit = $event" />
            <aside v-show="sidebarShown && !reviewVisible && !search && !gitVisible" class="files" :style="regions.files" aria-label="项目文件">
              <div class="file-controls panel-heading">
                <h2>项目文件</h2>
                <NButton quaternary size="tiny" :disabled="!current" title="定位当前文件" aria-label="定位当前文件" @click="current && locate(current.path)"><NIcon :component="LocateFixed" /></NButton>
                <NButton quaternary size="tiny" title="刷新文件树" aria-label="刷新文件树" @click="refreshAll"><NIcon :component="RefreshCw" /></NButton>
                <NDropdown v-if="navigation.length" :options="navigation" trigger="click" @select="key => choose(String(key).split(':').slice(1).join(':'))">
                  <NButton quaternary size="tiny" title="书签与最近文件" aria-label="书签与最近文件"><NIcon :component="BookOpen" /></NButton>
                </NDropdown>
                <NDropdown :options="[{ label: '折叠目录', key: 'fold' }, { label: generated ? '隐藏生成目录' : '显示生成目录', key: 'generated' }, ...controls]"
                  trigger="click" @select="selectTreeAction">
                  <NButton quaternary size="tiny" aria-label="文件操作">⋯</NButton>
                </NDropdown>
              </div>
              <NInput v-model:value="filter" placeholder="筛选已加载文件" size="small" aria-label="筛选文件">
                <template #prefix><NIcon :component="Search" /></template>
              </NInput>
              <div class="project-tree-heading" :title="ws.snapshot.root">
                <NIcon :component="FolderOpen" /><strong class="file-name">{{ workspaceName }}</strong>
              </div>
              <NDropdown :show="!!treeMenu" :x="treeMenu?.x" :y="treeMenu?.y" trigger="manual"
                :options="[{ label: '打开文件', key: 'open', disabled: selectedNode?.entryKind !== 'file' }, ...controls]"
                @clickoutside="treeMenu = undefined" @select="selectTreeAction" />
              <!-- Both the row and its arrow expand directories. Skip expand animations so a newly visible child is immediately clickable. -->
              <NTree ref="treeView" :node-props="treeNodeProps" block-line expand-on-click virtual-scroll :animated="false" :data="nodes" :pattern="filter" :render-prefix="treePrefix" :render-suffix="treeSuffix"
                :expanded-keys="expanded" :selected-keys="selected" :on-load="expandTree"
                @update:expanded-keys="(keys: Array<string | number>) => expanded = keys.map(String)"
                @update:selected-keys="selectTree" class="project-tree" :indent="17" />
              <p v-if="treeLimited" class="side-note">目录达到枚举上限</p>
            </aside>
          </template>

          <template #2>
            <div class="central-stack">
            <!-- Editing and comparisons share a track while retaining independent active tabs. -->
            <div v-if="comparisonActive || tabs.length" class="central-tab-strip" :style="regions.tabs">
              <div class="tab-scroll-shell">
              <!-- The overlay scrollbar mirrors the real strip and does not consume tab height. -->
              <div v-if="tabHasOverflow" ref="tabScrollbar" class="tab-scrollbar" aria-hidden="true">
                <div :style="{ width: tabScrollWidth + 'px' }" />
              </div>
              <div ref="tabTrack" class="document-bar tab-bar" data-wheel-horizontal :aria-label="comparisonActive ? '比较标签' : '打开的标签'" @scroll="syncTabScrollbar">
                <template v-if="comparisonActive">
                  <NButton quaternary size="small" class="tab-return" @click="closeDiff">
                    <template #icon><NIcon :component="FileCode" /></template>编辑器
                  </NButton>
                  <div v-if="reviewComparison" class="editor-tab active">
                    <span class="review-tab-caption" :title="reviewComparison.path">
                      <NIcon :component="FileDiff" />{{ leaf(reviewComparison.path) }}
                    </span>
                    <NButton quaternary size="tiny" aria-label="关闭审阅比较" title="关闭审阅比较 (Ctrl+W)" @click="reviewComparison = undefined">
                      <NIcon :component="X" />
                    </NButton>
                  </div>
                  <div v-for="tab in diffTabs" :key="tab.key" class="editor-tab diff-tab" :class="{ active: !reviewComparison && selectedDiff?.key === tab.key }">
                    <NButton size="small" quaternary :title="tab.target.path" :aria-current="!reviewComparison && selectedDiff?.key === tab.key ? 'page' : undefined" @click="activateDiff(tab)">
                      <template #icon><NIcon :component="FileDiff" /></template>
                      <span class="file-name">{{ leaf(tab.target.path) }} · {{ diffTabContext(tab) }}</span>
                    </NButton>
                    <NButton size="tiny" quaternary :aria-label="'关闭比较 ' + leaf(tab.target.path)" :title="'关闭比较 ' + leaf(tab.target.path)" @click="removeDiffTab(tab)">
                      <NIcon :component="X" />
                    </NButton>
                  </div>
                </template>
                <div v-for="tab in comparisonActive ? [] : tabs" :key="tab.path" class="editor-tab" :class="{ active: active === tab.path }"
                  @contextmenu.prevent="showFileTabMenu(tab, $event)">
                  <NButton quaternary size="small" :title="tab.path" :aria-current="active === tab.path ? 'page' : undefined" @click="choose(tab.path)">
                    <template #icon><FileTypeIcon :path="tab.path" /></template>
                    <span class="file-name">{{ leaf(tab.path) }}</span>
                    <span v-if="tab.dirty" class="unsaved-dot" aria-label="未保存">●</span>
                    <span v-if="tab.external" aria-label="磁盘内容已变更">⚠</span>
                  </NButton>
                  <NButton quaternary size="tiny" :aria-label="'关闭 ' + leaf(tab.path)" :title="'关闭 ' + leaf(tab.path)" @click="closeTab(tab)">
                    <NIcon :component="X" />
                  </NButton>
                </div>
              </div>
              </div>
              <NDropdown v-if="tabMenu.length" :options="tabMenu" trigger="click" @select="selectTab">
                <NButton quaternary class="tab-overflow" aria-label="所有打开的标签" title="所有打开的标签 (Ctrl+PageUp / Ctrl+PageDown)"><NIcon :component="ChevronDown" /></NButton>
              </NDropdown>
            </div>
            <GitDiff v-if="reviewComparison" :git="git" :target="{ path: reviewComparison.path, mode: 'working' }"
              :fixed="reviewComparison.data" :dirty="dirtyPaths" :path-for="projectGitPath" :confirm="confirmAction"
              @close="reviewComparison = undefined">
              <template v-if="reviewPanel" #review-actions>
                <span class="review-progress">{{ reviewPanel.reviewProgress }} 已审阅</span>
                <progress v-if="reviewPanel.reviewTotal" class="review-progress-meter" :value="reviewPanel.reviewedCount"
                  :max="reviewPanel.reviewTotal" aria-label="审阅进度" />
                <NButton size="tiny" quaternary @click="reviewPanel?.step(-1)">上一文件</NButton>
                <NButton size="tiny" quaternary @click="reviewPanel?.step(1)">下一文件</NButton>
                <NButton size="tiny" type="primary" class="review-mark-button" :disabled="!reviewPanel.canMark" @click="reviewPanel?.mark()">标记已审阅</NButton>
              </template>
            </GitDiff>
            <GitDiff v-else-if="diffTarget && selectedDiff" :key="selectedDiff.key" :git="git" :target="diffTarget" :revision="revisionTarget"
              :saved-view="selectedDiff.view" :view-key="selectedDiff.key" :dirty="dirtyPaths" :path-for="projectGitPath" :confirm="confirmAction"
              @retain="retainDiff" @close="removeDiffTab(selectedDiff)" @open="choose" @step="stepDiff" />
            <section v-else class="document" :class="{ 'document-wallpaper': activeTheme.theme?.editorWallpaper?.enabled }"
              :style="regions.editor" aria-label="文档编辑器">
              <WallpaperLayer v-if="activeTheme.theme?.editorWallpaper?.enabled" :wallpaper="activeTheme.theme.editorWallpaper" @asset-error="status = $event" />
              <!-- Keep frequently used editor actions beside the scrollable breadcrumb. -->
              <div v-if="current && !filePreview" class="editor-command-bar" :style="regions.tools">
                <nav class="editor-crumbs" aria-label="当前文件路径">
                  <NIcon :component="Folder" />
                  <template v-for="(part, index) in current.path.split('/')" :key="index">
                    <span v-if="index" class="crumb-separator" aria-hidden="true">/</span>
                    <NButton v-if="index < current.path.split('/').length - 1" text size="tiny" :title="part"
                      @click="locate(current.path.split('/').slice(0, index + 1).join('/'))">{{ part }}</NButton>
                    <span v-else class="file-name" :title="current.path">{{ part }}</span>
                  </template>
                </nav>
                <div class="editor-command-actions">
                  <span v-if="current.dirty || current.saving" class="side-note editor-save-status" aria-live="polite">
                    {{ current.saving ? '正在保存' : current.external || current.saveProblem ? '有未保存的修改' : '等待自动保存' }}
                  </span>
                  <NButton quaternary size="tiny" title="在当前文件中查找 (Ctrl+F)" aria-label="查找" @click="fileSearchNonce++">
                    <NIcon :component="Search" />
                  </NButton>
                  <NButton quaternary size="tiny" :disabled="tabs.length < 2" :aria-label="second ? '关闭分屏' : '分屏'" :title="second ? '关闭分屏' : '分屏'" @click="toggleSplit">
                    <NIcon :component="Columns2" />
                  </NButton>
                  <NDropdown trigger="click" :options="editorActions" @select="selectEditorAction">
                    <NButton quaternary size="tiny" aria-label="更多编辑器操作">⋯</NButton>
                  </NDropdown>
                  <!-- Keep the current attribution directly reachable when available. -->
                  <NPopover v-if="tooltipBlame" trigger="hover" @update:show="show => show && blameHover()">
                    <template #trigger>
                      <NButton size="tiny" quaternary :aria-label="'定位提交 ' + tooltipBlame.entry.oid"
                        @click="showFileHistory(undefined, tooltipBlame.entry.oid, tooltipBlame.entry.path)">
                        第 {{ tooltipBlame.line }} 行提交
                      </NButton>
                    </template>
                    <pre class="blame-tooltip">{{ tooltipBlame.title }}</pre>
                  </NPopover>

                  <BlLoading v-if="loading" size="small" aria-label="正在读取文件" />
                </div>
              </div>
              <ProjectPreview v-if="filePreview" :path="filePreview.path" :kind="filePreview.kind"
                :source="markdownSource" :generation="previewGeneration" @close="filePreview = undefined" />
              <NAlert v-if="!filePreview && current?.external" type="warning" class="notice">
                {{ current.external === 'deleted' ? '磁盘文件已删除，当前缓冲仍保留。' : '磁盘内容已修改。' }}
                <div class="actions">
                  <NButton size="tiny" @click="reloadCurrent">重载磁盘内容</NButton>
                  <NButton v-if="current.external === 'changed'" size="tiny" @click="compareCurrent">比较</NButton>
                  <NButton v-if="current.external === 'changed'" size="tiny" @click="overwrite">确认覆盖</NButton>
                </div>
              </NAlert>
              <NAlert v-if="!filePreview && current?.saveProblem && !current.external" type="warning" class="notice">
                自动保存失败。{{ current.saveProblem }}
                <NButton size="tiny" @click="openProperties">文件编码和换行</NButton>
              </NAlert>
              <!-- Offer the editor's real file and project-search shortcuts before a document is opened. -->
              <div v-if="!primary && !filePreview" class="editor-empty" aria-label="快速导航">
                <div class="editor-empty-actions">
                  <NButton quaternary size="small" @click="quickSearchOpen = true">
                    <NIcon :component="FileCode" /><span>查找文件</span><kbd>Ctrl+P</kbd>
                  </NButton>
                  <NButton quaternary size="small" @click="openSearch()">
                    <NIcon :component="Search" /><span>在项目中搜索</span><kbd>Ctrl+Shift+F</kbd>
                  </NButton>
                </div>
              </div>
              <div v-if="primary" v-show="!filePreview" class="editors">
                <NSplit v-if="secondary" :size="splitSize" :min="0.2" :max="0.8" @update:size="value => splitSize = value">
                  <template #1><EditorPane :tab="primary" :jump="jump" :search-request="current === primary ? fileSearchNonce : undefined" :blame="current === primary && blameMode === 'line' ? attribution : undefined"
                    @blame="oid => showFileHistory(undefined, oid, attribution?.entry.path)" @update="documents.update"
                    @focus="tab => focused = tab.path" @save="documents.save" /></template>
                  <template #2><EditorPane :tab="secondary" :jump="jump" :search-request="current === secondary ? fileSearchNonce : undefined" :blame="current === secondary && blameMode === 'line' ? attribution : undefined"
                    @blame="oid => showFileHistory(undefined, oid, attribution?.entry.path)" @update="documents.update"
                    @focus="tab => focused = tab.path" @save="documents.save" /></template>
                </NSplit>
                <EditorPane v-else :tab="primary" :jump="jump" :blame="blameMode === 'line' ? attribution : undefined"
                  @blame="oid => showFileHistory(undefined, oid, attribution?.entry.path)" @update="documents.update"
                  @focus="tab => focused = tab.path" @save="documents.save" />
              </div>
            </section>
            </div>
          </template>
        </NSplit>
        <BlameDialog v-if="blameDialog && blameDocument && current" :document="blameDocument" :text="current.state.doc.toString()"
          :generation="historyGeneration" @close="blameDialog = false" @select="(oid, original) => showFileHistory(undefined, oid, original)" />
        <!-- Keep query and selection state when hidden, and give the entire bottom row back to the editor. -->
        <section v-if="gitRepo !== null && historyOpened" v-show="historyDockShown" class="history-dock" :style="regions.history" aria-label="版本历史工具区">
          <div v-if="!historyMaximized" class="history-resizer" tabindex="0" role="separator" aria-label="调整历史高度"
            aria-orientation="horizontal" :aria-valuenow="Math.round(historyRatio * 100)" :aria-valuemin="22" :aria-valuemax="65"
            @pointerdown="resizeHistory" @keydown="resizeHistoryByKey" />
          <GitHistory v-model:filters-shown="historyFiltersShown"
            :opened="historyVisible" :repo="gitRepo" :repository-root="gitChosen?.root" :remotes="git.refs.value?.remotes" :branch="gitSnapshot?.branch" :target="historyTarget"
            :generation="historyGeneration" :palette-version="JSON.stringify(styles)" :details-style="regions.details"
            :navigation="historyNavigation" @ref-menu="showBranchContext"
            @close="closeHistory" @diff="showRevision" @back="closeDiff" @manage="openAdvanced">
            <template #heading>
              <NButton quaternary size="small" class="history-title" :aria-expanded="historyVisible" @click="toggleHistory">
                <template #icon><NIcon :component="History" /></template>版本历史
              </NButton>
            </template>
            <template #window-actions>
              <NButton quaternary size="tiny" :aria-pressed="historyFullWidth" @click="historyFullWidth = !historyFullWidth">横跨工作区</NButton>
              <NButton quaternary size="tiny" :aria-pressed="historyMaximized" @click="historyMaximized = !historyMaximized">{{ historyMaximized ? '还原' : '最大化' }}</NButton>
            </template>
          </GitHistory>
        </section>
      </main>

      <main v-else class="launcher welcome" @keydown="recentKey">
        <!-- The background artwork is tinted separately from the welcome controls. -->
        <section class="welcome-brand" :class="{ 'welcome-brand-dark': activeTheme.dark }">
          <div class="welcome-product">
            <h1>轻量级个人代码工作台</h1>
            <span v-if="appVersion" class="welcome-version">v{{ appVersion }}</span>
          </div>
          <NButton type="primary" class="welcome-open" :loading="ws.picking" :disabled="ws.loading" @click="ws.pick()">
            <NIcon :component="FolderOpen" /><strong>打开本地项目</strong><kbd>Ctrl+O</kbd>
          </NButton>
          <div class="welcome-settings">
            <NButton quaternary :title="settingsPending ? pendingSettingsLabel : undefined"
              :aria-description="settingsPending ? pendingSettingsLabel : undefined" @click="openSettings('behavior')">
              <template #icon><NIcon :component="Settings" /></template>应用设置
              <span v-if="settingsPending" class="settings-pending-dot" aria-hidden="true" />
            </NButton>
            <NButton quaternary @click="openSettings()"><template #icon><NIcon :component="Paintbrush" /></template>外观与主题</NButton>
          </div>
        </section>
        <section class="welcome-projects" aria-label="最近项目">
          <div class="welcome-list-heading">
            <h2>最近项目 <span>{{ filteredRecent.length }}</span></h2>
            <!-- Set the component's own height so the native input, placeholder, and icons share the same center. -->
            <NInput ref="recentSearch" v-model:value="recentFilter" size="medium" :theme-overrides="{ heightMedium: '42px' }"
              placeholder="搜索项目（名称或路径）" aria-label="搜索最近项目" clearable>
              <template #prefix><NIcon :component="Search" /></template>
            </NInput>
          </div>
          <BlLoading v-if="ws.loading" size="small" />
          <div v-else-if="filteredRecent.length" class="welcome-rows">
            <div v-for="item in filteredRecent" :key="item.root" class="welcome-row"
              :data-recent="selectedRecent?.root === item.root ? 'active' : undefined"
              @contextmenu.prevent="showRecentMenu($event, item.root)">
              <NButton text class="welcome-project" :title="item.root" :aria-pressed="selectedRecent?.root === item.root"
                :tabindex="selectedRecent?.root === item.root ? 0 : -1"
                @focus="selectedRecentRoot = item.root" @click="selectedRecentRoot = item.root" @dblclick="recentAction(item.root)"
                @keydown.enter.stop.prevent="recentAction(item.root)">
                <span class="welcome-project-mark" :data-tone="projectMonogram(item.root).tone" aria-hidden="true">{{ projectMonogram(item.root).text }}</span>
                <span class="welcome-project-label">
                  <strong>{{ leaf(item.root.replaceAll('\\', '/')) }}</strong>
                  <span class="file-name">{{ item.root }}</span>
                </span>
              </NButton>
              <span v-if="invalidRecent.has(item.root)" class="dirty">路径不可用</span>
              <span v-else class="welcome-branch file-name" :title="item.branch ?? undefined">
                <template v-if="item.branch"><NIcon :component="GitBranch" /> {{ item.branch }}</template>
              </span>
              <time v-if="item.openedAt" :datetime="new Date(item.openedAt * 1000).toISOString()"
                :title="new Date(item.openedAt * 1000).toLocaleString('zh-CN')">{{ recentTime(item.openedAt) }}</time>
              <NDropdown trigger="click" :options="[{ label: item.pinned ? '取消置顶' : '置顶', key: 'pin' },
                { label: '重新定位', key: 'locate' }, { label: '移除记录', key: 'remove' }]" @select="action => recentMenu(item, action)">
                <NButton quaternary size="small" aria-haspopup="menu" :aria-label="item.pinned ? '已置顶项目操作' : '最近项目操作'"><NIcon v-if="item.pinned" :component="Pin" /> <span>⋯</span></NButton>
              </NDropdown>
            </div>
          </div>
          <p v-else class="side-note">{{ recentFilter ? '没有匹配的项目。' : '尚未打开项目。' }}</p>
          <div class="welcome-shortcuts"><span><kbd>Ctrl+F</kbd> 搜索项目</span><span><kbd>↑ ↓</kbd> 选择项目</span><span><kbd>Enter</kbd> 打开</span></div>
        </section>
      </main>

      <footer v-if="ws.snapshot" class="status" :style="regions.status" aria-label="工作区状态">
        <span class="status-project" :title="ws.snapshot.root"><NIcon :component="Folder" /> {{ workspaceName }}</span>
        <span v-if="gitCounts" class="status-changes" :title="gitChosen?.root">
          <span>变更</span>
          <template v-if="professionalCommit">
            <span data-state="index">已暂存 {{ gitCounts.staged }}</span>
            <span data-state="working">未暂存 {{ gitCounts.unstaged }}</span>
          </template>
          <span v-else data-state="working">{{ gitCounts.tracked }} 个变更文件</span>
          <span data-state="untracked">{{ gitCounts.untracked }} 个新文件</span>
          <span v-if="gitCounts.conflicts" data-state="conflict">冲突 {{ gitCounts.conflicts }}</span>
        </span>
        <span v-else-if="ws.snapshot.git.kind === 'repository'" :title="ws.snapshot.git.root">
          已暂存 {{ ws.snapshot.git.staged }} · 未暂存 {{ ws.snapshot.git.unstaged }} · 未跟踪 {{ ws.snapshot.git.untracked }}
        </span>
        <span v-else-if="ws.snapshot.git.kind === 'pending'">正在检测 Git</span>
        <span v-else-if="ws.snapshot.git.kind === 'ordinaryDirectory'">普通目录</span>
        <span v-else-if="ws.snapshot.git.kind === 'unavailable'" title="安装 Git for Windows 并加入 PATH 后重开工作台">Git 不可用</span>
        <span v-else :title="ws.snapshot.git.reason">Git 状态读取失败</span>
        <span v-if="current?.info.preview" class="dirty">大文件 · 只读预览</span>
        <span v-else-if="current?.info.readOnly" class="dirty">只读</span>
        <span v-if="current" class="editor-position">
          行 {{ currentLine }}，列 {{ current.state.selection.main.head - current.state.doc.line(currentLine).from + 1 }}
          <template v-if="!current.state.selection.main.empty"> · 已选 {{ current.state.selection.main.to - current.state.selection.main.from }}</template>
        </span>
        <NButton v-if="current" quaternary size="tiny" class="encoding" @click="openProperties">
          {{ current.info.encoding }}{{ current.info.guessed ? '（推测）' : '' }}
          {{ current.info.bom ? ' · BOM' : '' }} · {{ current.info.eol }}
        </NButton>
        <span v-if="gitSnapshot?.branch" class="status-branch" :title="gitSnapshot.branch"><NIcon :component="GitBranch" /> {{ gitSnapshot.branch }}</span>
      </footer>

      <!-- Reuse the application menu component and its themed surface for pointer and keyboard access. -->
      <NDropdown trigger="manual" :options="fileTabOptions" :show="!!fileTabContext" :x="fileTabContext?.x" :y="fileTabContext?.y"
        @clickoutside="fileTabContext = undefined" @select="applyFileTabAction" />
      <QuickSearch v-if="quickSearchOpen" :recent="recentFiles" :style="[styles, regions.overlay]" @close="quickSearchOpen = false" @open="openQuickResult" />
      <!-- Keep the draft mounted while hidden. Only a saved project override sets the initial scope. -->
      <AppearanceSettings v-if="settingsSession" v-model:visible="settingsOpen" ref="settingsPanel" :initial-section="settingsSection"
        :view="appearanceView" :current="selectedTheme" :system-dark="systemDark" :has-project="!!ws.snapshot"
        :initial-scope="ws.snapshot && themeId !== null ? 'project' : 'global'"
        :project-file="selectedNode?.entryKind === 'file' ? selectedPath : current?.path" :confirm="confirmAction"
        :confirm-unsaved="confirmUnsavedSettings" :style="[styles, regions.overlay]" :apply="applySettings"
        @preview="previewTheme" @close="closeSettings" />
      <GitSync v-if="syncOperation && gitRepo !== null" :style="[styles, regions.overlay]" :mode="syncOperation"
        :git="git" :dirty="!!dirtyPaths.length" :confirm="confirmAction" @close="syncOperation = undefined"
        @settings="openRemotes"
        @history="showHistoryRange" @merge="syncOperation = undefined; openAdvanced(undefined, 'merge')" />
      <GitRemotes v-if="remotesOpen && gitRepo !== null" :style="[styles, regions.overlay]"
        :git="git" :confirm="confirmAction" @close="remotesOpen = false" />
      <NDropdown trigger="manual" :options="branchMenu" :show="!!contextBranch" :x="contextBranch?.x" :y="contextBranch?.y"
        @clickoutside="contextBranch = undefined" @select="selectBranchContext" />
      <NModal :show="!!branchDialog" preset="card" class="git-task-dialog" :mask-closable="false"
        :title="branchDialog?.operation === 'rename' ? '重命名分支' : branchDialog?.operation === 'track' ? '建立本地分支并切换' : '新建分支'"
        @update:show="value => { if (!value && !git.action.value) branchDialog = undefined }">
        <div class="advanced-group">
          <span class="side-note">{{ gitChosen?.root }} · {{ branchDialog?.branch?.name ?? gitSnapshot?.branch }}</span>
          <NInput v-model:value="branchInput" placeholder="本地分支名称" aria-label="本地分支名称" @keydown.enter="applyBranchName" />
          <NAlert v-if="git.notice.value" type="info">{{ git.notice.value }}</NAlert>
        </div>
        <template #footer>
          <div class="git-task-actions">
            <NButton size="small" :disabled="!!git.action.value" @click="branchDialog = undefined">取消</NButton>
            <NButton size="small" type="primary" :disabled="!branchInput.trim() || !branchWritable" @click="applyBranchName">确认分支操作</NButton>
          </div>
        </template>
      </NModal>
      <GitAdvanced v-if="advancedOpen && gitRepo !== null" :style="[styles, regions.overlay]" :git="git" :dirty="dirtyPaths" :source="advancedSource" :pane="advancedPane" :scope-title="advancedScopeTitle"
        :generation="historyGeneration" :confirm="confirmAction" @close="advancedOpen = false"
        @diff="openStashDiff" @conflict="openConflict" />
      <GitConflict v-if="conflictPath && gitRepo !== null" :style="[styles, regions.overlay]" :git="git" :path="conflictPath" :dirty="dirtyPaths"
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
      <!-- Closing or escaping the confirmation cancels both the settings decision and the requested exit. -->
      <NModal :show="confirmDialog" preset="dialog" :title="confirmKind === 'settings' ? '有未保存的设置' : '确认操作'" :content="confirmText"
        :positive-text="confirmKind === 'settings' ? '保存' : '确认'" :negative-text="confirmKind === 'settings' ? '丢弃' : '取消'"
        :mask-closable="confirmKind !== 'settings'" @positive-click="resolveConfirm(true)" @negative-click="resolveConfirm(false)"
        @close="resolveConfirm(null)" @mask-click="confirmKind !== 'settings' && resolveConfirm(null)" @esc="resolveConfirm(null)" />
    </div>
  </NConfigProvider>
</template>
