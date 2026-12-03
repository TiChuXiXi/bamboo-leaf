// Coordinate repository selection, scoped status/Diff and observable Git actions per window.
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { invoke } from '@tauri-apps/api/core'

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
export interface Branch { name: string; oid: string; upstream: string | null; remote: boolean; checkedOut: boolean }
export interface Refs { branches: Branch[]; remotes: string[] }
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
export type GitAction = 'stage' | 'unstage' | 'commit' | 'amend' | 'commit_push' | 'discard' | 'remove_untracked' |
  'branch_create' | 'branch_switch' | 'branch_delete' | 'branch_rename' | 'fetch' | 'pull' | 'push'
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
  git_no_staged_changes: '暂存区中没有可提交的变更。',
  git_message_required: '请输入有效的提交消息。',
  git_identity_required: 'Git 缺少提交者身份信息。',
  git_index_update_failed: '提交已生成，Git 索引更新失败。请刷新核对暂存区。',
  git_result_uncertain: 'Git 未正常完成且 HEAD 已发生变化。请核对实际提交历史和暂存区。',
  git_commit_head_unchanged: 'Git 执行后未观察到不同的 HEAD。请核对提交结果。',
  git_operation_in_progress: '仓库正在进行合并、变基或其他操作。完成该操作后再继续。',
  git_conflict: '仓库存在未解决的冲突。',
  git_dirty_worktree: '工作区或暂存区有改动。请先保存并提交，或明确处理这些改动。',
  git_detached: '当前处于分离 HEAD。请先切换到本地分支。',
  git_choose_remote: '请明确选择 Git 远程。',
  git_upstream_required: '当前分支未配置上游。',
  git_authentication_failed: 'Git 认证失败。请检查系统 Git 凭据或 SSH 授权。',
  git_non_fast_forward: '无法快进，请先检查本地与上游分支的差异。',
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
  const chosen = computed(() => repos.value.find(item => item.id === repo.value))
  let scope = 0
  let epoch = 0
  let nextId = 0
  let watchGeneration = 0
  let activeId = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending = false

  /** Replaces status and refs only for the active repository's latest request. */
  async function refresh() {
    if (repo.value === null) return
    if (action.value || loading.value) { pending = true; return }
    const selected = repo.value
    const serial = ++epoch
    pending = false
    loading.value = true
    try {
      const [status, branches] = await Promise.all([
        invoke<Snapshot>('git_snapshot', { repo: selected, ignored: ignored.value }),
        invoke<Refs>('git_refs', { repo: selected }),
      ])
      if (serial === epoch) {
        snapshot.value = status
        refs.value = branches
        error.value = ''
      }
    } catch (failed) {
      if (serial === epoch) {
        error.value = gitError(failed)
        snapshot.value = undefined
      }
    } finally {
      if (serial === epoch) {
        loading.value = false
        if (pending) schedule()
      }
    }
  }

  /** Coalesces file system notifications and refreshes once the caller stops mutating Git. */
  function schedule() {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => { void refresh() }, 225)
  }

  /** Selects a discovered repository and replaces its external Git metadata subscription. */
  async function select(id: string) {
    if (action.value || !repos.value.some(item => item.id === id)) return
    if (repo.value !== id) {
      repo.value = id
      epoch++
      loading.value = false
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
      else { repo.value = null; snapshot.value = undefined; refs.value = undefined }
    } catch (failed) {
      if (request === scope) error.value = gitError(failed)
    }
  }

  /** Reads the requested real versions from the currently selected repository. */
  function comparison(target: DiffTarget, encoding?: string) {
    return invoke<Comparison>('git_diff', { repo: repo.value, ...target, encoding })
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
    try {
      const result = await invoke<Outcome>('git_action', { repo: selected, request: { ...options, kind, stamp, id } })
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
    refresh, schedule, comparison, run, cancel }
}

export type GitWorkspace = ReturnType<typeof useGitWorkspace>
