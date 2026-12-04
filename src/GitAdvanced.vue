<script setup lang="ts">
import BlLoading from './BlLoading.vue'
// Present explicit advanced Git actions and refresh their real state after each mutation.
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { NAlert, NButton, NCheckbox, NInput, NInputNumber, NModal, NSelect } from 'naive-ui'
import { advancedLabels, advancedRead, dangerRemoteActions } from './git-advanced'
import type { AdvancedAction, AdvancedOptions, AdvancedPane, Overview } from './git-advanced'
import { cancelHistory, historyRead } from './git-history'
import type { ChangeSet, HistoryChange, RevisionDiff } from './git-history'
import { gitError } from './git-workspace'
import type { GitWorkspace } from './git-workspace'

const props = defineProps<{
  git: GitWorkspace
  dirty: string[]
  source?: string
  pane?: AdvancedPane
  generation: number
  confirm: (message: string) => Promise<boolean>
}>()
const emit = defineEmits<{ close: []; diff: [target: RevisionDiff]; conflict: [path: string] }>()
const { repo, snapshot, refs, action, notice } = props.git
const data = shallowRef<Overview>()
const loading = ref(false)
const error = ref('')
const pane = computed(() => props.pane ?? 'operations')
const title = computed(() => {
  if (pane.value === 'refs') return '分支管理'
  if (pane.value === 'tags') return '标签管理'
  if (pane.value === 'remotes') return '管理远程仓库'
  if (pane.value === 'operations') return '高级 Git'
  if (pane.value === 'stash') return 'Stash'
  return advancedLabels[pane.value]
})
const source = ref(props.source ?? '')
const selectedRef = ref<string | null>(null)
const name = ref('')
const mainline = ref<number | null>(null)
const mode = ref<'configured' | 'ff' | 'merge' | 'rebase'>('configured')
const stashSelector = ref<string | null>(null)
const stashMessage = ref('')
const includeUntracked = ref(false)
const restoreIndex = ref(false)
const stashCompare = shallowRef<ChangeSet>()
const tagName = ref('')
const tagMessage = ref('')
const selectedTag = ref<string | null>(null)
const remote = ref<string | null>(null)
const remoteName = ref('')
const remoteUrl = ref('')
const favored = ref<string[]>([])
let generation = 0
let comparisonRequest = 0
let reloadPending = false

const conflicts = computed(() => snapshot.value?.changes.filter(row => row.conflict) ?? [])
const allowed = computed(() => snapshot.value?.writable === true && !action.value && !props.git.loading.value)
const ordinary = computed(() => allowed.value && !snapshot.value?.operation)
const activeOperation = computed(() => snapshot.value?.operation ?? '')
const continuing = computed(() => ['merge', 'rebase', 'cherry-pick', 'revert'].includes(activeOperation.value))
const stash = computed(() => data.value?.stash.find(item => item.selector === stashSelector.value))
const tag = computed(() => data.value?.tags.find(item => item.name === selectedTag.value))
const pickedBranch = computed(() => refs.value?.branches.find(item => refName(item.name, item.remote) === selectedRef.value))
const remoteBranch = computed(() => {
  const picked = pickedBranch.value
  const name = remote.value
  if (!name || !picked?.remote || !picked.name.startsWith(name + '/') || picked.name.endsWith('/HEAD')) return null
  return { name: picked.name.slice(name.length + 1), oid: picked.oid }
})
const referenceOptions = computed(() => {
  const branches = refs.value?.branches ?? []
  const local = branches.filter(item => !item.remote)
  const remotes = branches.filter(item => item.remote)
  const tags = data.value?.tags ?? []
  return [
    { type: 'group' as const, key: 'local', label: '本地分支', children: local.map(item => ({
      label: (favored.value.includes(item.name) ? '★ ' : '') + item.name + (item.checkedOut ? ' · 已检出' : ''),
      value: refName(item.name, false),
    })) },
    { type: 'group' as const, key: 'remote', label: '远程跟踪分支', children: remotes.map(item => ({ label: item.name, value: refName(item.name, true) })) },
    { type: 'group' as const, key: 'tag', label: '标签', children: tags.map(item => ({ label: item.name, value: 'refs/tags/' + item.name })) },
  ]
})
const remoteOptions = computed(() => (data.value?.remotes ?? []).map(item => ({ label: item.name, value: item.name })))
const displayedRemote = computed(() => data.value?.remotes.find(item => item.name === remote.value))
const stashOptions = computed(() => (data.value?.stash ?? []).map(item => ({ label: item.selector + ' · ' + item.message, value: item.selector })))
const tagOptions = computed(() => (data.value?.tags ?? []).map(item => ({ label: item.name + (item.annotated ? ' · 附注' : ''), value: item.name })))
const operationText: Record<string, string> = { merge: '合并', rebase: '变基', 'cherry-pick': '拣选', revert: '反向提交', am: '应用邮件补丁' }

