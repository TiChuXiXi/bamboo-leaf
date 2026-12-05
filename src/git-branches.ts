// Describe branch actions and their concrete native reference targets for both Git entry points.
import type { Branch } from './git-workspace'

export type BranchCommand = 'browse' | 'switch' | 'create' | 'compare' | 'merge' | 'rename' | 'remove' | 'forceRemove' |
  'track' | 'forcePush' | 'removeRemote' | 'rebase' | 'favorite'

/** Returns the full Git name for an already discovered branch. */
export function branchRef(branch: Branch): string {
  return (branch.remote ? 'refs/remotes/' : 'refs/heads/') + branch.name
}

/** Resolves a tracking branch through the longest matching configured remote name. */
export function remoteBranch(branch: Branch, remotes: string[]) {
  if (!branch.remote || branch.symbolic) return null
  const remote = remotes.filter(name => branch.name.startsWith(name + '/')).sort((a, b) => b.length - a.length)[0]
  return remote ? { remote, target: branch.name.slice(remote.length + 1) } : null
}

/** Builds only operations that apply to the selected ref and exposes the active merge direction. */
export function branchCommands(branch: Branch, current: string | null | undefined, canWrite: boolean,
  canCheckout: boolean, remotes: string[], favorite = false) {
  const active = !branch.remote && branch.name === current
  const writable = !canWrite
  const remote = remoteBranch(branch, remotes)
  const actions: Array<{ key: BranchCommand; label: string; disabled?: boolean }> = [
    { key: 'browse', label: '查看分支历史' },
  ]
  if (branch.symbolic) return actions
  if (!active) {
    if (remote) actions.push({ key: 'track', label: '建立本地分支并切换', disabled: !canCheckout })
    else if (!branch.remote) actions.push({ key: 'switch', label: '切换到此分支', disabled: !canCheckout || branch.checkedOut })
    actions.push(
      { key: 'compare', label: '与当前版本比较' },
      { key: 'merge', label: '合并 ' + branch.name + ' → ' + (current ?? '当前分支'), disabled: !canCheckout || !current },
      { key: 'rebase', label: '以此分支重新整理当前提交', disabled: !canCheckout || !current },
    )
  }
  actions.push({ key: 'create', label: '从此创建分支', disabled: writable })
  if (remote) actions.push(
    { key: 'removeRemote', label: '删除服务器上的分支…', disabled: writable },
    { key: 'forcePush', label: '强制推送到此分支…', disabled: writable || !current },
  )
  if (!branch.remote) actions.push(
    { key: 'favorite', label: favorite ? '取消收藏' : '收藏分支' },
    { key: 'rename', label: '重命名分支', disabled: writable || branch.checkedOut && !active },
    { key: 'remove', label: '删除本地分支…', disabled: writable || active || branch.checkedOut },
    { key: 'forceRemove', label: '强制删除本地分支…', disabled: writable || active || branch.checkedOut },
  )
  return actions
}
