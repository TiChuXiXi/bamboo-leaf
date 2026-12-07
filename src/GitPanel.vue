<!-- Show file-selection and professional index workflows for real repository changes. -->
<script setup lang="ts">
import BlLoading from './BlLoading.vue'
import { computed, ref, shallowRef, watch } from 'vue'
import type { Component } from 'vue'
import { NAlert, NButton, NCheckbox, NDropdown, NIcon, NInput, NSelect } from 'naive-ui'
import { ArrowRight, ChevronDown, Minus, Pencil, Plus, RefreshCw, Search, TriangleAlert } from '@lucide/vue'
import FileTypeIcon from './FileTypeIcon.vue'
import { advancedLabels } from './git-advanced'
import { gitError } from './git-workspace'
import type { Change, DiffTarget, GitAction, GitWorkspace } from './git-workspace'

const props = defineProps<{
  git: GitWorkspace
  dirty: string[]
  confirm: (message: string) => Promise<boolean>
  pathFor: (path: string) => string | null
}>()
const emit = defineEmits<{
  diff: [target: DiffTarget]; open: [path: string]; advanced: []; conflict: [path: string]
  history: [path: string]; review: []; preparingCommit: [preparing: boolean]
}>()
const professional = defineModel<boolean>('professional', { required: true })
const { repos, repo, chosen, snapshot, refs, loading, ignored, error, notice, action } = props.git
const workPicked = ref<string[]>([])
const indexPicked = ref<string[]>([])
const selectedPaths = ref<string[]>([])
const msg = ref('')
const body = ref('')
const preparing = ref(false)
const rowMenu = shallowRef<{ row: Change; group: GroupId; x: number; y: number }>()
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
  else if (key === 'professional') professional.value = !professional.value
  else if (key === 'review') emit('review')
  else if (key === 'ignored') {
    ignored.value = !ignored.value
    void props.git.refresh()
  }
}
const activeRow = ref<{ path: string; group: string }>()
const remote = ref<string | null>(null)
type GroupId = 'selected' | 'index' | 'working' | 'untracked' | 'conflict' | 'ignored'
const groups = computed<Array<{ id: GroupId; label: string; rows: Change[] }>>(() => {
  const query = filter.value.trim().toLowerCase()
  const changes = (snapshot.value?.changes ?? []).filter(row => !query || row.path.toLowerCase().includes(query))
  const tracked = changes.filter(row => !row.conflict && !row.untracked && !row.ignored)
  const ordinary = [{ id: 'selected', label: '变更文件', rows: tracked }] as const
  const index = [
    { id: 'index', label: '已暂存', rows: tracked.filter(row => row.index !== '.') },
    { id: 'working', label: '未暂存', rows: tracked.filter(row => row.worktree !== '.') },
  ] as const
  return [
    ...(professional.value ? index : ordinary),
    { id: 'untracked', label: professional.value ? '未跟踪' : '未纳入版本管理', rows: changes.filter(row => row.untracked) },
    { id: 'conflict', label: '冲突', rows: changes.filter(row => row.conflict) },
    { id: 'ignored', label: '已忽略', rows: changes.filter(row => row.ignored) },
  ]
})
// Changes hidden by the text filter still count in the reviewed index and in the user's selection.
const staged = computed(() => (snapshot.value?.changes ?? []).filter(row => !row.conflict && row.index !== '.'))
const writable = computed(() => snapshot.value?.writable === true && !action.value && !loading.value && !snapshot.value?.operation && !preparing.value)
const repoOptions = computed(() => repos.value.map(entry => ({
  label: entry.id || entry.root.replaceAll('\\', '/').split('/').filter(Boolean).at(-1) || entry.root,
  value: entry.id,
})))
const remotes = computed(() => (refs.value?.remotes ?? []).map(name => ({ label: name, value: name })))
const upstream = computed(() => refs.value?.branches.find(branch => !branch.remote && branch.name === snapshot.value?.branch))
const pushDestination = computed(() => {
  const branch = snapshot.value?.branch
  if (!branch) return null
  if (upstream.value?.upstreamRemote && upstream.value.upstreamRef) {
    return { remote: upstream.value.upstreamRemote, target: upstream.value.upstreamRef.slice('refs/heads/'.length), track: false }
  }
  return remote.value ? { remote: remote.value, target: branch, track: true } : null
})
const commitCount = computed(() => professional.value ? staged.value.length : selectedPaths.value.length)
const commitMessage = computed(() => [msg.value.trim(), body.value.trim()].filter(Boolean).join('\n\n'))
const canCommit = computed(() => writable.value && !!commitMessage.value && (commitCount.value > 0 || professional.value && amend.value))
// Text and an icon distinguish changes in every theme, including custom low-saturation palettes.
const statusIcons: Record<string, Component | undefined> = {
  新增: Plus, 删除: Minus, 修改: Pencil, 重命名: ArrowRight, 冲突: TriangleAlert,
}
const fileActions = computed(() => [
  { label: '查看差异', key: 'diff' },
  { label: '文件历史', key: 'history', disabled: rowMenu.value?.row.untracked || rowMenu.value?.row.ignored },
])
const actionName: Record<GitAction, string> = {
  ...advancedLabels,
  branch_upstream: '关联远程分支',
  commit_selected: '提交', amend_selected: '修改上次提交', commit_selected_push: '提交并推送',
  stage: '暂存', unstage: '取消暂存', commit: '提交', amend: '修订提交', commit_push: '提交并推送',
  discard: '恢复工作区', remove_untracked: '移到回收站', branch_create: '创建分支', branch_switch: '切换分支',
  branch_delete: '安全删除分支', branch_rename: '重命名分支', fetch: '获取', pull: '快进拉取', push: '推送',
}