/** Builds the fully qualified reference from an already loaded native branch record. */
function refName(value: string, fromRemote: boolean) { return (fromRemote ? 'refs/remotes/' : 'refs/heads/') + value }

/** Returns the per-repository preference key for favorite branch names. */
function preferenceKey() { return 'code-workspace.favorite-branches.' + (props.git.chosen.value?.root ?? '') }

/** Restores the names saved for this repository. Invalid legacy values are ignored. */
function readFavorites() {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(preferenceKey()) ?? '[]')
    favored.value = Array.isArray(saved) ? saved.filter((item): item is string => typeof item === 'string').slice(0, 100) : []
  } catch { favored.value = [] }
}

/** Toggles one favorite reference in the workbench profile without changing Git. */
function toggleFavorite() {
  const branch = pickedBranch.value
  if (!branch || branch.remote) return
  favored.value = favored.value.includes(branch.name) ? favored.value.filter(name => name !== branch.name)
    : [...favored.value, branch.name].slice(-100)
  try { localStorage.setItem(preferenceKey(), JSON.stringify(favored.value)) } catch { /* The active selection still works. */ }
}

/** Reads the current reflog and refs for this modal and discards results after a repo change. */
async function reload() {
  const selected = repo.value
  if (selected === null) return
  if (loading.value || action.value) { reloadPending = true; return }
  reloadPending = false
  const id = ++generation
  loading.value = true
  error.value = ''
  try {
    const result = await advancedRead(selected, 'overview', {})
    if (id === generation) {
      if (stash.value && !result.stash.some(known => known.oid === stash.value?.oid && known.selector === stashSelector.value)) {
        stashSelector.value = null
        stashCompare.value = undefined
      }
      data.value = result
    }
  } catch (failure) {
    if (id === generation) error.value = gitError(failure)
  } finally {
    if (id === generation) {
      loading.value = false
      if (reloadPending && !action.value) void reload()
    }
  }
}

const changesWorktree = new Set<AdvancedAction>(['merge', 'rebase', 'cherry_pick', 'revert', 'advanced_continue', 'advanced_abort',
  'advanced_skip', 'stash_save', 'stash_apply', 'stash_pop', 'tag_checkout', 'branch_track', 'pull_strategy'])

/** Confirms the selected target and reviewed state, then uses the shared Git write pipeline. */
async function perform(kind: AdvancedAction, fields: {
  target?: string; message?: string; remote?: string; options?: AdvancedOptions
} = {}, details = '') {
  const reviewed = snapshot.value
  const selected = repo.value
  if (!reviewed || selected === null || !allowed.value) return false
  if (changesWorktree.has(kind) && props.dirty.length) {
    error.value = '编辑器有未保存内容。先保存或关闭相关标签，再执行此工作区操作。'
    return false
  }
  const target = fields.target ?? fields.remote ?? ''
  const text = advancedLabels[kind] + (target ? ' · ' + target : '') + '\n当前工作树 ' +
    (reviewed.branch ?? '分离 HEAD') + ' · ' + (reviewed.head?.slice(0, 12) ?? '空仓库') +
    (details ? '\n\n' + details : '') + '\n\n确认执行？'
  if (!(await props.confirm(text)) || props.git.repo.value !== selected) return false
  const success = await props.git.run(kind, { ...fields, confirmed: true }, reviewed.stamp)
  void reload()
  return success
}

/** Submits an integration operation using the displayed full reference or commit and explicit parent. */
function integrate(kind: 'merge' | 'rebase' | 'cherry_pick' | 'revert') {
  return perform(kind, { target: source.value.trim(), options: { number: mainline.value ?? undefined } },
    'Git 会使用此版本和当前工作树执行操作。出现冲突时，可在冲突列表中解决。')
}

