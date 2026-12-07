// Coordinate repository selection, scoped status/Diff and observable Git actions per window.
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import type { AdvancedAction, AdvancedOptions } from './git-advanced'

export interface Repository { id: string; root: string; writable: boolean }
export interface Change {
  path: string
  original: string | null
  index: string
  worktree: string
  conflict: boolean
  untracked: boolean
  ignored: boolean
}
export interface Snapshot {
  head: string | null
  branch: string | null
  upstream: string | null
  ahead: number | null
  behind: number | null
  changes: Change[]
  stamp: string
  operation: string | null
  limited: boolean
  writable: boolean
}
export interface Branch {
  name: string
  oid: string
  upstream: string | null
  upstreamRemote: string | null
  upstreamRef: string | null
  symbolic: string | null
  remote: boolean
  checkedOut: boolean
}
export interface Refs { branches: Branch[]; remotes: string[]; lastFetch: number | null }
export interface DiffSide {
  label: string
  path: string
  kind: 'text' | 'absent' | 'binary' | 'large' | 'encoding' | 'object'
  encoding: string | null
  text: string | null
  version: string | null
}
export interface Comparison { left: DiffSide; right: DiffSide }
export type DiffMode = 'working' | 'index' | 'total'
export interface DiffTarget { path: string; mode: DiffMode }
/** Only display preferences are retained for a hidden Diff tab, never its document snapshots. */
export interface DiffViewState {
  mode: DiffMode
  display: 'side' | 'unified'
  codec: string | null
  top: number
  horizontal: number[]
}
export type GitAction = 'stage' | 'unstage' | 'commit' | 'amend' | 'commit_push' | 'discard' | 'remove_untracked' |
  'commit_selected' | 'amend_selected' | 'commit_selected_push' |
  'branch_upstream' | 'branch_create' | 'branch_switch' | 'branch_delete' | 'branch_rename' | 'fetch' | 'pull' | 'push' | AdvancedAction
interface Action {
  kind: GitAction
  id: number
  stamp: string
  paths?: string[]
  target?: string
  renamed?: string
  message?: string
  remote?: string
  version?: string
  confirmed?: boolean
  options?: AdvancedOptions
}
interface Outcome { committed: string | null; pushed: boolean; pushError: string | null }