watch(repo, () => {
  remote.value = null
  selectedPaths.value = []
  workPicked.value = []
  indexPicked.value = []
  activeRow.value = undefined
  amend.value = false
  msg.value = ''
  body.value = ''
})
watch(snapshot, current => {
  if (!current) return
  const changed = current.changes
  const work = new Set(changed.filter(row => row.untracked || row.worktree !== '.').map(row => row.path))
  const index = new Set(staged.value.map(row => row.path))
  const eligible = new Set(changed.filter(row => !row.ignored && !row.conflict).map(row => row.path))
  workPicked.value = workPicked.value.filter(path => work.has(path))
  indexPicked.value = indexPicked.value.filter(path => index.has(path))
  selectedPaths.value = selectedPaths.value.filter(path => eligible.has(path))
})

/** Returns the reactive selection for this list. Ordinary checkboxes only modify window state. */
function picks(group: GroupId) {
  return !professional.value ? selectedPaths : group === 'index' ? indexPicked : workPicked
}

/** Updates the chosen paths in one group and preserves picks outside the current text filter. */
function choose(paths: string[], group: GroupId, checked: boolean) {
  const current = picks(group)
  current.value = checked
    ? [...new Set([...current.value, ...paths])]
    : current.value.filter(item => !paths.includes(item))
}

/** Opens the actual staged, working, or combined Diff for this row. Conflicts use the resolver. */
function compare(row: Change, group: GroupId) {
  if (group === 'conflict') { emit('conflict', row.path); return }
  if (group === 'ignored') {
    const path = props.pathFor(row.path)
    if (path) emit('open', path)
    return
  }
  activeRow.value = { path: row.path, group }
  const mode = group === 'index' || (group === 'selected' && row.worktree === '.') ? 'index'
    : group === 'selected' ? 'total' : 'working'
  emit('diff', { path: row.path, mode })
}

/** Selects a row. Professional rows retain their one-click head-to-index and index-to-disk previews. */
function activateRow(row: Change, group: GroupId) {
  activeRow.value = { path: row.path, group }
  if (professional.value || group === 'conflict' || group === 'ignored') compare(row, group)
}

