<script setup lang="ts">
import BlLoading from './BlLoading.vue'
// Display live repository changes as separate working and index groups and request reviewed writes.
import { computed, ref, watch } from 'vue'
import { NAlert, NButton, NCheckbox, NDropdown, NIcon, NInput, NSelect } from 'naive-ui'
import { ChevronDown, RefreshCw, Search } from '@lucide/vue'
import FileTypeIcon from './FileTypeIcon.vue'
import { advancedLabels } from './git-advanced'
import type { Change, DiffTarget, GitAction, GitWorkspace } from './git-workspace'

const props = defineProps<{
  git: GitWorkspace
  dirty: string[]
  confirm: (message: string) => Promise<boolean>
  pathFor: (path: string) => string | null
}>()
const emit = defineEmits<{ diff: [target: DiffTarget]; open: [path: string]; advanced: []; conflict: [path: string] }>()
const { repos, repo, chosen, snapshot, refs, loading, ignored, error, notice, action } = props.git
const workPicked = ref<string[]>([])
const indexPicked = ref<string[]>([])
const msg = ref('')
const amend = ref(false)
const filter = ref('')
const collapsed = ref<string[]>([])

/** Toggles a group by ID. Changes visibility only and preserves the checked items. */
function toggleGroup(id: string): void {
  collapsed.value = collapsed.value.includes(id) ? collapsed.value.filter(group => group !== id) : [...collapsed.value, id]
}

/** Dispatches a menu command by key, using the current repository scope or Git refresh. */
function selectPanelCommand(key: string): void {
  if (key === 'discover') void props.git.discover()
  else if (key === 'advanced') emit('advanced')
  else if (key === 'ignored') {
    ignored.value = !ignored.value
    void props.git.refresh()
  }
}
const activeRow = ref<{ path: string; group: string }>()
const remote = ref<string | null>(null)
const branch = ref<string | null>(null)
const newBranch = ref('')
const groups = computed(() => {
  const query = filter.value.trim().toLowerCase()
  const changes = (snapshot.value?.changes ?? []).filter(row => !query || row.path.toLowerCase().includes(query))
  return [
    { id: 'index', label: '已暂存', rows: changes.filter(row => !row.conflict && row.index !== '.') },
    { id: 'working', label: '未暂存', rows: changes.filter(row => !row.conflict && !row.untracked && !row.ignored && row.worktree !== '.') },
    { id: 'untracked', label: '未跟踪', rows: changes.filter(row => row.untracked) },
    { id: 'conflict', label: '冲突', rows: changes.filter(row => row.conflict) },
    { id: 'ignored', label: '已忽略', rows: changes.filter(row => row.ignored) },
  ] as const
})
// A display filter never narrows the Git index presented for a commit.
const staged = computed(() => (snapshot.value?.changes ?? []).filter(row => !row.conflict && row.index !== '.'))
const writable = computed(() => snapshot.value?.writable === true && !action.value && !loading.value && !snapshot.value?.operation)
const repoOptions = computed(() => repos.value.map(entry => ({
  label: entry.id || entry.root.replaceAll('\\', '/').split('/').filter(Boolean).at(-1) || entry.root,
  value: entry.id,
})))
const localBranches = computed(() => (refs.value?.branches ?? []).filter(entry => !entry.remote))
const branchOptions = computed(() => localBranches.value.map(entry => ({
  label: entry.name + (entry.checkedOut ? ' · 已检出' : '') + (entry.upstream ? ' → ' + entry.upstream : ''),
  value: entry.name,
})))
const remotes = computed(() => (refs.value?.remotes ?? []).map(name => ({ label: name, value: name })))
const allRemoteBranches = computed(() => (refs.value?.branches ?? []).filter(entry => entry.remote))
const actionName: Record<GitAction, string> = {
  ...advancedLabels,
  stage: '暂存', unstage: '取消暂存', commit: '提交', amend: '修订提交', commit_push: '提交并推送',
  discard: '恢复工作区', remove_untracked: '移到回收站', branch_create: '创建分支', branch_switch: '切换分支',
  branch_delete: '安全删除分支', branch_rename: '重命名分支', fetch: '获取', pull: '快进拉取', push: '推送',
}