/** Applies a local-branch action using a reviewed snapshot and the existing Git write pipeline. */
async function manageBranch(kind: 'branch_create' | 'branch_switch' | 'branch_rename' | 'branch_delete') {
  const current = snapshot.value
  const chosen = pickedBranch.value
  if (!current || !ordinary.value || (kind !== 'branch_create' && (!chosen || chosen.remote))) return
  const nextName = name.value.trim()
  const target = kind === 'branch_create' ? nextName : chosen?.name
  if (!target || (kind === 'branch_rename' && !nextName)) return
  if (kind === 'branch_switch' && props.dirty.length) {
    error.value = '请先处理未保存文件，再切换分支。'
    return
  }
  const repository = repo.value
  const deleting = kind === 'branch_delete'
  if (deleting && !(await props.confirm('安全删除本地分支 ' + target + '？Git 会检查是否已合并。'))) return
  if (repository !== repo.value) return
  if (await props.git.run(kind, {
    target, renamed: kind === 'branch_rename' ? nextName : undefined, confirmed: deleting,
  }, current.stamp)) {
    name.value = ''
    void reload()
  }
}

/** Continues, skips or aborts only the exact operation observed in the status. */
function step(kind: 'advanced_continue' | 'advanced_abort' | 'advanced_skip') {
  return perform(kind, { options: { expected: activeOperation.value } }, kind === 'advanced_continue'
    ? '使用当前已解决并暂存的内容继续。'
    : 'Git 会放弃当前操作或提交的处理结果。请确认期间的磁盘修改可以丢弃。')
}

/** Sends the selected stash identity so a shifted reflog entry cannot be silently used. */
function changeStash(kind: 'stash_save' | 'stash_apply' | 'stash_pop' | 'stash_drop') {
  if (kind === 'stash_save') return perform(kind, { message: stashMessage.value, options: { includeUntracked: includeUntracked.value } },
    includeUntracked.value ? '暂存、工作区以及未跟踪文件将收入 Stash。' : '暂存及工作区改动将收入 Stash。未跟踪文件保留。')
  const entry = stash.value
  if (!entry) return
  return perform(kind, { target: entry.selector, options: { expected: entry.oid, restoreIndex: restoreIndex.value } },
    entry.oid + '\n' + (kind === 'stash_pop' ? '应用成功后才会移除该条目。冲突会保留条目。' :
      kind === 'stash_drop' ? '删除选中的本地 Stash 记录。' : '应用该条目并保留原记录。'))
}

/** Loads real working, index or untracked stash comparison paths from Git commit trees. */
async function compareStash(layer: 'work' | 'index' | 'untracked') {
  const entry = stash.value
  const selected = repo.value
  if (!entry || selected === null) return
  const id = ++comparisonRequest
  error.value = ''
  try {
    const base = entry.parents[0]
    const object = layer === 'work' ? entry.oid : layer === 'index' ? entry.parents[1] : entry.parents[2]
    if (!base || !object) return
    const result = layer === 'untracked'
      ? (await historyRead(selected, 'detail', { oid: object, parent: null })).changes
      : await historyRead(selected, 'compare', { left: base, right: object, mergeBase: false })
    if (id === comparisonRequest) stashCompare.value = result
  } catch (failure) { if (id === comparisonRequest) error.value = gitError(failure) }
}

/** Opens a scoped read-only Git comparison whose paths and versions came from the stash trees. */
function openStashDiff(file: HistoryChange) {
  if (!stashCompare.value || repo.value === null) return
  const { left, right } = stashCompare.value
  emit('diff', { repository: repo.value, left, right, oldPath: file.old_path, path: file.path })
}

/** Validates the displayed tag intent and passes its reviewed object or explicit remote. */
function tagAction(kind: 'tag_create' | 'tag_checkout' | 'tag_delete' | 'tag_push' | 'tag_delete_remote') {
  const target = kind === 'tag_create' ? tagName.value.trim() : tag.value?.name
  if (!target) return
  return perform(kind, { target, remote: remote.value ?? undefined, message: tagMessage.value,
    options: { source: source.value.trim() || undefined, expected: tag.value?.oid } },
    (kind === 'tag_push' || kind === 'tag_delete_remote') ? '远程 ' + remote.value :
      kind === 'tag_checkout' ? '切换到该提交的分离 HEAD。' : '')
}

