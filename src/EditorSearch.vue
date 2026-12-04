<!-- Compact local search controls that share CodeMirror's real query and document state. -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { NButton, NIcon, NInput } from 'naive-ui'
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Replace, Search, X } from '@lucide/vue'
import { closeSearchPanel, findNext, findPrevious, getSearchQuery, replaceAll, replaceNext, SearchQuery, setSearchQuery } from '@codemirror/search'
import type { EditorView } from '@codemirror/view'

const props = defineProps<{ view: EditorView }>()
const searchInput = ref<InstanceType<typeof NInput>>()
const query = ref(getSearchQuery(props.view.state))
const replacementOpen = ref(false)
const count = ref<number | null>(null)
let countTimer: ReturnType<typeof setTimeout> | undefined
const editable = computed(() => !props.view.state.readOnly)
const canSearch = computed(() => query.value.valid)
const countText = computed(() => !query.value.search ? '' : !query.value.valid ? '表达式无效'
  : count.value === null ? '正在统计' : count.value >= 10000 ? '10000+ 项' : count.value + ' 项')

/** Counts matches after editing pauses. Large result sets are bounded to keep the editor responsive. */
function scheduleCount(): void {
  if (countTimer) clearTimeout(countTimer)
  if (!query.value.valid) { count.value = 0; return }
  count.value = null
  countTimer = setTimeout(() => {
    const cursor = query.value.getCursor(props.view.state)
    let total = 0
    while (total < 10000 && !cursor.next().done) total++
    count.value = total
  }, 120)
}

/** Reads the current CodeMirror query after an external transaction and refreshes the match count. */
function refresh(): void {
  query.value = getSearchQuery(props.view.state)
  scheduleCount()
}

/** Updates one query field and dispatches the complete search state to CodeMirror. */
function update(values: Partial<{ search: string; replace: string; caseSensitive: boolean; regexp: boolean; wholeWord: boolean }>): void {
  const next = new SearchQuery({ ...query.value, ...values })
  props.view.dispatch({ effects: setSearchQuery.of(next) })
}

/** Handles local search navigation and closes the panel without changing document content. */
function keyboard(event: KeyboardEvent): void {
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeSearchPanel(props.view) }
  else if (event.key === 'Enter' && !(event.target as HTMLElement).closest('.bl-search-replace-row')) {
    event.preventDefault()
    ;(event.shiftKey ? findPrevious : findNext)(props.view)
  }
}

// Mark the native input so CodeMirror can focus it when the panel opens.
onMounted(() => { searchInput.value?.$el.querySelector('input')?.setAttribute('main-field', 'true') })
onBeforeUnmount(() => { if (countTimer) clearTimeout(countTimer) })
defineExpose({ refresh })
refresh()
</script>

<template>
  <section class="bl-editor-search" aria-label="文件内查找和替换" @keydown="keyboard">
    <div class="bl-search-row">
      <NButton quaternary size="tiny" :aria-label="replacementOpen ? '收起替换' : '展开替换'" :aria-expanded="replacementOpen" @click="replacementOpen = !replacementOpen">
        <NIcon :component="replacementOpen ? ChevronDown : ChevronRight" />
      </NButton>
      <NInput ref="searchInput" :value="query.search" size="small" placeholder="查找当前文件" aria-label="查找当前文件"
        @update:value="value => update({ search: value })">
        <template #prefix><NIcon :component="Search" /></template>

      </NInput>
      <div class="bl-search-options" role="group" aria-label="查找选项">
        <NButton quaternary size="tiny" aria-label="区分大小写" :aria-pressed="query.caseSensitive" @click="update({ caseSensitive: !query.caseSensitive })">Aa</NButton>
        <NButton quaternary size="tiny" aria-label="全字匹配" :aria-pressed="query.wholeWord" @click="update({ wholeWord: !query.wholeWord })">词</NButton>
        <NButton quaternary size="tiny" aria-label="正则表达式" :aria-pressed="query.regexp" @click="update({ regexp: !query.regexp })">.*</NButton>
      </div>
      <span class="bl-search-count" role="status">{{ countText }}</span>
      <NButton quaternary size="tiny" aria-label="上一个匹配" :disabled="!canSearch" @click="findPrevious(view)"><NIcon :component="ArrowUp" /></NButton>
      <NButton quaternary size="tiny" aria-label="下一个匹配" :disabled="!canSearch" @click="findNext(view)"><NIcon :component="ArrowDown" /></NButton>
      <NButton quaternary size="tiny" class="bl-search-close" aria-label="关闭查找" @click="closeSearchPanel(view)"><NIcon :component="X" /></NButton>
    </div>
    <div v-if="replacementOpen" class="bl-search-row bl-search-replace-row">
      <span class="bl-search-row-spacer"><NIcon :component="Replace" /></span>
      <NInput :value="query.replace" size="small" placeholder="替换为" aria-label="替换为" :disabled="!editable"
        @update:value="value => update({ replace: value })" />
      <NButton size="tiny" secondary :disabled="!canSearch || !editable" @click="replaceNext(view)">替换</NButton>
      <NButton size="tiny" secondary :disabled="!canSearch || !editable" @click="replaceAll(view)">全部替换</NButton>
    </div>
  </section>
</template>
<style scoped>
/* Compact editor-local controls inherit the current workbench theme and wrap within split panes. */
.bl-editor-search { padding: 6px 8px; color: var(--text); background: var(--panel); border-bottom: 1px solid var(--border); }
.bl-search-row { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; min-width: 0; }
.bl-search-row + .bl-search-row { margin-top: 5px; }
.bl-search-row :deep(.n-input) { flex: 0 1 300px; min-width: 130px; background: var(--editor); color: var(--text); }
.bl-search-row :deep(.n-input__input-el) { color: var(--text); caret-color: var(--accent); }
.bl-search-row :deep(.n-input__placeholder), .bl-search-count { color: var(--muted); }
.bl-search-row :deep(.n-input__border), .bl-search-row :deep(.n-input__state-border) { border-color: var(--border); }
.bl-search-row :deep(.n-input--focus .n-input__state-border) { border-color: var(--accent); }
.bl-search-row :deep(.n-button) { color: var(--text); }
.bl-search-options { display: flex; gap: 2px; }
.bl-search-options :deep(.n-button[aria-pressed="true"]) { color: var(--accent); background: var(--selected); }
.bl-search-count { min-width: 56px; font-size: 12px; white-space: nowrap; }
.bl-search-close { margin-inline-start: auto; }
.bl-search-row-spacer { display: inline-flex; width: 24px; justify-content: center; color: var(--muted); }
</style>
