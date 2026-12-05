<!-- Manage the active repository's local remote configuration without fetching or pushing. -->
<script setup lang="ts">
import { computed, h, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { NAlert, NButton, NDataTable, NInput, NModal, NTooltip } from 'naive-ui'
import type { DataTableColumns } from 'naive-ui'
import BlLoading from './BlLoading.vue'
import { advancedRead } from './git-advanced'
import type { RemoteConfiguration } from './git-advanced'
import { gitError } from './git-workspace'
import type { GitWorkspace } from './git-workspace'

const props = defineProps<{ git: GitWorkspace; confirm: (message: string) => Promise<boolean> }>()
const emit = defineEmits<{ close: [] }>()
const { repo, chosen, snapshot, action, notice } = props.git
const rows = shallowRef<RemoteConfiguration[]>([])
const selected = ref<string>()
const editor = shallowRef<{ mode: 'add' | 'edit' | 'rename'; original?: RemoteConfiguration }>()
const name = ref('')
const address = ref('')
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const picked = computed(() => rows.value.find(row => row.name === selected.value))
const writable = computed(() => snapshot.value?.writable && !snapshot.value.operation && !action.value && !loading.value && !saving.value && !props.git.loading.value)
let generation = 0

const columns: DataTableColumns<RemoteConfiguration> = [
  { title: '名称', key: 'name', width: 142, ellipsis: { tooltip: true } },
  { title: '仓库地址', key: 'address', ellipsis: true, render: row => h(NTooltip, { delay: 400 }, {
    trigger: () => h('span', { class: 'file-name' }, row.fetchUrls[0] ?? row.pushUrls[0] ?? '无地址'),
    default: () => row.fetchUrls[0] ?? row.pushUrls[0] ?? '无地址',
  }) },
  { title: '操作', key: 'action', width: 118, render: row => h(NButton, {
    quaternary: true, size: 'tiny', onClick: (event: MouseEvent) => { event.stopPropagation(); selectRow(row) },
  }, { default: () => row.editable ? '选择' : '查看地址' }) },
]

/** Fetches local remote configuration and applies results only to the requesting worktree. */
async function load() {
  const active = repo.value
  if (active === null) return
  const id = ++generation
  loading.value = true
  error.value = ''
  try {
    const result = await advancedRead(active, 'remotes', {})
    if (id !== generation) return
    rows.value = result
    if (!result.some(row => row.name === selected.value)) selected.value = undefined
  } catch (failure) {
    if (id === generation) error.value = gitError(failure)
  } finally {
    if (id === generation) loading.value = false
  }
}

/** Selects one real config row without changing Git or opening the network. */
function selectRow(row: RemoteConfiguration) {
  selected.value = row.name
}

/** Supplies keyboard and pointer activation for an actual remote row. */
function rowProps(row: RemoteConfiguration) {
  return {
    tabindex: 0,
    'data-remote': row.name,
    'aria-selected': row.name === selected.value,
    onClick: () => selectRow(row),
    onDblclick: () => { selectRow(row); if (row.editable) openEditor('edit') },
    onKeydown: (event: KeyboardEvent) => {
      if (event.key === 'Enter') { selectRow(row); if (row.editable) openEditor('edit') }
    },
  }
}

/** Starts a focused add, address edit or rename dialog using the latest observed row. */
function openEditor(mode: 'add' | 'edit' | 'rename') {
  const row = picked.value
  if (!writable.value || mode !== 'add' && !row?.writable || mode === 'edit' && !row?.editable) return
  error.value = ''
  editor.value = { mode, original: mode === 'add' ? undefined : row }
  name.value = mode === 'add' ? '' : row?.name ?? ''
  address.value = mode === 'edit' ? row?.fetchUrls[0] ?? '' : ''
}

/** Saves one Git configuration operation with snapshot and previous config validation. */
async function save() {
  const task = editor.value
  const status = snapshot.value
  if (!task || !status || !writable.value) return
  const editedName = name.value.trim()
  const nextAddress = address.value.trim()
  if (task.mode !== 'edit' && !editedName || task.mode !== 'rename' && !nextAddress) return
  const kind = task.mode === 'add' ? 'remote_add' : task.mode === 'rename' ? 'remote_rename' : 'remote_edit'
  // Keep the form reserved until the local table reflects the mutation, including its follow-up refresh.
  saving.value = true
  try {
    const success = await props.git.run(kind, {
      remote: task.original?.name ?? editedName,
      options: { source: task.mode === 'rename' ? editedName : nextAddress, expected: task.original?.stamp },
      confirmed: true,
    }, status.stamp)
    if (success) {
      editor.value = undefined
      selected.value = editedName
    }
    await load()
  } finally {
    saving.value = false
  }
}

/** Confirms local config and branch association impact before removing the selected remote. */
async function remove() {
  const row = picked.value
  const status = snapshot.value
  const active = repo.value
  if (!writable.value || !row?.writable || !status || active === null) return
  const dependencies = row.branches.length ? '\n\n关联此远程的本地分支：\n' + row.branches.join('\n') : ''
  const message = '移除远程配置 ' + row.name + '？\n\nGit 会移除此仓库中的配置和相关本地跟踪信息。服务器上的仓库与分支将保留。' + dependencies
  if (!await props.confirm(message) || repo.value !== active) return
  await props.git.run('remote_remove', { remote: row.name, options: { expected: row.stamp }, confirmed: true }, status.stamp)
  await load()
}

/** Copies the displayed address. Masked credentials are unavailable to the clipboard. */
async function copy(url: string) {
  try { await navigator.clipboard.writeText(url) }
  catch { error.value = '无法访问剪贴板。' }
}

watch(repo, () => {
  rows.value = []
  selected.value = undefined
  editor.value = undefined
  void load()
}, { immediate: true })
onBeforeUnmount(() => { generation++ })
</script>

<template>
  <NModal :show="true" preset="card" class="git-remotes-dialog" title="远程仓库设置" :mask-closable="false"
    :close-on-esc="!action && !saving && !editor" @update:show="!action && !saving && !editor && emit('close')">
    <div class="advanced-group">
      <span class="side-note">{{ chosen?.root }}</span>
      <div class="actions">
        <NButton size="small" :disabled="!writable" @click="openEditor('add')">添加</NButton>
        <NButton size="small" :disabled="!writable || !picked?.editable" @click="openEditor('edit')">编辑地址</NButton>
        <NButton size="small" :disabled="!writable || !picked?.writable" @click="openEditor('rename')">重命名</NButton>
        <NButton size="small" :disabled="!writable || !picked?.writable" @click="remove">删除配置</NButton>
        <NButton size="small" quaternary :disabled="loading || !!action" @click="load">刷新</NButton>
        <BlLoading v-if="loading" size="small" />
      </div>
      <NAlert v-if="error || notice" :type="error ? 'warning' : 'info'" role="status">{{ error || notice }}</NAlert>
      <NDataTable size="small" :columns="columns" :data="rows" :row-props="rowProps"
        :row-key="row => row.name" :max-height="245" aria-label="远程仓库地址表" />
      <details v-if="picked" class="git-refs remote-addresses">
        <summary>完整地址</summary>
        <p v-if="!picked.editable" class="side-note">地址只读。多地址、单独的推送地址和来自其他配置文件的地址会原样保留。</p>
        <p v-if="picked.masked" class="side-note">地址中的凭据已遮盖。</p>
        <div v-for="(url, index) in picked.fetchUrls" :key="'fetch-' + index" class="remote-address-row">
          <span>仓库地址</span><code>{{ url }}</code><NButton size="tiny" quaternary @click="copy(url)">复制</NButton>
        </div>
        <div v-for="(url, index) in picked.pushUrls" :key="'push-' + index" class="remote-address-row">
          <span>独立推送地址</span><code>{{ url }}</code><NButton size="tiny" quaternary @click="copy(url)">复制</NButton>
        </div>
      </details>
    </div>
    <template #footer><div class="git-task-actions"><NButton size="small" :disabled="!!action || saving" @click="emit('close')">关闭</NButton></div></template>
  </NModal>
  <NModal :show="!!editor" preset="card" class="git-task-dialog remote-editor" :mask-closable="false"
    :title="editor?.mode === 'add' ? '添加远程仓库' : editor?.mode === 'edit' ? '编辑仓库地址' : '重命名远程配置'"
    @update:show="value => { if (!value && !action && !saving) editor = undefined }">
    <div class="advanced-group">
      <label>名称<NInput v-model:value="name" :readonly="editor?.mode === 'edit'" placeholder="远程名称" /></label>
      <label v-if="editor?.mode !== 'rename'">仓库地址<NInput v-model:value="address" placeholder="SSH、HTTPS 或本地绝对路径" /></label>
      <NAlert v-if="notice" type="info">{{ notice }}</NAlert>
    </div>
    <template #footer>
      <div class="git-task-actions">
        <NButton size="small"  :disabled="!!action || saving" @click="editor = undefined">取消</NButton>
        <NButton size="small" type="primary" :loading="saving" :disabled="!writable || !name.trim() || editor?.mode !== 'rename' && !address.trim()" @click="save">保存配置</NButton>
      </div>
    </template>
  </NModal>
</template>