/** Opens the file's menu at the event coordinates. No file selection or repository data changes. */
function openRowMenu(event: MouseEvent, row: Change, group: GroupId) {
  rowMenu.value = { row, group, x: event.clientX, y: event.clientY }
}

/** Dispatches a menu action on the chosen change path. Diff and history are read-only operations. */
function runFileAction(key: string) {
  const menu = rowMenu.value
  rowMenu.value = undefined
  if (!menu) return
  if (key === 'diff') compare(menu.row, menu.group)
  else if (key === 'history') emit('history', menu.row.path)
}

/** Formats a status using the matching comparison baseline. Returns the visible status word. */
function label(row: Change, group: GroupId) {
  if (row.conflict) return '冲突'
  if (row.untracked) return '新增'
  if (row.ignored) return '忽略'
  const code = group === 'index' || (group === 'selected' && row.index !== '.') ? row.index : row.worktree
  return ({ M: '修改', A: '新增', D: '删除', R: '重命名', C: '复制', T: '类型' })[code] ?? code
}

/** Reviews a single-repository commit and runs it against the exact accepted index or candidate tree. */
async function commit(push: boolean) {
  const current = snapshot.value
  const selectedRepo = repo.value
  if (!canCommit.value || !current || selectedRepo === null) return
  const useIndex = professional.value
  const amendCommit = amend.value
  const title = push ? '提交并推送' : amendCommit ? '修改上次提交' : '提交'
  const paths = useIndex ? staged.value.map(row => row.path) : [...selectedPaths.value]
  const message = commitMessage.value
  const destination = push ? pushDestination.value : null
  if (push && !destination) {
    notice.value = '请选择推送目标。游离版本可以先提交，再切换到本地分支。'
    return
  }
  if (useIndex && indexPicked.value.length && paths.some(path => !indexPicked.value.includes(path))) {
    notice.value = '请复核全部暂存文件，或先移出本次不提交的暂存文件。'
    return
  }
  /** Maps a selected Git path to the corresponding unsaved editor buffer, if present. */
  const isDirty = (path: string) => {
    const projectPath = props.pathFor(path)
    return projectPath !== null && props.dirty.includes(projectPath)
  }
  const dirty = paths.filter(isDirty)
  preparing.value = true
  // Keep editor auto-save paused from the first candidate read through confirmation and the Git write.
  emit('preparingCommit', true)
  try {
    const version = useIndex ? undefined : await props.git.previewSelection(paths, current.stamp)
    if (repo.value !== selectedRepo || snapshot.value?.stamp !== current.stamp) throw 'git_stale_snapshot'
    const pushSummary = destination ? '\n\n推送到：' + destination.remote + '/' + destination.target : ''
    const warning = dirty.length ? '\n\n这些文件有未保存内容，本次使用' + (useIndex ? '已暂存的版本' : '磁盘版本') + '：\n' + dirty.join('\n') : ''
    const rewrite = amendCommit ? '\n\n此操作会替换上次提交并改变提交编号。' : ''
    const baseline = version ? '\n\n候选内容编号：' + version.slice(0, 12) : ''
    if (!await props.confirm(title + ' · ' + (chosen.value?.root ?? selectedRepo) + '\n\n' +
      (paths.join('\n') || '沿用上次提交内容') + baseline + warning + rewrite + pushSummary)) return
    if (repo.value !== selectedRepo || paths.filter(isDirty).join('\0') !== dirty.join('\0')) throw 'git_stale_snapshot'
    const kind = useIndex ? (push ? 'commit_push' : amendCommit ? 'amend' : 'commit')
      : (push ? 'commit_selected_push' : amendCommit ? 'amend_selected' : 'commit_selected')
    await props.git.run(kind, {
      paths, message, version, remote: destination?.remote, target: destination?.target,
      options: destination ? { track: destination.track } : undefined, confirmed: true,
    }, current.stamp)
    if (props.git.lastCommitted.value) {
      msg.value = ''
      body.value = ''
      amend.value = false
    }
  } catch (error) {
    notice.value = gitError(error)
  } finally {
    preparing.value = false
    emit('preparingCommit', false)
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
        <!-- The icon slot swaps the glyph with the spinner instead of rendering the two side by side. -->
        <NButton quaternary size="small" :loading="loading" :aria-busy="loading" title="刷新 Git" aria-label="刷新 Git" @click="git.refresh(true)">
          <template #icon><NIcon :component="RefreshCw" /></template>
        </NButton>
      </div>
      <div class="git-repository-picker">
        <NInput v-model:value="filter" size="small" placeholder="筛选路径或文件名" aria-label="筛选变更">
          <template #prefix><NIcon :component="Search" /></template>
        </NInput>
        <NDropdown trigger="click" :options="[{ label: '查找仓库', key: 'discover' },
          { label: professional ? '按文件选择提交' : '显示暂存区', key: 'professional' },
          { label: '变更审阅', key: 'review', disabled: repo === null }, { label: ignored ? '隐藏忽略项' : '显示忽略项', key: 'ignored' }]"
          @select="selectPanelCommand">
          <NButton quaternary size="small" aria-label="更多变更操作">⋯</NButton>
        </NDropdown>
      </div>
      <NAlert v-if="error || notice" :type="error ? 'warning' : 'info'" role="status">{{ error || notice }}</NAlert>
      <div v-if="preparing && !action" class="actions" role="status"><BlLoading size="small" />核对提交内容</div>
      <div v-if="action" class="actions" role="status">
        <BlLoading />
        <span>{{ actionName[action] }}进行中，可能正在等待系统 Git 凭据或 hooks。</span>
        <NButton size="tiny" @click="git.cancel()">取消 Git 操作</NButton>
      </div>
      <p v-if="!repos.length && !error" class="side-note">当前目录及已检查的子目录没有 Git 工作树。</p>
      <p v-if="chosen && !chosen.writable" class="side-note">当前目录是仓库的一部分。写入可在完整工作树中执行。</p>
      <template v-if="snapshot">
        <span class="git-head" :title="snapshot.head ?? '空仓库'">
          {{ snapshot.branch ?? '未处于分支' }} · {{ snapshot.head?.slice(0, 12) ?? '空仓库' }}
          <template v-if="snapshot.upstream"> · {{ snapshot.upstream }} ↑{{ snapshot.ahead ?? 0 }} ↓{{ snapshot.behind ?? 0 }}</template>
        </span>
        <p v-if="snapshot.operation || snapshot.limited" class="side-note">
          {{ snapshot.operation ? 'Git 操作进行中 · ' + snapshot.operation : '已达到 Git 状态显示上限' }}
        </p>
        <NButton v-if="snapshot.operation" size="tiny" quaternary @click="emit('advanced')">处理进行中的操作</NButton>
        <div v-if="professional && (workPicked.length || indexPicked.length)" class="actions">
          <NButton size="tiny" :disabled="!writable || !workPicked.length" @click="git.run('stage', { paths: workPicked })">暂存所选</NButton>
          <NButton size="tiny" :disabled="!writable || !indexPicked.length" @click="git.run('unstage', { paths: indexPicked })">取消暂存所选</NButton>
        </div>
      </template>
    </div>

    <div v-if="snapshot" class="git-groups" aria-label="Git 状态清单">
      <section v-for="group in groups" v-show="group.rows.length || (group.id !== 'conflict' && group.id !== 'ignored')" :key="group.id" class="git-group">
        <h3>
          <NCheckbox v-if="group.rows.length && group.id !== 'conflict' && group.id !== 'ignored'"
            :checked="group.rows.every(row => picks(group.id).value.includes(row.path))"
            :indeterminate="group.rows.some(row => picks(group.id).value.includes(row.path)) && !group.rows.every(row => picks(group.id).value.includes(row.path))"
            :aria-label="'全选 ' + group.label" :disabled="!writable"
            @update:checked="checked => choose(group.rows.map(row => row.path), group.id, checked)" />
          <button type="button" :aria-expanded="!collapsed.includes(group.id)" @click="toggleGroup(group.id)">
          <NIcon :component="ChevronDown" /><span>{{ group.label }} <span class="git-group-count">{{ group.rows.length }}</span></span>
        </button></h3>
        <div v-for="row in collapsed.includes(group.id) ? [] : group.rows" :key="row.path" class="git-row"
          @contextmenu.prevent="openRowMenu($event, row, group.id)">
          <NCheckbox v-if="group.id !== 'conflict' && group.id !== 'ignored'"
            :checked="picks(group.id).value.includes(row.path)"
            :disabled="!writable" :aria-label="group.label + ' ' + row.path"
            @update:checked="checked => choose([row.path], group.id, checked)" />
          <NButton quaternary size="tiny" class="git-file" :aria-pressed="activeRow?.path === row.path && activeRow.group === group.id"
            :title="row.original ? row.original + ' → ' + row.path : row.path" @click="activateRow(row, group.id)" @dblclick="compare(row, group.id)" @keydown.enter.stop="compare(row, group.id)">
            <template #icon><FileTypeIcon :path="row.path" /></template>
            <span class="git-file-path">
              <span class="file-name">{{ row.path.split('/').at(-1) }}</span>
              <small v-if="row.path.includes('/')" class="file-name">{{ row.path.slice(0, row.path.lastIndexOf('/')) }}</small>
            </span>
            <span class="git-kind" :data-group="group.id" :data-status="label(row, group.id)">
              <NIcon v-if="statusIcons[label(row, group.id)]" aria-hidden="true"
                :component="statusIcons[label(row, group.id)]" />{{ label(row, group.id) }}
            </span>
            <small v-if="!professional && row.index !== '.' && !row.conflict" class="side-note">已暂存</small>
          </NButton>
          <NButton v-if="professional && (group.id === 'working' || group.id === 'untracked')" quaternary size="tiny" aria-label="暂存文件"
            title="暂存" :disabled="!writable" @click="git.run('stage', { paths: [row.path] })">+</NButton>
          <NButton v-if="group.id === 'index'" quaternary size="tiny" aria-label="取消暂存文件" title="取消暂存"
            :disabled="!writable" @click="git.run('unstage', { paths: [row.path] })">−</NButton>
        </div>
      </section>
    </div>

    <div v-if="snapshot && chosen?.writable" class="git-panel-controls git-mutations">
      <div class="git-commit-heading"><strong>提交</strong><span>{{ professional ? commitCount + ' 个已暂存文件' : '本次提交 ' + commitCount + ' 个文件' }}</span></div>
      <NInput v-model:value="msg" placeholder="提交说明" aria-label="提交说明" :maxlength="512" />
      <details class="git-refs">
        <summary>正文与提交选项</summary>
        <NInput v-model:value="body" type="textarea" :rows="2" placeholder="提交正文（可选）" aria-label="提交正文" :maxlength="7000" />
        <NCheckbox v-model:checked="amend" size="small" :disabled="!writable || !snapshot.head">修改上次提交</NCheckbox>
        <NButton v-if="professional" size="tiny" quaternary :disabled="!writable || !staged.length"
          @click="indexPicked = staged.map(row => row.path)">全选暂存</NButton>
      </details>
      <NSelect v-if="!snapshot.upstream && snapshot.branch && remotes.length" v-model:value="remote"
        size="small" clearable :options="remotes" placeholder="选择推送目标" aria-label="提交后的推送目标" />
      <div class="git-commit-actions">
        <NButton size="small" type="primary" :disabled="!canCommit" @click="commit(false)">{{ amend ? '修改上次提交' : '提交' }}</NButton>
        <NButton size="small" :disabled="!canCommit || amend || !pushDestination" @click="commit(true)">提交并推送</NButton>
      </div>
    </div>
    <NDropdown trigger="manual" :options="fileActions" :show="!!rowMenu" :x="rowMenu?.x" :y="rowMenu?.y"
      @clickoutside="rowMenu = undefined" @select="runFileAction" />
  </aside>
</template>