const messages: Record<string, string> = {
  git_repository_required: '此位置没有可用的 Git 工作树。',
  tool_unavailable: '未找到系统 Git。',
  git_read_only_scope: '当前目录只覆盖仓库的一部分，打开完整工作树后可执行写入。',
  git_locked: 'Git 索引或引用正在被其他操作使用。等待该操作结束后刷新。',
  git_stale_snapshot: 'Git 状态已变化。刷新并复核后再执行。',
  git_working_version_changed: '磁盘文件已变化。请重开 Diff 并复核。',
  git_confirm_entire_index: '实际暂存清单与确认清单不一致。工作区和原暂存内容已保留。',
  git_selection_index: '有未勾选的暂存文件，或同一文件有两份改动。请用暂存区模式核对并提交。',
  git_selection_changed: '所选文件的实际提交内容已变化。请重新查看差异，再提交。',
  git_selection_hooks: '此仓库的提交钩子可以修改提交内容。请用暂存区模式提交，保留仓库的检查。',
  git_select_changes: '请选中 1 到 128 个变更文件。',
  git_no_staged_changes: '暂存区中没有可提交的变更。',
  git_message_required: '请输入有效的提交消息。',
  git_identity_required: 'Git 缺少提交者身份信息。',
  git_index_update_failed: '提交已生成，Git 索引更新失败。请刷新核对暂存区。',
  git_result_uncertain: 'Git 未正常完成且 HEAD 已发生变化。请核对实际提交历史和暂存区。',
  git_commit_head_unchanged: 'Git 执行后未观察到不同的 HEAD。请核对提交结果。',
  git_operation_in_progress: '仓库正在进行合并、变基或其他操作。完成该操作后再继续。',
  git_conflict: '仓库存在未解决的冲突。',
  git_dirty_worktree: '工作区或暂存区有改动。请先保存并提交，或明确处理这些改动。',
  git_detached: '当前未处于分支。请先切换到本地分支。',
  git_choose_remote: '请选择远程仓库。',
  git_upstream_required: '当前分支还没有关联的远程分支。',
  git_tracking_missing: '本地没有此远程分支的信息。请先获取远程信息。',
  git_authentication_failed: 'Git 认证失败。请检查系统 Git 凭据或 SSH 授权。',
  git_non_fast_forward: '本地和远程存在不同的提交，不能直接更新或推送。请先查看待同步提交。',
  git_remote_failed: 'Git 远程操作失败。请检查网络、目标远程及系统 Git 配置。',
  git_branch_unmerged: 'Git 拒绝删除尚未合并的分支。',
  git_branch_in_use: '目标分支正在另一个工作树中使用。',
  git_invalid_branch: '分支名称无效。',
  git_command_failed: 'Git 命令失败。请检查仓库、权限及 Git 配置或 hooks 后刷新。',
  git_cancelled: '已请求取消，请查看刷新后的实际 Git 状态。',
  git_path_unavailable: 'Git 元数据目录无法访问。',
  tool_output_limit: 'Git 输出超过读取上限。',
  tool_timeout: 'Git 操作超时，请刷新核对实际状态。',
  local_io_busy: '本地任务较多，请稍后重试。',
  git_operation_required: '当前仓库没有可继续或中止的 Git 操作。',
  git_operation_unsupported: '此操作需要使用系统 Git 处理。',
  git_mainline_required: '合并提交需要明确主线父提交的序号。',
  git_advanced_output: '无法读取完整的高级 Git 状态。',
  git_stash_changed: 'Stash 条目已变化，请重新选择。',
  git_stash_empty: '当前没有符合所选范围的改动。',
  git_ref_invalid: '引用名称无效。',
  git_remote_config_read_only: '此远程地址来自多地址或外部配置，当前无法安全编辑。',
  git_remote_config_changed: '远程配置已变化，请刷新后重新选择。',
  git_remote_url_invalid: '请输入标准 Git 地址或绝对路径。凭据请由系统 Git 管理。',
  git_remote_lease_required: '缺少与已确认版本一致的远程跟踪引用，请先 Fetch 并复核。',
  git_remote_lease_changed: '服务器引用与已确认的租约不同。Git 已拒绝更新。',
  git_conflict_changed: '三方索引已变化，请重新读取。',
  git_conflict_special_type: '该冲突涉及子模块、链接或特殊类型，请使用系统 Git 处理。',
  git_conflict_text_required: '请提交有效文本并处理保留的冲突标记。',
  git_resolution_written: '工作区结果已写入，暂存未能确认成功。请核对工作区与索引。',
  git_hunk_changed: '差异块已变化，请重新查看后再操作。',
  git_hunk_filter: '此文件配置了 Git 内容转换。请使用整文件暂存。',
  git_hunk_unavailable: '当前比较无法按块处理。普通修改文本可使用按块暂存。',
  git_confirmation_required: '该操作需要先确认目标。',
  git_history_revision: '请选择有效引用或输入完整提交 ID。',
}

/** Returns a readable diagnostic for a classified native Git error. */
export function gitError(error: unknown) {
  const code = String(error)
  return messages[code] ?? code
}