/** Applies a remote configuration edit to the named destination without displaying credentials. */
function configureRemote(kind: 'remote_add' | 'remote_edit' | 'remote_remove') {
  const target = kind === 'remote_add' ? remoteName.value.trim() : remote.value
  if (!target) return
  return perform(kind, { remote: target, options: { source: remoteUrl.value.trim() } },
    kind === 'remote_remove' ? '移除本地远程配置及相关跟踪引用。' : '地址由 Git 保存在此仓库的配置。')
}

/** Applies a remote mutation using the exact object from the displayed remote tracking branch. */
function forceRemote(kind: 'push_lease' | 'branch_delete_remote') {
  const branch = remoteBranch.value
  if (!branch || !remote.value) return
  return perform(kind, { target: branch.name, remote: remote.value, options: { expected: branch.oid } },
    '远程 ' + remote.value + ' · 当前跟踪提交 ' + branch.oid + '\n如果服务器引用已变化，Git 会拒绝操作。')
}

watch(repo, () => {
  generation++
  loading.value = false
  data.value = undefined
  stashSelector.value = null
  selectedRef.value = null
  selectedTag.value = null
  remote.value = null
  readFavorites()
  void reload()
}, { immediate: true })
watch(() => props.generation, () => { void reload() })
watch(action, active => { if (!active && reloadPending) void reload() })
watch(stashSelector, () => { comparisonRequest++; stashCompare.value = undefined; cancelHistory('compare', 'detail') })
onBeforeUnmount(() => { generation++; comparisonRequest++; cancelHistory('compare', 'detail') })
</script>

