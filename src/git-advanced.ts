// Type the advanced Git reads and mutation options used by the workbench.
import { invoke } from '@tauri-apps/api/core'
import type { DiffSide } from './git-workspace'

/** The dedicated Git dialog to show for one explicit entry point. */
export type AdvancedPane = 'recovery' | 'merge' | 'rebase' | 'cherry_pick' | 'revert' | 'stash' | 'tags'

export type AdvancedAction =
  | 'merge' | 'rebase' | 'cherry_pick' | 'revert'
  | 'advanced_continue' | 'advanced_abort' | 'advanced_skip'
  | 'stash_save' | 'stash_apply' | 'stash_pop' | 'stash_drop'
  | 'tag_create' | 'tag_delete' | 'tag_checkout' | 'tag_push' | 'tag_delete_remote'
  | 'branch_at' | 'branch_track' | 'branch_delete_force'
  | 'remote_add' | 'remote_edit' | 'remote_remove' | 'remote_rename'
  | 'branch_delete_remote' | 'push_lease' | 'pull_strategy'
  | 'resolve_conflict' | 'hunk'

export interface AdvancedOptions {
  source?: string
  expected?: string
  strategy?: string
  number?: number
  includeUntracked?: boolean
  restoreIndex?: boolean
  encoding?: string
  result?: string
  track?: boolean
}

export interface StashEntry { selector: string; oid: string; parents: string[]; date: string; message: string }
export interface TagEntry { name: string; oid: string; annotated: boolean }
export interface RemoteConfiguration {
  name: string
  fetchUrls: string[]
  pushUrls: string[]
  editable: boolean
  writable: boolean
  masked: boolean
  branches: string[]
  stamp: string
}
export interface Overview { stash: StashEntry[]; tags: TagEntry[] }
export interface Stage { number: number; oid: string | null; commit: string | null; content: DiffSide }
export interface Conflict { base: Stage; current: Stage; incoming: Stage; working: DiffSide; stamp: string; operation: string | null; code: string }
export interface Hunk { number: number; title: string; preview: string }
export interface Hunks { stamp: string; rows: Hunk[] }

type Queries = { overview: Record<string, never>; remotes: Record<string, never>; conflict: { path: string; encoding?: string }; hunks: { path: string; mode: string } }
type Results = { overview: Overview; remotes: RemoteConfiguration[]; conflict: Conflict; hunks: Hunks }

/** Reads only the requested window's selected repository. No Git writes or network requests are issued. */
export function advancedRead<Query extends keyof Queries>(repo: string, kind: Query, query: Queries[Query]) {
  return invoke<Results[Query]>('git_advanced_read', { repo, request: { kind, ...query } })
}

export const advancedLabels: Record<AdvancedAction, string> = {
  merge: '合并分支', rebase: '重新整理提交历史（Rebase）', cherry_pick: '应用指定提交', revert: '新建提交撤销该修改',
  advanced_continue: '继续操作', advanced_abort: '中止操作', advanced_skip: '跳过当前提交',
  stash_save: '暂时保存修改', stash_apply: '恢复并保留记录', stash_pop: '恢复后移除记录', stash_drop: '删除记录',
  tag_create: '创建标签', tag_delete: '删除本地标签', tag_checkout: '检出标签', tag_push: '推送标签', tag_delete_remote: '删除远程标签',
  branch_at: '从版本创建分支', branch_track: '跟踪远程分支', branch_delete_force: '强制删除本地分支',
  remote_add: '添加远程', remote_edit: '编辑远程', remote_remove: '删除远程配置', remote_rename: '重命名远程配置',
  branch_delete_remote: '删除远程分支', push_lease: '带租约强制推送', pull_strategy: '拉取上游',
  resolve_conflict: '解决并暂存', hunk: '按块更新暂存区',
}

export const dangerRemoteActions = new Set<AdvancedAction>(['tag_push', 'tag_delete_remote', 'branch_delete_remote', 'push_lease', 'pull_strategy'])