/** Owns one window's Git status, invalidation, cancellation and operation feedback. */
export function useGitWorkspace() {
  const repos = shallowRef<Repository[]>([])
  const repo = ref<string | null>(null)
  const snapshot = shallowRef<Snapshot>()
  const refs = shallowRef<Refs>()
  const ignored = ref(false)
  const error = ref('')
  const notice = ref('')
  const action = ref<GitAction | null>(null)
  const loading = ref(false)
  const lastCommitted = ref<string | null>(null)
  const chosen = computed(() => repos.value.find(item => item.id === repo.value))
  let scope = 0
  let epoch = 0
  let nextId = 0
  let watchGeneration = 0
  let activeId = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending = false
  let refreshing = false
  let queuedSince: number | undefined
  let nextAutomaticRefresh = 0
  let retries = 0

  /**
   * Reads status and refs for the active repository. Only the manual button requests progress.
   * Resolves after updating the current snapshot, or queues one follow-up if a read or action owns it.
   */
  async function refresh(showProgress = false) {
    if (repo.value === null) return
    if (action.value || refreshing) {
      pending = true
      if (showProgress && refreshing) loading.value = true
      return
    }
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    queuedSince = undefined
    const selected = repo.value
    const serial = ++epoch
    pending = false
    refreshing = true
    loading.value = showProgress
    try {
      // A failed read can return before its sibling. Let both finish before starting another pair.
      const [status, branches] = await Promise.allSettled([
        invoke<Snapshot>('git_snapshot', { repo: selected, ignored: ignored.value }),
        invoke<Refs>('git_refs', { repo: selected }),
      ])
      if (serial !== epoch) return
      if (status.status === 'rejected') throw status.reason
      if (branches.status === 'rejected') throw branches.reason
      snapshot.value = status.value
      refs.value = branches.value
      error.value = ''
      retries = 0
    } catch (failed) {
      if (serial === epoch) {
        const code = String(failed)
        // An operation and its notifications can briefly fill the shared native I/O slots.
        // Keep the last reviewed state and retry after the queued Git reads settle.
        if ((code === 'local_io_busy' || code === 'git_stale_snapshot') && retries < 4) {
          retries++
          pending = true
        } else {
          retries = 0
          error.value = gitError(failed)
          snapshot.value = undefined
        }
      }
    } finally {
      if (serial === epoch) {
        refreshing = false
        loading.value = false
        nextAutomaticRefresh = performance.now() + 750
        if (pending) schedule()
      }
    }
  }

  /** Queues a quiet read for watcher or focus events. Continuous writes cannot postpone it indefinitely. */
  function schedule() {
    if (repo.value === null) return
    if (action.value || refreshing) {
      pending = true
      return
    }
    const now = performance.now()
    queuedSince ??= now
    // Wait for a quiet interval, with a deadline so continuous writes still update the list.
    const afterBurst = Math.min(now + 225, queuedSince + 750)
    const delay = Math.max(nextAutomaticRefresh, afterBurst) - now
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      void refresh()
    }, delay)
  }

  /** Selects a discovered repository and replaces its external Git metadata subscription. */
  async function select(id: string) {
    if (action.value || !repos.value.some(item => item.id === id)) return
    if (repo.value !== id) {
      repo.value = id
      epoch++
      refreshing = false
      loading.value = false
      retries = 0
      snapshot.value = undefined
      refs.value = undefined
    }
    const stream = invoke<void>('git_track', { repo: id, generation: ++watchGeneration }).catch(() => {
      if (repo.value === id) notice.value = 'Git 自动通知不可用，聚焦窗口或手动刷新可核对状态。'
    })
    await Promise.all([stream, refresh()])
  }

  /** Discovers repositories for the window and selects the remembered identity if available. */
  async function discover(preferred?: string) {
    const request = ++scope
    try {
      const found = await invoke<Repository[]>('git_repositories')
      if (request !== scope) return
      repos.value = found
      const candidate = found.find(item => item.id === (preferred ?? repo.value)) ?? found[0]
      if (candidate) await select(candidate.id)
      else {
        // A result from a disappearing repository may still be in flight.
        epoch++
        refreshing = false
        loading.value = false
        if (timer !== undefined) clearTimeout(timer)
        timer = undefined
        queuedSince = undefined
        repo.value = null
        snapshot.value = undefined
        refs.value = undefined
      }
    } catch (failed) {
      if (request === scope) error.value = gitError(failed)
    }
  }

  /** Reads the requested real versions from the currently selected repository. */
  function comparison(target: DiffTarget, encoding?: string) {
    return invoke<Comparison>('git_diff', { repo: repo.value, ...target, encoding })
  }

  /** Returns the candidate tree for these paths in the active repository and reviewed snapshot. */
  function previewSelection(paths: string[], stamp: string) {
    return invoke<string>('git_selection_preview', { repo: repo.value, paths, stamp })
  }

  /** Runs a native Git operation against the last reviewed snapshot and refreshes its outcome. */
  async function run(kind: GitAction, options: Omit<Partial<Action>, 'kind' | 'id' | 'stamp'> = {},
    approvedStamp?: string) {
    const selected = repo.value
    const stamp = snapshot.value?.stamp
    if (selected === null || !stamp || action.value) return false
    if (approvedStamp !== undefined && approvedStamp !== stamp) {
      notice.value = gitError('git_stale_snapshot')
      return false
    }
    const id = ++nextId
    activeId = id
    action.value = kind
    notice.value = ''
    lastCommitted.value = null
    try {
      const result = await invoke<Outcome>('git_action', { repo: selected, request: { ...options, kind, stamp, id } })
      lastCommitted.value = result.committed
      notice.value = result.committed
        ? '已提交 ' + result.committed.slice(0, 12) + (result.pushError ? ' · ' + gitError(result.pushError)
          : result.pushed ? ' · 推送成功' : '')
        : result.pushed ? '推送成功' : 'Git 操作完成'
      return !result.pushError
    } catch (failed) {
      notice.value = gitError(failed)
      return false
    } finally {
      activeId = 0
      action.value = null
      await refresh()
    }
  }

  /** Signals cancellation for this window's exact active Git request. */
  function cancel() {
    if (activeId) void invoke<void>('git_cancel', { id: activeId }).catch(failed => { notice.value = gitError(failed) })
  }

  onBeforeUnmount(() => {
    scope++
    epoch++
    if (timer) clearTimeout(timer)
    cancel()
  })
  return { repos, repo, snapshot, refs, ignored, error, notice, action, loading, chosen, discover, select,
    refresh, schedule, comparison, previewSelection, lastCommitted, run, cancel }
}

export type GitWorkspace = ReturnType<typeof useGitWorkspace>
