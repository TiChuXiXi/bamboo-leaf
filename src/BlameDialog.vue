<script setup lang="ts">
import BlLoading from './BlLoading.vue'
// Display line-attribution pages using the same disk version shown in the owning editor.
import { NAlert, NButton, NModal } from 'naive-ui'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { blameTime, cancelHistory, historyError, historyRead } from './git-history'
import type { Attribution } from './git-history'
import type { BlameDocument } from './blame'

const SIZE = 128
const props = defineProps<{ document: BlameDocument; text: string; generation: number }>()
const emit = defineEmits<{ close: []; select: [oid: string, path: string | null] }>()
const start = ref(Math.floor((props.document.line - 1) / SIZE) * SIZE + 1)
const data = shallowRef<Attribution>()
const busy = ref(false)
const error = ref('')
const source = computed(() => props.text.split('\n'))
const lines = computed(() => source.value.slice(start.value - 1, start.value - 1 + SIZE))
let request = 0

/** Reads a bounded page and drops results after a data change or a modal close. */
async function reload() {
  const id = ++request
  cancelHistory('blamePage')
  data.value = undefined
  error.value = ''
  busy.value = false
  if (props.document.dirty || props.document.external) {
    error.value = props.document.dirty ? '请先保存文件，再查看提交记录。' : '磁盘已变化，请先核对文件。'
    return
  }
  busy.value = true
  try {
    const { repo, path, version } = props.document
    const result = await historyRead(repo, 'blame', { path, version, start: start.value, size: SIZE }, 'blamePage')
    if (id === request) data.value = result
  } catch (failure) {
    if (id === request) error.value = historyError(failure)
  } finally {
    if (id === request) busy.value = false
  }
}

/** Returns a source line's author/time or the explicit reason no history is available. */
function caption(number: number) {
  const entry = data.value?.lines[number]
  if (entry?.oid) return entry.author + ' · ' + blameTime(entry.time)
  if (data.value?.state === 'untracked') return '未跟踪'
  if (data.value?.state === 'unsupported') return '无法读取提交记录'
  return entry || data.value?.state === 'uncommitted' ? '未提交' : ''
}

watch(() => [props.document.path, props.document.version, props.document.dirty, props.document.external,
  start.value, props.generation], () => { void reload() }, { immediate: true })
onBeforeUnmount(() => { request++; cancelHistory('blamePage') })
</script>

<template>
  <NModal :show="true" preset="card" title="各行提交记录" class="blame-dialog" @update:show="emit('close')">
    <div class="history-toolbar">
      <strong class="file-name" :title="document.path">{{ document.path }}</strong>
      <NButton size="tiny" :disabled="start <= 1 || busy" @click="start -= SIZE">上一页</NButton>
      <NButton size="tiny" :disabled="start + SIZE > source.length || busy" @click="start += SIZE">下一页</NButton>
      <BlLoading v-if="busy" size="small" />
    </div>
    <NAlert v-if="error" type="warning">{{ error }}</NAlert>
    <div class="blame-table" aria-label="各行提交记录">
      <div v-for="(text, index) in lines" :key="start + index" class="blame-row">
        <span>{{ start + index }}</span>
        <NButton v-if="data?.lines[start + index]?.oid" text size="tiny" class="blame-author"
          :title="data?.lines[start + index]?.oid + '\n' + data?.lines[start + index]?.summary"
          @click="emit('select', data!.lines[start + index]!.oid!, data!.lines[start + index]!.path)">{{ caption(start + index) }}</NButton>
        <span v-else>{{ caption(start + index) }}</span>
        <code>{{ text }}</code>
      </div>
    </div>
  </NModal>
</template>
