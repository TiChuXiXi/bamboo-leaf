// Expose typed project-scoped Tauri commands and the window event subscription.
import { Channel, invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'

export type GitStatus =
  | { kind: 'pending' }
  | { kind: 'unavailable' }
  | { kind: 'ordinaryDirectory' }
  | { kind: 'failed'; reason: string }
  | { kind: 'repository'; root: string; staged: number; unstaged: number; untracked: number }

export interface WorkspaceSnapshot {
  root: string
  files: string[]
  listingLimited: boolean
  git: GitStatus
  ripgrep: string | null
}

export interface DocumentInfo {
  text: string
  version: string
  encoding: string
  bom: boolean
  eol: string
  guessed: boolean
  readOnly: boolean
  preview: boolean
}

export interface Draft {
  path: string
  version: string
  text: string
  encoding: string
  bom: boolean
  eol: string
}

export interface TreeEntry { name: string; kind: 'directory' | 'file' | 'link' }
export interface TreePage { entries: TreeEntry[]; more: boolean; limited: boolean }
export interface FileChanges { paths: string[]; rescan: boolean }
export interface TabPosition { path: string; anchor: number; head: number; scroll: number }
export interface Layout {
  appearance: 'light' | 'dark' | 'warm'
  sidebar: number
  sidebarHidden: boolean
  splitSize: number
  gitRepo?: string | null
  /** Optional history preferences preserve layouts written before the dock was added. */
  historyOpen?: boolean
  historyRatio?: number
  historyFullWidth?: boolean
  historyFiltersShown?: boolean
  professionalCommit?: boolean
  // Optional appearance and navigation data preserve compatibility with earlier layouts.
  themeId?: string | null
  bookmarks?: string[]
  recentFiles?: string[]
  second: string | null
  active: string | null
  tabs: TabPosition[]
  expanded: string[]
}

export interface SaveInput {
  name: string
  version: string
  text: string
  readEncoding?: string
  encoding?: string
  eol?: string
  bom?: boolean
  newFile?: string
}

export interface SearchQuery {
  id: number
  text: string
  mode: 'name' | 'text'
  directory: string
  encoding: string | null
  regex: boolean
  caseSensitive: boolean
  word: boolean
  includeIgnored: boolean
  glob: string
}
export interface SearchHit {
  path: string
  line: number | null
  column: number | null
  end: number | null
  snippet: string
}

/** Opens the native folder picker. Returns whether this window gained a root. */
export const pickWorkspace = () => invoke<boolean>('pick_workspace')

/** Gets the caller's workspace summary, or null for the launcher. Performs bounded disk I/O. */
/** Loads the bound root immediately or requests the complete workspace and tool snapshot. */
export const getWorkspace = (metadataOnly = false) => invoke<WorkspaceSnapshot | null>('workspace_snapshot', { metadataOnly })

/** Reads a page at offset in a relative directory. The empty name denotes the root. */
export const listDirectory = (name: string, offset: number, showGenerated: boolean) =>
  invoke<TreePage>('list_directory', { name, offset, showGenerated })

/** Reads a scoped filename using automatic detection or an explicit encoding. Never writes files. */
export const readDocument = (name: string, encoding?: string) =>
  invoke<DocumentInfo>('read_document', { name, encoding })

/** Saves a versioned relative document and returns the resulting version and format. */
export const writeDocument = (input: SaveInput) => invoke<DocumentInfo>('save_document', { input })

/** Performs an explicit file operation on relative paths. A failed operation rejects the promise. */
export const changeEntry = (action: string, name: string, target?: string) =>
  invoke<void>('change_entry', { action, name, target })

/** Registers a window event handler and returns the cleanup function. */
export const onFilesChanged = (listener: (batch: FileChanges) => void) =>
  getCurrentWindow().listen<FileChanges>('workspace-files-changed', event => listener(event.payload))

/** Starts the caller's persistent watcher. The backend stops it when that window closes. */
export const startWatcher = () => invoke<void>('watch_workspace')

let searchSequence = 0
/** Returns a unique request ID within this renderer so cancellation stays scoped to its owner. */
export const nextSearchRequest = () => ++searchSequence

/** Starts a bounded search and streams each hit to listener. Returns whether a cap was reached. */
export function searchWorkspace(query: SearchQuery, listener: (hit: SearchHit) => void) {
  const results = new Channel<SearchHit>(listener)
  return invoke<boolean>('search_workspace', { query, results })
}

/** Cancels the matching search in this window and returns when the request is acknowledged. */
export const cancelSearch = (id: number) => invoke<void>('cancel_search', { id })

/** Returns the persisted recent projects, ordered by their latest open time. */
export const recentWorkspaces = () => invoke<string[]>('recent_workspaces')

export interface RecentProject { root: string; pinned: boolean; openedAt: number | null; branch: string | null }

/** Returns real recent-project metadata without requesting disk or Git scans. */
export const recentProjectInfo = () => invoke<RecentProject[]>('recent_project_info')

/** Pins an existing entry in app settings. Never writes to the project folder. */
export const setRecentPin = (root: string, pinned: boolean) => invoke<void>('set_recent_pin', { root, pinned })

/** Opens a native folder picker for a stale entry and returns whether this window opened the replacement. */
export const relocateRecent = (root: string) => invoke<boolean>('relocate_recent', { root })

/** Opens or forgets a recorded root. Returns whether this window gained a workspace. */
export const useRecent = (root: string, remove = false) => invoke<boolean>('use_recent', { root, remove })

/** Reads the current workspace's persisted layout and open document positions. */
export const loadLayout = () => invoke<Layout>('workspace_layout')

/** Persists the bounded layout for the current workspace. Returns after the write settles. */
export const saveLayout = (layout: Layout) => invoke<void>('save_layout', { layout })

/** Closes this window after the renderer finishes handling its unsaved buffers. */
export const closeWorkspace = () => invoke<void>('close_workspace')

/** Returns crash-recovery data for this workspace from application storage. */
export const recoverDrafts = () => invoke<Draft[]>('recover_drafts')

/** Updates application-owned recovery data. An empty array clears the current project's drafts. */
export const saveDrafts = (drafts: Draft[]) => invoke<void>('save_drafts', { drafts })

const messages: Record<string, string> = {
  file_unavailable: '文件已移走、删除或无法访问。',
  version_conflict: '磁盘版本已变化。请比较、重载或另存。',
  invalid_relative_path: '路径必须位于项目内，且不能使用 Windows 保留名称。',
  linked_path: '链接或目录联接已跳过。',
  path_outside_workspace: '目标超出了当前工作区。',
  read_only_document: '文件为只读。',
  binary_document: '这是二进制文件。',
  unsupported_encoding: '无法识别编码，可尝试显式选择。',
  invalid_encoding: '文件字节不符合所选编码。',
  unrepresentable_characters: '目标编码无法表示部分字符，原文件已保留。',
  mixed_eol_requires_choice: '文件混有多种换行。保存前请选择换行格式。',
  bom_not_supported: '所选编码不支持 BOM。',
  document_size_limit: '文件大于可编辑上限。',
  tool_unavailable: '未找到 ripgrep。',
  local_io_busy: '磁盘任务较多，请稍后重试。',
  folder_unavailable: '该项目路径已不存在或无法访问。',
  invalid_search: '请输入有效的搜索内容。',
}

/** Maps a native error code to a readable message and preserves OS details when present. */
export function errorMessage(error: unknown): string {
  const description = String(error)
  const code = description.split(':')[0] ?? ''
  return messages[code] ?? description
}
