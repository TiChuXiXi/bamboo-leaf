<!-- Pick and browse real branches in the active BambooLeaf worktree. -->
<script setup lang="ts">
import { computed, h, nextTick, ref, watch } from 'vue'
import { NButton, NDropdown, NInput, NTooltip, NTree } from 'naive-ui'
import type { TreeOption } from 'naive-ui'
import type { Branch, GitWorkspace } from './git-workspace'
import { branchCommands, branchRef, remoteBranch } from './git-branches'
import type { BranchCommand } from './git-branches'
import { insertTreeLeaf, treeGroup } from './git-tree'

const props = defineProps<{ git: GitWorkspace; dirty: boolean }>()
const emit = defineEmits<{ command: [command: BranchCommand, branch: Branch] }>()
const opened = defineModel<boolean>('opened', { required: true })
const search = ref('')
const selected = ref<string>()
const expanded = ref<Array<string | number>>(['local', 'remote', 'favorite'])
const favorites = ref<string[]>([])
const branches = computed(() => props.git.refs.value?.branches ?? [])
const remotes = computed(() => props.git.refs.value?.remotes ?? [])
const current = computed(() => props.git.snapshot.value?.branch)
const map = computed(() => new Map(branches.value.map(branch => [branchRef(branch), branch])))
const chosen = computed(() => selected.value ? map.value.get(selected.value) : undefined)
const canWrite = computed(() => !!props.git.snapshot.value?.writable && !props.git.snapshot.value.operation &&
  !props.git.action.value && !props.git.loading.value)
const canCheckout = computed(() => canWrite.value && !props.dirty && !props.git.snapshot.value?.changes.some(row => !row.ignored))
const options = computed(() => chosen.value
  ? branchCommands(chosen.value, current.value, canWrite.value, canCheckout.value, remotes.value, favorites.value.includes(chosen.value.name)) : [])
const mainAction = computed(() => options.value.find(option => option.key === 'switch' || option.key === 'track') ?? options.value[0])
const root = computed(() => props.git.chosen.value?.root ?? '')
const tree = computed<TreeOption[]>(() => {
  const local: TreeOption[] = []
  const remote = new Map<string, { nodes: TreeOption[]; count: number }>()
  const pinned: TreeOption[] = []
  const roots: TreeOption[] = []
  for (const branch of branches.value) {
    const name = branchRef(branch)
    const folders = branch.name.split('/')
    const leaf = { key: name, fullName: name, label: folders.pop() ?? branch.name }
    if (branch.remote) {
      const configured = remoteBranch(branch, remotes.value)?.remote
        ?? remotes.value.filter(item => branch.name.startsWith(item + '/')).sort((a, b) => b.length - a.length)[0]
        ?? folders[0] ?? ''
      const group = remote.get(configured) ?? { nodes: [], count: 0 }
      insertTreeLeaf(group.nodes, 'remote/' + configured, folders.join('/').slice(configured.length + 1).split('/').filter(Boolean), {
        ...leaf, label: branch.symbolic ? leaf.label + ' → ' + branch.symbolic.replace('refs/remotes/', '') : leaf.label,
      })
      group.count++
      remote.set(configured, group)
    } else if (branch.name === current.value) {
      roots.push({ ...leaf, label: branch.name + ' · 当前' })
    } else if (favorites.value.includes(branch.name)) {
      pinned.push({ ...leaf, label: branch.name })
    } else {
      insertTreeLeaf(local, 'local', folders, leaf)
    }
  }
  return [...roots, ...(pinned.length ? [treeGroup('favorite', '收藏', pinned, pinned.length)] : []),
    treeGroup('local', '本地分支', local, branches.value.filter(item => !item.remote).length),
    treeGroup('remote', '远程分支', [...remote].map(([name, group]) => treeGroup('remote/' + name, name, group.nodes, group.count)),
      branches.value.filter(item => item.remote).length)]
})

const displayed = computed(() => {
  const query = search.value.trim().toLowerCase()
  if (!query) return tree.value
  // Flat search results remain visible when new refs arrive while the selector is open.
  return branches.value.filter(branch => branch.name.toLowerCase().includes(query) || branchRef(branch).toLowerCase().includes(query)).map(branch => ({
    key: branchRef(branch), label: branch.name + (branch.name === current.value && !branch.remote ? ' · 当前' : ''),
  }))
})

