<!-- Show the current worktree and explicit targets for fetch, pull, push and synchronization review. -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NAlert, NButton, NCheckbox, NModal, NSelect } from 'naive-ui'
import BlLoading from './BlLoading.vue'
import { remoteBranch } from './git-branches'
import type { GitWorkspace } from './git-workspace'

const props = defineProps<{
  mode: 'fetch' | 'pull' | 'push' | 'inspect'
  git: GitWorkspace
  dirty: boolean
  confirm: (message: string) => Promise<boolean>
}>()
const emit = defineEmits<{ close: []; settings: []; history: [include: string, exclude: string]; merge: [] }>()
const titles = { fetch: '获取远程信息', pull: '拉取更新', push: '推送提交', inspect: '查看待同步提交' }
const { repo, refs, snapshot, notice, action, loading, chosen } = props.git
const remote = ref<string | null>(null)
const target = ref<string | null>(null)
const strategy = ref('ff')
const link = ref(false)
const error = ref('')
const currentBranch = computed(() => refs.value?.branches.find(item => !item.remote && item.name === snapshot.value?.branch))
const upstream = computed(() => currentBranch.value?.upstreamRemote && currentBranch.value.upstreamRef
  ? { remote: currentBranch.value.upstreamRemote, target: currentBranch.value.upstreamRef.slice('refs/heads/'.length) }
  : null)
const locked = computed(() => !!loading.value || !!action.value || !snapshot.value?.writable)
const clean = computed(() => !props.dirty && !snapshot.value?.changes.some(row => !row.ignored))
const linked = computed(() => !!upstream.value)
const remotes = computed(() => refs.value?.remotes ?? [])
const remoteOptions = computed(() => remotes.value.map(name => ({ label: name, value: name })))
const branches = computed(() => (refs.value?.branches ?? []).flatMap(branch => {
  const item = remoteBranch(branch, remotes.value)
  return item && item.remote === remote.value ? [{ value: item.target, label: item.target, oid: branch.oid }] : []
}))
const branchOptions = computed(() => {
  const available = branches.value.map(({ value, label }) => ({ value, label }))
  const local = snapshot.value?.branch
  if (props.mode === 'push' && local && !available.some(item => item.value === local)) {
    available.unshift({ value: local, label: local + '（新远程分支）' })
  }
  if (upstream.value?.remote === remote.value && upstream.value?.target && !available.some(item => item.value === upstream.value?.target)) {
    available.push({ value: upstream.value.target, label: upstream.value.target + '（本地暂无跟踪记录）' })
  }
  return available
})
const chosenRef = computed(() => remote.value && target.value ? 'refs/remotes/' + remote.value + '/' + target.value : null)
const localRef = computed(() => snapshot.value?.branch ? 'refs/heads/' + snapshot.value.branch : null)
const compareReady = computed(() => !!localRef.value && !!chosenRef.value && branches.value.some(item => item.value === target.value))
const eligible = computed(() => {
  if (locked.value || !remote.value) return false
  if (props.mode === 'fetch') return true
  if (!snapshot.value?.branch || snapshot.value.operation || !target.value) return false
  return props.mode === 'push' || clean.value
})

/** Chooses a remote and its authorized default target without guessing at an existing branch. */
function chooseRemote(value: string | null) {
  remote.value = value
  target.value = value && upstream.value?.remote === value ? upstream.value.target
    : props.mode === 'push' ? snapshot.value?.branch ?? null : null
}

/** Restores the observed association on opening and whenever the repository identity changes. */
function reset() {
  const configured = upstream.value?.remote
  chooseRemote(configured && remotes.value.includes(configured) ? configured : remotes.value.length === 1 ? remotes.value[0]! : null)
  link.value = !linked.value
}

/** Opens an outgoing or incoming history range with the opposite tip excluded. */
function inspect(incoming: boolean) {
  if (!compareReady.value || !localRef.value || !chosenRef.value) return
  emit('history', incoming ? chosenRef.value : localRef.value, incoming ? localRef.value : chosenRef.value)
}

/** Confirms the reviewed target then runs only the selected native operation. */
async function run() {
  const state = snapshot.value
  const repository = repo.value
  const selectedRemote = remote.value
  const selectedTarget = target.value
  if (!eligible.value || !state || repository === null || !selectedRemote) return
  error.value = ''
  if (props.mode === 'fetch') {
    await props.git.run('fetch', { remote: selectedRemote }, state.stamp)
    return
  }
  if (!selectedTarget || props.mode === 'inspect') return
  const selectedStrategy = strategy.value
  const associate = link.value
  const establish = props.mode === 'pull' && !linked.value
  const title = establish ? '关联远程分支' : titles[props.mode]
  const direction = props.mode === 'pull'
    ? selectedRemote + '/' + selectedTarget + ' → ' + state.branch
    : state.branch + ' → ' + selectedRemote + '/' + selectedTarget
  const description = props.mode === 'pull' && !establish
    ? '\n\n' + ({
      ff: '仅在本地与远程没有分叉时更新。',
      merge: '使用合并整合提交，可能需要解决冲突。',
      rebase: '将本地提交重新应用到远程版本，提交编号可能改变。',
      configured: '采用仓库的 Git 配置，可能执行合并或变基。',
    }[selectedStrategy] ?? '')
    : ''
  if (!await props.confirm(title + '\n' + (chosen.value?.root ?? repository) + '\n\n' + direction + description)) return
  if (repo.value !== repository || props.mode === 'pull' && !clean.value) {
    error.value = '状态已变化，请重新核对。'
    return
  }
  if (establish) {
    const item = branches.value.find(branch => branch.value === selectedTarget)
    if (!item) { error.value = '请先获取远程信息，再选择一个已知分支。'; return }
    await props.git.run('branch_upstream', {
      remote: selectedRemote, target: selectedTarget, options: { expected: item.oid }, confirmed: true,
    }, state.stamp)
  } else {
    await props.git.run(props.mode === 'push' ? 'push' : 'pull_strategy', {
      remote: selectedRemote, target: selectedTarget, options: { strategy: selectedStrategy, track: associate }, confirmed: true,
    }, state.stamp)
  }
}