watch(repo, () => {
  remote.value = null
  branch.value = null
  workPicked.value = []
  indexPicked.value = []
  activeRow.value = undefined
  amend.value = false
  msg.value = ''
})
watch(() => snapshot.value?.stamp, () => {
  const changed = snapshot.value?.changes ?? []
  const work = new Set(changed.filter(row => row.untracked || row.worktree !== '.').map(row => row.path))
  const index = new Set(staged.value.map(row => row.path))
  workPicked.value = workPicked.value.filter(path => work.has(path))
  indexPicked.value = indexPicked.value.filter(path => index.has(path))
})

/** Toggles one selected path in its own group without coupling index and working selections. */
function choose(path: string, group: string, checked: boolean) {
  const current = group === 'index' ? indexPicked : workPicked
  current.value = checked ? [...new Set([...current.value, path])] : current.value.filter(item => item !== path)
}

/** Opens a comparison for a supported row. Conflict rows retain their explicit conflict status. */
function compare(row: Change, group: string) {
  if (group === 'conflict') { emit('conflict', row.path); return }
  if (group === 'ignored') {
    const path = props.pathFor(row.path)
    if (path) emit('open', path)
    return
  }
  activeRow.value = { path: row.path, group }
  emit('diff', { path: row.path, mode: group === 'index' ? 'index' : 'working' })
}

/** Formats the two codes from Git so simultaneous staged and working changes remain distinguishable. */
function label(row: Change, group: string) {
  if (row.conflict) return '冲突'
  if (row.untracked) return '新增'
  if (row.ignored) return '忽略'
  const code = group === 'index' ? row.index : row.worktree
  return ({ M: '修改', A: '新增', D: '删除', R: '重命名', C: '复制', T: '类型' })[code] ?? code
}

/** Proposes a reviewed submission and confirms every current index entry before starting Git. */
async function commit(kind: 'commit' | 'amend' | 'commit_push') {
  const current = snapshot.value
  if (!current || !msg.value.trim()) return
  if (indexPicked.value.length && staged.value.some(row => !indexPicked.value.includes(row.path))) {
    notice.value = '所选暂存项没有覆盖完整清单。请复核后选择全部暂存项，或先取消其他项的暂存。'
    return
  }
  const paths = staged.value.map(row => row.path)
  const details = paths.length ? paths.join('\n') : '沿用当前提交的暂存树'
  const dirty = props.dirty.length ? '\n\n编辑器有未保存内容，本次只提交当前暂存区版本。' : ''
  const amend = kind === 'amend' ? '\n\n修订会替换 HEAD。已推送的历史需要单独核对。' : ''
  if (!await props.confirm(actionName[kind] + '，确认下列实际暂存项？\n\n' + details + dirty + amend)) return
  if (await props.git.run(kind, { paths, message: msg.value, remote: remote.value ?? undefined, confirmed: true }, current.stamp)) {
    msg.value = ''
  }
}

/** Handles explicit local branch and remote operations with the applicable confirmation. */
async function branchAction(kind: GitAction) {
  const current = snapshot.value
  if (!current) return
  if ((kind === 'branch_switch' || kind === 'pull') && props.dirty.length) {
    notice.value = '编辑器有未保存内容，请先处理后再切换分支或拉取。'
    return
  }
  const target = kind === 'branch_create' ? newBranch.value.trim() : branch.value ?? undefined
  if (kind.startsWith('branch_') && !target) return
  const dangerous = kind === 'branch_delete'
  if (dangerous && !await props.confirm('安全删除本地分支 ' + target + '？Git 会检查是否已合并。')) return
  if (await props.git.run(kind, {
    target, renamed: kind === 'branch_rename' ? newBranch.value.trim() : undefined,
    remote: remote.value ?? undefined, confirmed: dangerous,
  }, current.stamp)) {
    if (kind === 'branch_create' || kind === 'branch_rename') newBranch.value = ''
  }
}
</script>

