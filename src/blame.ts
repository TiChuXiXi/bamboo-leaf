// Cache versioned Git attribution by file and line range for the active editor.
import { computed, onBeforeUnmount, shallowRef, ref, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import { blameTime, cancelHistory, historyError, historyRead } from './git-history'
import type { Attribution, BlameLine } from './git-history'

export interface BlameDocument { repo: string; path: string; version: string; dirty: boolean; external: boolean; line: number }
export interface BlameCaption {
  line: number
  text: string
  title: string
  entry?: BlameLine
}

const RANGE = 512

/** Manages the active file's attribution, with a small cache and explicit stale/dirty states. */
export function useBlame(document: ComputedRef<BlameDocument | undefined>, generation: Ref<number>, mode: Ref<string>) {
  const data = shallowRef<Attribution>()
  const loading = ref(false)
  const error = ref('')
  const hoverMessage = ref('')
  const cache = new Map<string, Attribution>()
  const messages = new Map<string, string>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let serial = 0
  const start = computed(() => {
    const line = document.value?.line ?? 1
    return Math.floor((line - 1) / RANGE) * RANGE + 1
  })
  const identity = computed(() => {
    const current = document.value
    if (!current || current.dirty || current.external || mode.value === 'off') return ''
    return JSON.stringify([current.repo, current.path, current.version, generation.value, start.value])
  })

  /** Fetches a whole nearby range once per disk version, then uses the stored data for cursor motion. */
  function request() {
    const key = identity.value
    const current = document.value
    const id = ++serial
    if (timer) clearTimeout(timer)
    cancelHistory('blame', 'hover')
    data.value = cache.get(key)
    error.value = ''
    loading.value = false
    hoverMessage.value = ''
    if (!key || !current || data.value) return
    loading.value = true
    const first = start.value
    timer = setTimeout(async () => {
      try {
        const result = await historyRead(current.repo, 'blame', { path: current.path, version: current.version, start: first, size: RANGE })
        if (id !== serial) return
        cache.set(key, result)
        if (cache.size > 12) cache.delete(cache.keys().next().value!)
        data.value = result
      } catch (failure) {
        if (id === serial) error.value = historyError(failure)
      } finally {
        if (id === serial) loading.value = false
      }
    }, 105)
  }

  const attribution = computed<BlameCaption | undefined>(() => {
    const current = document.value
    if (!current || mode.value === 'off') return
    const line = current.line
    if (current.dirty) return { line, text: '未保存 · 归因待确认', title: '保存当前版本后可核对 Git 归因' }
    if (current.external) return { line, text: '磁盘内容已变化', title: '请先核对编辑器与磁盘版本' }
    if (loading.value) return { line, text: '正在读取 Git 归因…', title: '' }
    if (error.value) return { line, text: '归因暂不可用', title: error.value }
    const entry = data.value?.lines[line]
    if (entry?.oid) {
      const text = [entry.author, blameTime(entry.time), entry.summary].filter(Boolean).join(' · ')
      return { line, text, title: [text, entry.oid, hoverMessage.value].filter(Boolean).join('\n'), entry }
    }
    let text = '未提交 · 无历史归因'
    if (data.value?.state === 'untracked') text = '未跟踪 · 无历史归因'
    if (data.value?.state === 'unsupported') text = '当前文件无法可靠计算归因'
    if (data.value?.state === 'ready' && !entry) text = '该行没有 Git 归因'
    return { line, text, title: text }
  })

  /** Loads the complete hovered commit message only on demand and guards against caret motion. */
  async function hover() {
    const current = document.value
    const oid = attribution.value?.entry?.oid
    if (!current || !oid) return
    const key = current.repo + '\0' + oid
    let message = messages.get(key)
    if (message === undefined) {
      try {
        const result = await historyRead(current.repo, 'detail', { oid, parent: null }, 'hover')
        message = result.message.slice(0, 8192)
        messages.set(key, message)
        if (messages.size > 12) messages.delete(messages.keys().next().value!)
      } catch { return }
    }
    if (attribution.value?.entry?.oid === oid && document.value?.repo === current.repo) {
      hoverMessage.value = message
      return message
    }
  }

  watch(identity, request, { immediate: true })
  watch(() => attribution.value?.entry?.oid, () => { hoverMessage.value = '' })
  onBeforeUnmount(() => {
    serial++
    if (timer) clearTimeout(timer)
    cancelHistory('blame', 'hover')
  })
  return { attribution, hover }
}
