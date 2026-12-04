<script setup lang="ts">
import BlLoading from './BlLoading.vue'
// Display real index stages and preserve the user's manual resolution until a reviewed save.
import { computed, defineAsyncComponent, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { NAlert, NButton, NInput, NModal, NSelect } from 'naive-ui'
import { advancedRead } from './git-advanced'
import type { Conflict, Stage } from './git-advanced'
import { gitError } from './git-workspace'
import type { GitWorkspace } from './git-workspace'

const GitDiff = defineAsyncComponent(() => import('./GitDiff.vue'))
const props = defineProps<{
  git: GitWorkspace
  path: string
  dirty: string[]
  pathFor: (path: string) => string | null
  confirm: (message: string) => Promise<boolean>
}>()
const emit = defineEmits<{ close: []; dirty: [value: boolean] }>()
const entry = shallowRef<Conflict>()
const loadedStatus = ref<string>()
const text = ref('')
const encoding = ref<string | null>(null)
const busy = ref(false)
const error = ref('')
const compare = ref(false)
const sideKinds: Record<string, string> = {
  absent: '此侧没有文件', large: '内容超过预览上限', binary: '二进制内容', encoding: '无法解码', object: '特殊 Git 对象',
}
const codecs = ['UTF-8', 'GBK', 'GB18030', 'Big5', 'UTF-16LE', 'UTF-16BE', 'windows-1252'].map(value => ({ label: value, value }))
const modified = computed(() => !!entry.value && text.value !== (entry.value.working.text ?? ''))
const stale = computed(() => !!entry.value && loadedStatus.value !== props.git.snapshot.value?.stamp)
const blocked = computed(() => busy.value || !!props.git.action.value || !props.git.snapshot.value?.writable || stale.value ||
  props.dirty.includes(props.pathFor(props.path) ?? ''))
const sides = computed(() => entry.value ? [entry.value.base, entry.value.current, entry.value.incoming] : [])
const comparison = computed(() => entry.value ? {
  left: entry.value.current.content, right: entry.value.incoming.content,
} : undefined)
let request = 0

/** Loads the exact stage IDs and working bytes. Existing text is replaced only by an explicit reload. */
async function load(codec: string | null = encoding.value) {
  const repo = props.git.repo.value
  if (repo === null) return
  const id = ++request
  const stamp = props.git.snapshot.value?.stamp
  busy.value = true
  error.value = ''
  try {
    const result = await advancedRead(repo, 'conflict', { path: props.path, encoding: codec ?? undefined })
    if (id === request) {
      encoding.value = codec
      entry.value = result
      text.value = result.working.text ?? ''
      loadedStatus.value = stamp
    }
  } catch (failure) { if (id === request) error.value = gitError(failure) }
  finally { if (id === request) busy.value = false }
}

/** Confirms discarding only this modal's draft before changing the decoding or versions. */
async function reload(codec: string | null) {
  if (modified.value && !(await props.confirm('放弃当前合并结果草稿并重新读取真实三方版本？'))) return
  await load(codec)
}

/** Requests explicit closure, keeping an unsaved manual merge draft until confirmed. */
async function close() {
  if (props.git.action.value) return
  if (!modified.value || await props.confirm('关闭并放弃当前合并结果草稿？')) emit('close')
}

/** Applies exactly the reviewed choice and stages that path. Worktree failures retain the draft. */
async function apply(strategy: 'current' | 'incoming' | 'manual', stage?: Stage) {
  const version = entry.value
  const stamp = loadedStatus.value
  if (!version || !stamp || blocked.value) return
  const proposal = text.value
  const details = stage ? (stage.oid ? '选择 ' + stage.content.label + ' · ' + stage.oid : '此侧没有文件。执行后会删除该路径并暂存。')
    : '保存编辑的合并结果并暂存。'
  if (!(await props.confirm(details + '\n\n' + props.path + '\n确认解决？')) || blocked.value) return
  const ok = await props.git.run('resolve_conflict', {
    paths: [props.path], version: version.working.version ?? undefined, confirmed: true,
    options: { strategy, expected: version.stamp, encoding: encoding.value ?? undefined, result: strategy === 'manual' ? proposal : undefined },
  }, stamp)
  if (ok) { emit('dirty', false); emit('close') }
  else error.value = props.git.notice.value
}

watch(modified, value => emit('dirty', value), { flush: 'sync' })
watch(() => props.path, () => { void load() }, { immediate: true })
onBeforeUnmount(() => { request++; emit('dirty', false) })
</script>

<template>
  <NModal :show="true" preset="card" title="三方冲突" class="git-conflict-dialog"
    :mask-closable="false" :close-on-esc="false" @update:show="close">
    <div class="actions">
      <strong class="file-name" :title="path">{{ path }}</strong>
      <span v-if="entry" class="side-note">{{ entry.operation ?? '未合并索引' }} · {{ entry.code }}</span>
      <NSelect :value="encoding" :options="codecs" size="small" clearable placeholder="自动编码"
        aria-label="三方显示编码" class="git-diff-codec" @update:value="reload" />
      <NButton size="small" :disabled="!comparison" @click="compare = !compare">{{ compare ? '返回三方版本' : '比较当前侧与对方侧' }}</NButton>
      <NButton size="small" @click="reload(encoding)">重新读取三方</NButton>
      <BlLoading v-if="busy" size="small" />
    </div>
    <NAlert v-if="error || stale" type="warning">{{ error || 'Git 状态已变化，请重新读取三方版本后解决。' }}</NAlert>
    <NAlert v-if="dirty.includes(pathFor(path) ?? '')" type="warning">编辑器中有未保存的同名文件，请先处理该缓冲。</NAlert>
    <GitDiff v-if="compare && comparison" :git="git" :target="{ path, mode: 'working' }" :fixed="comparison"
      :dirty="dirty" :path-for="pathFor" :confirm="confirm" @close="compare = false" />
    <template v-else-if="entry">
      <div class="conflict-sides">
        <section v-for="side in sides" :key="side.number" class="conflict-side">
          <strong>{{ side.content.label }}</strong>
          <span class="side-note" :title="side.oid ?? ''">Stage {{ side.number }} · {{ side.oid?.slice(0, 12) ?? '无对象' }}
            <span v-if="side.commit" :title="side.commit"> · 提交 {{ side.commit.slice(0, 12) }}</span>
          </span>
          <pre v-if="side.content.kind === 'text'">{{ side.content.text }}</pre>
          <p v-else class="side-note">{{ sideKinds[side.content.kind] }}</p>
        </section>
      </div>
      <div class="actions">
        <NButton size="small" :disabled="blocked || entry.current.content.kind === 'object'"
          @click="apply('current', entry.current)">{{ entry.current.oid ? '采用当前侧并暂存' : '按当前侧删除并暂存' }}</NButton>
        <NButton size="small" :disabled="blocked || entry.incoming.content.kind === 'object'"
          @click="apply('incoming', entry.incoming)">{{ entry.incoming.oid ? '采用对方侧并暂存' : '按对方侧删除并暂存' }}</NButton>
      </div>
      <div v-if="entry.working.kind === 'text'" class="advanced-group">
        <strong>合并结果</strong>
        <NInput v-model:value="text" type="textarea" :rows="8" aria-label="合并结果" class="conflict-result" :disabled="!!git.action.value" />
        <div class="actions">
          <NButton size="small" type="primary" :disabled="blocked" @click="apply('manual')">保存结果并暂存</NButton>
        </div>
      </div>
      <span v-else class="side-note">{{ sideKinds[entry.working.kind] }}。可在确认后选用可信的一侧或删除该路径。</span>
    </template>
  </NModal>
</template>
