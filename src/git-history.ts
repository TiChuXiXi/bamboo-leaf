// Define the browser-facing history protocol and track cancellable reads in this window.
import { invoke } from '@tauri-apps/api/core'
import type { Comparison, DiffSide } from './git-workspace'

export interface Commit {
  oid: string
  parents: string[]
  author: string
  date: string
  refs: string
  subject: string
  filePath: string | null
}
/** The opposite end of a clipped edge in the exact time-ordered history snapshot. */
export interface GraphArrow { direction: 'up' | 'down'; offset: number; oid: string }
/** One real connection between lane centers on adjacent display rows. */
export interface GraphLine { from: number; to: number; color: number; arrow?: GraphArrow }
/** The native Git layout for a row, with the width and clipping information needed by the Canvas. */
export interface GraphRow {
  lane: number
  color: number
  incoming: GraphLine[]
  outgoingLane: number
  straightExit: boolean
  omittedParent: boolean
}
export interface HistoryReference { name: string; oid: string; symbolic: string | null }
export interface HistoryPage {
  rows: Commit[]
  references: HistoryReference[]
  stamp: string
  next: number | null
  graph: GraphRow[]
  graphTail: GraphLine[]
  pathLimited: boolean
}
export interface HistoryFilter {
  reference: string
  exclude?: string
  offset: number
  stamp: string | null
  author: string
  text: string
  since: string
  until: string
  path: string
  follow: boolean
}
export interface HistoryChange { code: string; old_path: string | null; path: string | null }
export interface ChangeSet { left: string | null; right: string; files: HistoryChange[] }
export interface CommitDetail { commit: Commit; message: string; changes: ChangeSet }
export interface RevisionDiff {
  repository: string
  left: string | null
  right: string
  oldPath: string | null
  path: string | null
  snapshot?: boolean
}
export interface BlameLine { oid: string | null; path: string | null; author: string; time: number; summary: string }
export interface Attribution {
  state: 'ready' | 'uncommitted' | 'untracked' | 'unsupported'
  lines: Record<number, BlameLine | undefined>
  total: number
}
export type HistoryNavigation = { nonce: number } & (
  { reference: string; exclude?: string } | { left: string; right: string }
)
export interface FileHistoryTarget { path: string; oid?: string; nonce: number }

type Requests = {
  log: HistoryFilter
  detail: { oid: string; parent: string | null }
  compare: { left: string; right: string; mergeBase: boolean }
  diff: Omit<RevisionDiff, 'repository' | 'snapshot'> & { encoding?: string }
  file: { oid: string; path: string; encoding?: string }
  blame: { path: string; version: string; start: number; size: number }
}
type Responses = {
  log: HistoryPage
  detail: CommitDetail
  compare: ChangeSet
  diff: Comparison
  file: DiffSide
  blame: Attribution
}
type Slot = keyof Requests | 'hover' | 'blamePage'
let requestId = 0
const active = new Map<Slot, number>()

/** Reads one typed payload for a discovered worktree and slot; superseded responses are rejected. */
export async function historyRead<Kind extends keyof Requests>(
  repo: string, kind: Kind, request: Requests[Kind], slot: Slot = kind,
): Promise<Responses[Kind]> {
  const id = ++requestId
  active.set(slot, id)
  try {
    const value = await invoke<Responses[Kind]>('git_history', { repo, slot, id, request: { kind, ...request } })
    if (active.get(slot) !== id) throw 'git_cancelled'
    return value
  } finally {
    if (active.get(slot) === id) active.delete(slot)
  }
}

/** Cancels outstanding reads for the provided slots, leaving other panels and windows intact. */
export function cancelHistory(...slots: Slot[]) {
  for (const slot of slots) {
    const id = active.get(slot)
    if (id === undefined) continue
    active.delete(slot)
    void invoke('git_history_cancel', { slot, id }).catch(() => {})
  }
}

const messages: Record<string, string> = {
  git_history_changed: 'Git 引用或文件版本已变化，请刷新。',
  git_history_revision: '请选择引用或输入完整提交 ID。',
  git_history_parent: '所选版本不是这个提交的直接父提交。',
  git_history_date: '请输入有效的 YYYY-MM-DD 日期，截止日期须晚于或等于起始日期。',
  git_history_follow: '跟随重命名适用于指定分支上的单个文件。',
  git_history_filter: '筛选值超出了允许范围。',
  git_history_order_limit: '历史范围太大。请选择分支或缩小筛选范围，再按时间查看。',
  git_history_output: '无法读取完整的 Git 历史记录。',
  path_outside_workspace: '路径超出了当前工作区。',
  tool_output_limit: '数据超出读取上限，请缩小筛选范围。',
  local_io_busy: '本地任务较多，请稍后重试。',
  git_command_failed: 'Git 无法读取所选提交、文件或比较基线。',
}

/** Maps native history errors to window-local feedback. A cancelled request is silent. */
export function historyError(error: unknown) {
  const code = String(error)
  return code === 'git_cancelled' ? '' : (messages[code] ?? code)
}

/** Formats one attributed commit time for the local window; unknown times have no label. */
export function blameTime(seconds: number) {
  return seconds ? new Date(seconds * 1000).toLocaleString() : ''
}