watch(repo, reset, { immediate: true })
watch(() => props.mode, reset)
watch(upstream, (next, previous) => {
  if (next?.remote !== previous?.remote || next?.target !== previous?.target) reset()
})
</script>

<template>
  <NModal :show="true" preset="card" class="git-task-dialog" :title="titles[mode]" :mask-closable="false" :close-on-esc="!action"
    @update:show="!action && emit('close')">
    <div class="advanced-group">
      <div class="git-task-context">
        <strong>{{ snapshot?.branch ?? '未处于分支' }}</strong>
        <span class="side-note">{{ chosen?.root }}</span>
      </div>
      <NAlert v-if="!remotes.length" type="warning">
        当前仓库还没有远程地址。
        <NButton quaternary size="tiny" @click="emit('settings')">远程仓库设置</NButton>
      </NAlert>
      <NAlert v-else-if="mode !== 'fetch' && !snapshot?.branch" type="warning">请先切换到本地分支。</NAlert>
      <NAlert v-else-if="mode !== 'fetch' && snapshot?.operation" type="warning">请先完成进行中的 Git 操作。</NAlert>
      <NAlert v-else-if="mode === 'pull' && !clean" type="warning">先处理未保存或未提交的改动，再拉取更新。</NAlert>
      <NAlert v-else-if="mode === 'pull' && !linked" type="info">
        当前分支还没有关联的远程分支。请选择一个已获取的分支建立关联。
      </NAlert>
      <label>远程仓库
        <NSelect :value="remote" :options="remoteOptions" :disabled="!!action || mode === 'pull' && linked"
          placeholder="选择远程仓库" aria-label="同步远程仓库" @update:value="chooseRemote" />
      </label>
      <label v-if="mode !== 'fetch'">远程分支
        <NSelect v-model:value="target" :options="branchOptions" filterable :disabled="!!action || mode === 'pull' && linked"
          placeholder="选择远程分支" aria-label="同步远程分支" />
      </label>
      <template v-if="mode === 'pull' && linked">
        <p class="side-note">默认仅在本地与远程没有分叉时更新。分叉时可先查看两侧提交。</p>
        <details class="git-refs">
          <summary>更新方式</summary>
          <NSelect v-model:value="strategy" :options="[
            { label: '仅在无分叉时更新', value: 'ff' }, { label: '合并两边提交', value: 'merge' },
            { label: '重新整理本地提交（Rebase）', value: 'rebase' }, { label: '使用已有 Git 配置', value: 'configured' },
          ]" />
        </details>
      </template>
      <NCheckbox v-if="mode === 'push'" v-model:checked="link" :disabled="!!action">将目标设为当前分支关联的远程分支</NCheckbox>
      <div v-if="mode === 'inspect' || mode === 'pull' && linked" class="actions">
        <NButton size="tiny" :disabled="!compareReady" @click="inspect(false)">查看待推送提交</NButton>
        <NButton size="tiny" :disabled="!compareReady" @click="inspect(true)">查看待拉取提交</NButton>
        <NButton v-if="mode === 'pull' && snapshot?.ahead && snapshot?.behind" size="tiny" :disabled="!clean" @click="emit('merge')">选择合并方案</NButton>
      </div>
      <p class="side-note">
        {{ refs?.lastFetch ? '最近获取 ' + new Date(refs.lastFetch * 1000).toLocaleString() : '暂无获取记录' }}
        <template v-if="linked"> · 当前跟踪信息：待推送 {{ snapshot?.ahead ?? 0 }}，待拉取 {{ snapshot?.behind ?? 0 }}</template>
      </p>
      <NAlert v-if="error || notice" :type="error ? 'warning' : 'info'" role="status">{{ error || notice }}</NAlert>
      <div v-if="action" class="actions"><BlLoading size="small" /><NButton size="tiny" @click="git.cancel()">取消 Git 操作</NButton></div>
    </div>
    <template #footer>
      <div class="git-task-actions">
        <NButton size="small" :disabled="!!action" @click="emit('close')">关闭</NButton>
        <NButton v-if="mode !== 'inspect'" size="small" type="primary" :disabled="!eligible" @click="run">
          {{ mode === 'pull' && !linked ? '关联此分支' : titles[mode] }}
        </NButton>
      </div>
    </template>
  </NModal>
</template>