<template>
  <aside class="git-panel" aria-label="Git 变更">
    <div class="git-panel-controls">
      <div class="panel-heading"><h2>工作区变更</h2></div>
      <div class="git-repository-picker">
        <NSelect :value="repo" size="small" :options="repoOptions" :disabled="!!action" placeholder="选择 Git 仓库" :title="chosen?.root"
          aria-label="Git 仓库" @update:value="git.select" />
        <NButton quaternary size="small" :loading="loading" title="刷新 Git" aria-label="刷新 Git" @click="git.refresh()"><NIcon :component="RefreshCw" /></NButton>
      </div>
      <div class="git-repository-picker">
        <NInput v-model:value="filter" size="small" placeholder="筛选路径或文件名" aria-label="筛选变更">
          <template #prefix><NIcon :component="Search" /></template>
        </NInput>
        <NDropdown trigger="click" :options="[{ label: '查找仓库', key: 'discover' },
          { label: '高级 Git', key: 'advanced', disabled: repo === null }, { label: ignored ? '隐藏忽略项' : '显示忽略项', key: 'ignored' }]"
          @select="selectPanelCommand">
          <NButton quaternary size="small" aria-label="更多变更操作">⋯</NButton>
        </NDropdown>
      </div>
      <NAlert v-if="error || notice" :type="error ? 'warning' : 'info'" role="status">{{ error || notice }}</NAlert>
      <div v-if="action" class="actions" role="status">
        <BlLoading />
        <span>{{ actionName[action] }}进行中，可能正在等待系统 Git 凭据或 hooks。</span>
        <NButton size="tiny" @click="git.cancel()">取消 Git 操作</NButton>
      </div>
      <p v-if="!repos.length && !error" class="side-note">当前目录及已检查的子目录没有 Git 工作树。</p>
      <p v-if="chosen && !chosen.writable" class="side-note">当前目录是仓库的一部分。写入可在完整工作树中执行。</p>
      <template v-if="snapshot">
        <span class="git-head" :title="snapshot.head ?? '空仓库'">
          {{ snapshot.branch ?? '分离 HEAD' }} · {{ snapshot.head?.slice(0, 12) ?? '空仓库' }}
          <template v-if="snapshot.upstream"> · {{ snapshot.upstream }} ↑{{ snapshot.ahead ?? 0 }} ↓{{ snapshot.behind ?? 0 }}</template>
        </span>
        <p v-if="snapshot.operation || snapshot.limited" class="side-note">
          {{ snapshot.operation ? 'Git 操作进行中 · ' + snapshot.operation : '已达到 Git 状态显示上限' }}
        </p>
        <div v-if="workPicked.length || indexPicked.length" class="actions">
          <NButton size="tiny" :disabled="!writable || !workPicked.length" @click="git.run('stage', { paths: workPicked })">暂存所选</NButton>
          <NButton size="tiny" :disabled="!writable || !indexPicked.length" @click="git.run('unstage', { paths: indexPicked })">取消暂存所选</NButton>
        </div>
      </template>
    </div>

    <div v-if="snapshot" class="git-groups" aria-label="Git 状态清单">
      <section v-for="group in groups" v-show="group.rows.length || (group.id !== 'conflict' && group.id !== 'ignored')" :key="group.id" class="git-group">
        <h3><button type="button" :aria-expanded="!collapsed.includes(group.id)" @click="toggleGroup(group.id)">
          <NIcon :component="ChevronDown" /><span>{{ group.label }} <span class="git-group-count">{{ group.rows.length }}</span></span>
        </button></h3>
        <div v-for="row in collapsed.includes(group.id) ? [] : group.rows" :key="row.path" class="git-row">
          <NCheckbox v-if="group.id !== 'conflict' && group.id !== 'ignored'"
            :checked="(group.id === 'index' ? indexPicked : workPicked).includes(row.path)"
            :disabled="!writable" :aria-label="group.label + ' ' + row.path"
            @update:checked="checked => choose(row.path, group.id, checked)" />
          <NButton quaternary size="tiny" class="git-file" :aria-pressed="activeRow?.path === row.path && activeRow.group === group.id"
            :title="row.original ? row.original + ' → ' + row.path : row.path" @click="compare(row, group.id)">
            <template #icon><FileTypeIcon :path="row.path" /></template>
            <span class="git-file-path">
              <span class="file-name">{{ row.path.split('/').at(-1) }}</span>
              <small v-if="row.path.includes('/')" class="file-name">{{ row.path.slice(0, row.path.lastIndexOf('/')) }}</small>
            </span>
            <span class="git-kind" :data-group="group.id">{{ label(row, group.id) }}</span>
          </NButton>
          <NButton v-if="group.id === 'working' || group.id === 'untracked'" quaternary size="tiny" aria-label="暂存文件"
            title="暂存" :disabled="!writable" @click="git.run('stage', { paths: [row.path] })">+</NButton>
          <NButton v-if="group.id === 'index'" quaternary size="tiny" aria-label="取消暂存文件" title="取消暂存"
            :disabled="!writable" @click="git.run('unstage', { paths: [row.path] })">−</NButton>
        </div>
      </section>
    </div>

    <div v-if="snapshot && chosen?.writable" class="git-panel-controls git-mutations">
      <div class="git-commit-heading"><strong>提交</strong><span>{{ staged.length }} 个已暂存文件</span></div>
      <NInput v-model:value="msg" type="textarea" :rows="3" placeholder="提交消息" :maxlength="8192" />
      <div class="git-commit-options">
        <NCheckbox v-model:checked="amend" size="small" :disabled="!writable || !snapshot.head">修订上次提交</NCheckbox>
        <NButton size="tiny" quaternary :disabled="!writable || !staged.length"
          @click="indexPicked = staged.map(row => row.path)">全选暂存</NButton>
      </div>
      <div class="git-commit-actions">
        <NButton size="small" type="primary" :disabled="!writable || (!amend && !staged.length) || !msg.trim()"
          @click="commit(amend ? 'amend' : 'commit')">{{ amend ? '修订提交' : '提交' }}</NButton>
        <NButton size="small" :disabled="!writable || amend || !staged.length || !msg.trim()" @click="commit('commit_push')">提交并推送</NButton>
      </div>
      <details class="git-refs">
        <summary>分支与远程</summary>
        <NSelect v-model:value="branch" size="small" filterable :options="branchOptions" placeholder="本地分支" />
        <NInput v-model:value="newBranch" size="small" placeholder="新分支名" />
        <div class="actions">
          <NButton size="tiny" :disabled="!writable || !newBranch.trim()" @click="branchAction('branch_create')">创建</NButton>
          <NButton size="tiny" :disabled="!writable || !branch" @click="branchAction('branch_switch')">切换</NButton>
          <NButton size="tiny" :disabled="!writable || !branch || !newBranch.trim()" @click="branchAction('branch_rename')">重命名</NButton>
          <NButton size="tiny" :disabled="!writable || !branch" @click="branchAction('branch_delete')">删除</NButton>
        </div>
        <NSelect v-model:value="remote" size="small" clearable :options="remotes" placeholder="选择远程" />
        <div class="actions">
          <NButton size="tiny" :disabled="!writable || !remote" @click="branchAction('fetch')">获取</NButton>
          <NButton size="tiny" :disabled="!writable || !snapshot.upstream" @click="branchAction('pull')">快进拉取</NButton>
          <NButton size="tiny" :disabled="!writable || (!remote && !snapshot.upstream)" @click="branchAction('push')">推送</NButton>
        </div>
        <span v-if="allRemoteBranches.length" class="side-note" :title="allRemoteBranches.map(entry => entry.name).join('\n')">
          {{ allRemoteBranches.length }} 条远程跟踪分支
        </span>
      </details>
    </div>
  </aside>
</template>
