<script setup lang="ts">
import BlLoading from './BlLoading.vue'
// Query ripgrep or the scoped filename enumerator and discard hits from superseded requests.
import { NButton, NCheckbox, NInput, NSelect } from 'naive-ui'
import { onBeforeUnmount, ref, watch } from 'vue'
import { cancelSearch, errorMessage, nextSearchRequest, searchWorkspace } from './ipc'
import type { SearchHit } from './ipc'

const props = defineProps<{ directory: string; defaultGlob?: string; opened?: boolean }>()
const emit = defineEmits<{ result: [hit: SearchHit, encoding?: string] }>()
const mode = ref<'name' | 'text'>('text')
const text = ref('')
// Seed the filter from settings while allowing the user to edit this search independently.
const glob = ref(props.defaultGlob ?? '')
const encoding = ref<string | null>(null)
const regex = ref(false)
const sensitive = ref(false)
const word = ref(false)
const includeIgnored = ref(false)
const hits = ref<SearchHit[]>([])
const running = ref(false)
const limited = ref(false)
const error = ref('')
let current = 0
let pending: SearchHit[] = []
let frame = 0
const modeOptions = [{ label: '全文', value: 'text' }, { label: '文件名', value: 'name' }]
const encodingOptions = ['UTF-8', 'GBK', 'GB18030', 'Big5', 'UTF-16LE', 'UTF-16BE'].map(value => ({ label: value, value }))

/** Publishes queued hits together on the animation frame, or immediately when a request finishes. */
function publish() {
  if (frame) cancelAnimationFrame(frame)
  frame = 0
  hits.value.push(...pending)
  pending = []
}

/** Invalidates this pane's active request and asks the backend to stop its child process. */
function stop() {
  if (running.value) void cancelSearch(current).catch(() => {})
  current = 0
  running.value = false
  publish()
}

/** Runs the selected query and publishes only hits tagged by the active request closure. */
async function run() {
  stop()
  if (!text.value.trim()) return
  const id = nextSearchRequest()
  current = id
  hits.value = []
  limited.value = false
  error.value = ''
  running.value = true
  try {
    const capped = await searchWorkspace({
      id, text: text.value, mode: mode.value, directory: props.directory, encoding: encoding.value,
      regex: regex.value, caseSensitive: sensitive.value, word: word.value,
      includeIgnored: includeIgnored.value, glob: glob.value,
    }, hit => {
      if (id !== current) return
      pending.push(hit)
      if (!frame) frame = requestAnimationFrame(publish)
    })
    if (id === current) limited.value = capped
  } catch (failure) {
    if (id === current) error.value = errorMessage(failure)
  } finally {
    if (id === current) { running.value = false; publish() }
  }
}

watch(() => props.opened, opened => { if (!opened) stop() })
onBeforeUnmount(stop)
</script>

<template>
  <div class="search-panel">
    <div class="search-query">
      <NSelect v-model:value="mode" size="small" :options="modeOptions" aria-label="搜索模式" />
      <NInput v-model:value="text" size="small" placeholder="搜索项目" aria-label="搜索项目" @keydown.enter="run" />
      <div v-if="mode === 'text'" class="search-options">
        <NCheckbox v-model:checked="regex" size="small">正则</NCheckbox>
        <NCheckbox v-model:checked="sensitive" size="small">大小写</NCheckbox>
        <NCheckbox v-model:checked="word" size="small">整词</NCheckbox>
      </div>
      <template v-if="mode === 'text'">
        <NInput v-model:value="glob" size="small" placeholder="文件通配符" aria-label="文件通配符" />
        <NSelect v-model:value="encoding" clearable size="small" placeholder="自动编码" :options="encodingOptions" />
      </template>
      <NCheckbox v-model:checked="includeIgnored" size="small">包含忽略项</NCheckbox>
      <span v-if="directory" class="side-note">{{ directory }}</span>
      <div class="actions">
        <NButton size="small" secondary @click="run">搜索</NButton>
        <NButton v-if="running" size="small" quaternary @click="stop">取消</NButton>
      </div>
    </div>
    <p v-if="error" class="side-note dirty" role="alert">{{ error }}</p>
    <p v-else-if="limited" class="side-note">已达到搜索上限</p>
    <p v-else-if="running" class="side-note" role="status"><BlLoading /> 正在搜索</p>
    <div class="search-results" aria-label="搜索结果">
      <NButton v-for="(hit, index) in hits" :key="index" quaternary size="small" class="file-button"
        :title="hit.path" @click="emit('result', hit, encoding ?? undefined)">
        <span class="result-label"><strong>{{ hit.path }}{{ hit.line ? ':' + hit.line : '' }}</strong>
          <span v-if="hit.snippet">{{ hit.snippet }}</span>
        </span>
      </NButton>
    </div>
  </div>
</template>