/** Moves selection through actual search results and opens the current explicit action with Enter. */
function searchKey(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.stopPropagation()
    opened.value = false
  } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    if (!search.value.trim()) return
    event.preventDefault()
    const nodes = displayed.value
    const index = nodes.findIndex(node => node.key === selected.value)
    const next = index < 0 ? 0 : index + (event.key === 'ArrowDown' ? 1 : -1)
    const key = nodes[Math.min(nodes.length - 1, Math.max(0, next))]?.key
    if (typeof key === 'string') selected.value = key
  } else if (event.key === 'Enter' && mainAction.value && !mainAction.value.disabled) {
    event.preventDefault()
    run(mainAction.value.key)
  }
}

/** Shows full branch names independently of visual truncation. */
function renderLabel({ option }: { option: TreeOption }) {
  const branch = typeof option.key === 'string' ? map.value.get(option.key) : undefined
  if (!branch) return String(option.label)
  return h(NTooltip, { delay: 600 }, {
    trigger: () => h('span', { class: 'file-name' }, String(option.label)),
    default: () => branchRef(branch),
  })
}

/** Stores favorites in the existing per-worktree renderer preference. */
function favorite(branch: Branch) {
  favorites.value = favorites.value.includes(branch.name) ? favorites.value.filter(name => name !== branch.name)
    : [...favorites.value, branch.name].slice(-100)
  try { localStorage.setItem('code-workspace.favorite-branches.' + root.value, JSON.stringify(favorites.value)) } catch { /* Session preferences still apply. */ }
}

/** Opens one explicit branch operation after selecting the actual ref. */
function run(key: BranchCommand, branch = chosen.value) {
  if (!branch) return
  if (key === 'favorite') { favorite(branch); return }
  opened.value = false
  emit('command', key, branch)
}

/** Exposes keyboard or pointer activation only for real refs. Folder interactions stay local to the tree. */
function nodeProps({ option }: { option: TreeOption }) {
  const branch = typeof option.key === 'string' ? map.value.get(option.key) : undefined
  if (!branch) return {}
  const activate = () => {
    const action = branchCommands(branch, current.value, canWrite.value, canCheckout.value, remotes.value)[1]
    if (action && (action.key === 'switch' || action.key === 'track') && !action.disabled) run(action.key, branch)
    else run('browse', branch)
  }
  return {
    onDblclick: activate,
    onKeydown: (event: KeyboardEvent) => { if (event.key === 'Enter') activate() },
  }
}

/** Renders the reference with an accessible tooltip that retains its complete Git identity. */
function selectBranch(keys: Array<string | number>) {
  const key = keys[0]
  if (typeof key === 'string' && map.value.has(key)) selected.value = key
}

watch(root, value => {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem('code-workspace.favorite-branches.' + value) ?? '[]')
    favorites.value = Array.isArray(saved) ? saved.filter((name): name is string => typeof name === 'string').slice(0, 100) : []
  } catch { favorites.value = [] }
}, { immediate: true })
watch(opened, async value => {
  if (!value) return
  search.value = ''
  selected.value = current.value ? 'refs/heads/' + current.value : undefined
  await nextTick()
  document.querySelector<HTMLInputElement>('.branch-picker input')?.focus()
}, { immediate: true })
</script>

<template>
  <section class="branch-picker" aria-label="分支选择器">
    <NTooltip :delay="600">
      <template #trigger><strong class="file-name">{{ git.chosen.value?.id || root.replaceAll('\\', '/').split('/').at(-1) || '当前仓库' }} · {{ current ?? '未处于分支' }}</strong></template>
      {{ root }}
    </NTooltip>
    <NInput v-model:value="search" size="small" clearable placeholder="搜索本地或远程分支" aria-label="搜索本地或远程分支" @keydown="searchKey" />
    <NTree v-model:expanded-keys="expanded" block-line expand-on-click virtual-scroll class="branch-picker-tree"
      :style="search.trim() ? { height: 'min(' + (Math.max(1, displayed.length) * 28 + 8) + 'px, 285px, 43vh)' } : undefined"
      :data="displayed" :render-label="renderLabel" :node-props="nodeProps" :selected-keys="selected ? [selected] : []"
      @update:selected-keys="selectBranch" />
    <span v-if="!canCheckout && (dirty || git.snapshot.value?.changes.some(row => !row.ignored))" class="side-note">
      切换前请处理未保存或未提交的改动。
    </span>
    <div v-if="chosen" class="branch-picker-actions">
      <span class="file-name">{{ chosen.name }}</span>
      <NButton v-if="mainAction" size="small" :disabled="mainAction.disabled" @click="run(mainAction.key)">{{ mainAction.label }}</NButton>
      <NDropdown trigger="click" :options="options" @select="key => run(key)">
        <NButton size="small" quaternary aria-label="所选分支操作">⋯</NButton>
      </NDropdown>
    </div>
  </section>
</template>
