// Keep the lazy directory cache separate from the flattened virtual tree rendered by Naive UI.
import { computed, ref, shallowRef } from 'vue'
import type { TreeOption } from 'naive-ui'
import { listDirectory } from './ipc'
import type { FileChanges, TreePage } from './ipc'

export interface WorkspaceNode extends TreeOption {
  key: string
  label: string
  entryKind: 'directory' | 'file' | 'link' | 'more'
  children?: WorkspaceNode[]
}

/** Returns helpers for paged, lazy directory loading, locating a file, and event-driven refresh. */
export function useFileTree() {
  const cache = shallowRef(new Map<string, TreePage>())
  const expanded = ref<string[]>([])
  const selected = ref<string[]>([])
  const generated = ref(false)
  let generation = 0
  const pending = new Map<string, Promise<void>>()

  /** Loads one page of a relative directory, merging the page if requested. Returns when IPC settles. */
  function load(name = '', append = false) {
    const suffix = append ? 'more' : 'first'
    const id = name + '\0' + suffix
    const current = pending.get(id)
    if (current) return current
    const previous = cache.value.get(name)
    const epoch = generation
    const task = listDirectory(name, append ? previous?.entries.length ?? 0 : 0, generated.value)
      .then(page => {
        if (epoch !== generation) return
        const next = new Map(cache.value)
        if (append && previous) page = {
          ...page, entries: [...previous.entries, ...page.entries],
        }
        next.set(name, page)
        cache.value = next
      }).finally(() => { if (pending.get(id) === task) pending.delete(id) })
    pending.set(id, task)
    return task
  }

  /** Converts a cached directory into Naive Tree options. Unopened folders have lazy children. */
  function nodes(parent: string): WorkspaceNode[] {
    const page = cache.value.get(parent)
    if (!page) return []
    const options = page.entries.map(entry => {
      const key = parent ? parent + '/' + entry.name : entry.name
      return {
        key, label: entry.name, entryKind: entry.kind, isLeaf: entry.kind !== 'directory',
        children: entry.kind === 'directory' && cache.value.has(key) ? nodes(key) : undefined,
      }
    }) as WorkspaceNode[]
    if (page.more) options.push({ key: parent + '/?more', label: '加载更多', entryKind: 'more', isLeaf: true })
    return options
  }

  /** Loads all ancestors in order and selects name when its containing page is available. */
  async function locate(name: string) {
    const parts = name.split('/')
    let folder = ''
    const open: string[] = []
    for (const part of parts) {
      if (!cache.value.has(folder)) await load(folder)
      while (true) {
        const page = cache.value.get(folder)
        if (!page || page.entries.some(item => item.name === part) || !page.more) break
        await load(folder, true)
      }
      folder = folder ? folder + '/' + part : part
      if (folder !== name) open.push(folder)
    }
    expanded.value = [...new Set([...expanded.value, ...open])]
    selected.value = [name]
  }

  /** Refreshes cached affected parents, or the visible tree on an overflow. Keeps directory tracking bounded. */
  async function refresh(batch: FileChanges = { paths: [], rescan: true }) {
    const visible = new Set(['', ...expanded.value])
    const branches = batch.rescan ? visible : new Set(batch.paths.map(path => path.split('/').slice(0, -1).join('/')))
    for (const branch of branches) {
      if (visible.has(branch) && cache.value.has(branch)) {
        try { await load(branch) } catch {
          if (branch === '') throw Error('无法刷新项目根目录。')
          const next = new Map(cache.value)
          next.delete(branch)
          cache.value = next
        }
      }
    }
  }

  /** Resets the cache after changing visibility rules, then reloads the root and expanded branches. */
  async function reset() {
    generation++
    pending.clear()
    cache.value = new Map()
    await load()
    for (const path of expanded.value) {
      try { await load(path) } catch { /* Gone directories are omitted from the rebuilt tree. */ }
    }
  }

  return { data: computed(() => nodes('')), limited: computed(() => !!cache.value.get('')?.limited),
    expanded, selected, generated, load, locate, refresh, reset }
}
