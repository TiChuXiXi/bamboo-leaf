<script setup lang="ts">
import BlLoading from './BlLoading.vue'
// Show recent paths and scoped filename matches with one cancellable request per query.
import { NButton, NIcon, NInput, NModal } from 'naive-ui'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { cancelSearch, errorMessage, nextSearchRequest, searchWorkspace } from './ipc'
import FileTypeIcon from './FileTypeIcon.vue'

const props = defineProps<{ recent: string[] }>()
const emit = defineEmits<{ close: []; open: [path: string] }>()
const query = ref('')
const hits = ref<string[]>([])
const selected = ref(0)
const busy = ref(false)
const failure = ref('')
const paths = computed(() => query.value.trim() ? hits.value : props.recent)
let request = 0
let timer: ReturnType<typeof setTimeout> | undefined

/** Invalidates current results and stops only this modal's pending request. */
function stop() {
  if (timer) clearTimeout(timer)
  if (request) void cancelSearch(request).catch(() => {})
  request = 0
  busy.value = false
}

/** Streams scoped filename matches and discards data from any previous query. */
async function run(text: string) {
  const id = nextSearchRequest()
  request = id
  busy.value = true
  try {
    await searchWorkspace({
      id, mode: 'name', text, directory: '', encoding: null, glob: '',
      regex: false, caseSensitive: false, word: false, includeIgnored: false,
    }, hit => {
      if (request === id && hits.value.length < 80) hits.value.push(hit.path)
    })
  } catch (error) {
    if (request === id) failure.value = errorMessage(error)
  } finally {
    if (request === id) { request = 0; busy.value = false }
  }
}

/** Handles search-modal navigation while the input keeps keyboard focus. */
function navigate(event: KeyboardEvent) {
  if (event.isComposing || !paths.value.length) return
  if (event.key === 'Enter') {
    const path = paths.value[selected.value]
    if (path) { event.preventDefault(); emit('open', path) }
  } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    event.preventDefault()
    selected.value = Math.max(0, Math.min(paths.value.length - 1, selected.value + (event.key === 'ArrowUp' ? -1 : 1)))
    void nextTick(() => document.querySelector('.quick-result[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' }))
  }
}

watch(query, value => {
  stop()
  hits.value = []
  selected.value = 0
  failure.value = ''
  if (value.trim()) timer = setTimeout(() => { void run(value.trim()) }, 120)
})
onBeforeUnmount(stop)
</script>

<template>
  <NModal :show="true" preset="card" title="查找文件" class="quick-search-dialog" @update:show="emit('close')">
    <NInput v-model:value="query" autofocus clearable placeholder="输入文件名或路径" aria-label="查找文件" @keydown="navigate" />
    <div class="quick-results" aria-label="文件匹配">
      <BlLoading v-if="busy" size="small" aria-label="正在搜索" />
      <p v-if="failure" role="status">{{ failure }}</p>
      <p v-else-if="!busy && !paths.length" class="side-note">{{ query ? '没有匹配文件。' : '输入文件名开始查找。' }}</p>
      <NButton v-for="(path, index) in paths" :key="path" quaternary class="quick-result" :title="path"
        :aria-pressed="selected === index" @click="emit('open', path)">
        <template #icon><FileTypeIcon :path="path" /></template>
        <span class="result-label"><strong class="file-name">{{ path.split('/').at(-1) }}</strong><span class="file-name">{{ path }}</span></span>
      </NButton>
    </div>
  </NModal>
</template>
