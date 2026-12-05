// Cache versioned Git attribution by file and line range for the active editor.
import { computed, onBeforeUnmount, shallowRef, ref, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import { blameTime, cancelHistory, historyRead } from './git-history'
import type { Attribution, BlameLine } from './git-history'

export interface BlameDocument { repo: string; path: string; version: string; dirty: boolean; external: boolean; line: number }
export interface BlameCaption {
  line: number
  text: string
  title: string
  entry: BlameLine & { oid: string }
}

const RANGE = 512

/** Returns a confirmed commit and its on-demand message, caching blame by file version and range. */
export function useBlame(document: ComputedRef<BlameDocument | undefined>, generation: Ref<number>, mode: Ref<string>) {
  const data = shallowRef<{ key: string; result: Attribution }>()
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
    const cached = cache.get(key)
    data.value = cached && { key, result: cached }
    hoverMessage.value = ''
    if (!key || !current || data.value) return
    const first = start.value
    timer = setTimeout(async () => {
      try {
        const result = await historyRead(current.repo, 'blame', { path: current.path, version: current.version, start: first, size: RANGE })
        if (id !== serial) return
        cache.set(key, result)
        if (cache.size > 12) cache.delete(cache.keys().next().value!)
        data.value = { key, result }
      } catch {
        // Leave the editor clear. The explicit file commit dialog can report lookup failures.
      }
    }, 105)
  }

  const attribution = computed<BlameCaption | undefined>(() => {
    const current = document.value
    // Ignore the previous range or document even before its watcher schedules the new request.
    if (!current || !data.value || data.value.key !== identity.value) return
    const entry = data.value.result.lines[current.line]
    if (!entry?.oid) return
    const text = [entry.author, blameTime(entry.time), entry.summary].filter(Boolean).join(' · ')
    return { line: current.line, text, title: [text, entry.oid, hoverMessage.value].filter(Boolean).join('\n'), entry: { ...entry, oid: entry.oid } }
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