<template>
  <NModal :show="true" preset="card" :title="title" class="git-advanced-dialog"
    :mask-closable="false" :close-on-esc="!action" @update:show="!action && emit('close')">
    <NAlert v-if="error || notice" :type="error ? 'warning' : 'info'" role="status">{{ error || notice }}</NAlert>
    <div v-if="action" class="actions">
      <BlLoading size="small" /><span>{{ advancedLabels[action as AdvancedAction] ?? 'Git 操作' }}进行中</span>
      <NButton v-if="dangerRemoteActions.has(action as AdvancedAction)" size="tiny" @click="git.cancel()">取消 Git 操作</NButton>
    </div>
    <section v-if="pane === 'operations' || pane === 'merge' || pane === 'rebase' || pane === 'cherry_pick' || pane === 'revert'" class="advanced-group">
        <div v-if="activeOperation || conflicts.length" class="advanced-group">
          <strong>{{ activeOperation ? '进行中 · ' + (operationText[activeOperation] ?? activeOperation) : '冲突文件' }}</strong>
          <p class="side-note">{{ conflicts.length }} 个待解决文件</p>
          <div class="advanced-list">
            <NButton v-for="row in conflicts" :key="row.path" quaternary size="small" @click="emit('conflict', row.path)">
              {{ row.index }}{{ row.worktree }} · {{ row.path }}
            </NButton>
          </div>
          <div v-if="continuing" class="actions">
            <NButton size="small" :disabled="!allowed || !!conflicts.length" @click="step('advanced_continue')">继续操作</NButton>
            <NButton v-if="activeOperation !== 'merge'" size="small" :disabled="!allowed" @click="step('advanced_skip')">跳过当前提交</NButton>
            <NButton size="small" :disabled="!allowed" @click="step('advanced_abort')">中止操作</NButton>
          </div>
        </div>
        <div class="advanced-group">
          <NSelect v-model:value="selectedRef" filterable :options="referenceOptions" placeholder="选择来源引用"
            @update:value="value => source = value ?? ''" />
          <NInput v-model:value="source" aria-label="操作来源" placeholder="完整提交 Hash 或选定引用" />
          <div class="actions">
            <NButton v-if="pane === 'operations' || pane === 'merge'" size="small" :disabled="!ordinary || !source" @click="integrate('merge')">合并</NButton>
            <NButton v-if="pane === 'operations' || pane === 'rebase'" size="small" :disabled="!ordinary || !source" @click="integrate('rebase')">变基</NButton>
            <NButton v-if="pane === 'operations' || pane === 'cherry_pick'" size="small" :disabled="!ordinary || !source" @click="integrate('cherry_pick')">拣选提交</NButton>
            <NButton v-if="pane === 'operations' || pane === 'revert'" size="small" :disabled="!ordinary || !source" @click="integrate('revert')">反向提交</NButton>
            <NInputNumber v-if="pane !== 'merge' && pane !== 'rebase'" v-model:value="mainline" :min="1" :precision="0"
              placeholder="合并提交的主线父序号" />
          </div>
        </div>
    </section>
    <section v-else-if="pane === 'stash'">
        <div class="advanced-group">
          <NInput v-model:value="stashMessage" placeholder="Stash 说明" />
          <div class="actions">
            <NCheckbox v-model:checked="includeUntracked">包含未跟踪文件</NCheckbox>
            <NButton size="small" :disabled="!ordinary" @click="changeStash('stash_save')">保存 Stash</NButton>
          </div>
          <NSelect v-model:value="stashSelector" :options="stashOptions" placeholder="选择 Stash" />
          <template v-if="stash">
            <span class="side-note" :title="stash.oid">{{ stash.date }} · {{ stash.oid.slice(0, 12) }} · {{ stash.message }}</span>
            <div class="actions">
              <NButton size="small" @click="compareStash('work')">查看工作区差异</NButton>
              <NButton size="small" @click="compareStash('index')">查看暂存差异</NButton>
              <NButton v-if="stash.parents.length > 2" size="small" @click="compareStash('untracked')">查看未跟踪文件</NButton>
            </div>
            <div class="actions">
              <NCheckbox v-model:checked="restoreIndex">恢复原暂存状态</NCheckbox>
              <NButton size="small" :disabled="!ordinary" @click="changeStash('stash_apply')">应用 Stash</NButton>
              <NButton size="small" :disabled="!ordinary" @click="changeStash('stash_pop')">弹出 Stash</NButton>
              <NButton size="small" :disabled="!ordinary" @click="changeStash('stash_drop')">删除 Stash</NButton>
            </div>
          </template>
          <div v-if="stashCompare" class="advanced-list">
            <NButton v-for="item in stashCompare.files.slice(0, 128)" :key="item.path ?? item.old_path ?? ''"
              size="small" quaternary @click="openStashDiff(item)">{{ item.code }} · {{ item.path ?? item.old_path }}</NButton>
            <span v-if="!stashCompare.files.length" class="side-note">该版本没有文件差异</span>
          </div>
        </div>
    </section>
    <section v-else-if="pane === 'refs'" class="advanced-group">
            <strong>分支</strong>
            <NSelect v-model:value="selectedRef" :options="referenceOptions" filterable placeholder="选择引用"
              @update:value="value => source = value ?? ''" />
            <NInput v-model:value="name" placeholder="新分支名称" />
            <div class="actions">
              <NButton size="tiny" :disabled="!ordinary || !name.trim()" @click="manageBranch('branch_create')">新建分支</NButton>
              <NButton size="tiny" :disabled="!ordinary || !pickedBranch || pickedBranch.remote || pickedBranch.checkedOut"
                @click="manageBranch('branch_switch')">切换分支</NButton>
              <NButton size="tiny" :disabled="!ordinary || !pickedBranch || pickedBranch.remote || !name.trim()"
                @click="manageBranch('branch_rename')">重命名分支</NButton>
              <NButton size="tiny" :disabled="!ordinary || !pickedBranch || pickedBranch.remote || pickedBranch.checkedOut"
                @click="manageBranch('branch_delete')">安全删除</NButton>
            </div>
            <div class="actions">
              <NButton size="tiny" :disabled="!ordinary || !name || !source"
                @click="perform('branch_at', { target: name.trim(), options: { source: source.trim() } })">从版本创建分支</NButton>
              <NButton size="tiny" :disabled="!ordinary || !name || !pickedBranch?.remote"
                @click="perform('branch_track', { target: name.trim(), options: { source: source.trim() } })">跟踪远程分支</NButton>
              <NButton size="tiny" :disabled="!pickedBranch || pickedBranch.remote" @click="toggleFavorite">切换收藏</NButton>
              <NButton size="tiny" :disabled="!ordinary || !pickedBranch || pickedBranch.remote || pickedBranch.checkedOut"
                @click="pickedBranch && perform('branch_delete_force', { target: pickedBranch.name, options: { expected: pickedBranch.oid } }, '删除本地引用，可能丢失尚未合并的提交入口。')">强制删除本地分支</NButton>
            </div>
    </section>
    <section v-else-if="pane === 'tags'" class="advanced-group">
            <NSelect v-model:value="remote" :options="remoteOptions" clearable placeholder="选择远程以推送或删除远程标签" />
            <NInput v-model:value="tagName" placeholder="新标签名" />
            <NInput v-model:value="tagMessage" placeholder="附注说明，留空为轻量标签" />
            <div class="actions"><NButton size="tiny" :disabled="!ordinary || !tagName" @click="tagAction('tag_create')">创建标签</NButton></div>
            <NSelect v-model:value="selectedTag" :options="tagOptions" filterable placeholder="选择标签" />
            <div class="actions">
              <NButton size="tiny" :disabled="!ordinary || !tag" @click="tagAction('tag_checkout')">检出标签</NButton>
              <NButton size="tiny" :disabled="!ordinary || !tag" @click="tagAction('tag_delete')">删除本地标签</NButton>
              <NButton size="tiny" :disabled="!ordinary || !tag || !remote" @click="tagAction('tag_push')">推送标签</NButton>
              <NButton size="tiny" :disabled="!ordinary || !tag || !remote" @click="tagAction('tag_delete_remote')">删除远程标签</NButton>
            </div>
    </section>
    <section v-else-if="pane === 'remotes'" class="advanced-group">
            <div class="remote-table" aria-label="远程仓库名称与地址">
              <NButton v-for="item in data?.remotes ?? []" :key="item.name" quaternary size="small"
                :aria-pressed="remote === item.name" :title="item.fetch" @click="remote = item.name; remoteUrl = item.fetch">
                <strong>{{ item.name }}</strong><span class="remote-address">{{ item.fetch }}</span>
              </NButton>
            </div>
            <NSelect v-model:value="selectedRef" :options="referenceOptions" filterable clearable placeholder="选择远程分支" />
            <NSelect v-model:value="remote" :options="remoteOptions" clearable placeholder="选择已配置远程" />
            <span v-if="displayedRemote" class="side-note remote-address" :title="displayedRemote.fetch">获取 {{ displayedRemote.fetch }}</span>
            <span v-if="displayedRemote" class="side-note remote-address" :title="displayedRemote.push">推送 {{ displayedRemote.push }}</span>
            <span v-if="data?.lastFetch" class="side-note">最近 Fetch {{ new Date(data.lastFetch * 1000).toLocaleString() }}</span>
            <NInput v-model:value="remoteName" placeholder="新远程名称" />
            <NInput v-model:value="remoteUrl" placeholder="远程地址或绝对路径" />
            <div class="actions">
              <NButton size="tiny" :disabled="!ordinary || !remoteName || !remoteUrl" @click="configureRemote('remote_add')">添加远程</NButton>
              <NButton size="tiny" :disabled="!ordinary || !remote || !remoteUrl" @click="configureRemote('remote_edit')">编辑远程</NButton>
              <NButton size="tiny" :disabled="!ordinary || !remote" @click="configureRemote('remote_remove')">删除远程</NButton>
            </div>
            <NSelect v-model:value="mode" :options="[{ label: '使用 Git 配置', value: 'configured' }, { label: '仅快进', value: 'ff' }, { label: '合并', value: 'merge' }, { label: '变基', value: 'rebase' }]" />
            <div class="actions">
              <NButton size="tiny" :disabled="!ordinary || !snapshot?.upstream"
                @click="perform('pull_strategy', { options: { strategy: mode } }, '使用当前上游与所选更新策略。')">拉取上游</NButton>
              <NButton size="tiny" :disabled="!ordinary || !remoteBranch || !snapshot?.branch" @click="forceRemote('push_lease')">带租约强制推送</NButton>
              <NButton size="tiny" :disabled="!ordinary || !remoteBranch" @click="forceRemote('branch_delete_remote')">删除远程分支</NButton>
            </div>
    </section>
    <div class="actions">
      <NButton size="tiny" quaternary :loading="loading" @click="reload">刷新高级 Git</NButton>
    </div>
  </NModal>
</template>
