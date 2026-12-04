<script setup lang="ts">
import BlLoading from './BlLoading.vue'
// Present a verifiable Git review scope and advance only through real versioned comparisons.
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { NAlert, NButton, NCheckbox, NInput, NSelect } from 'naive-ui'
import type { Comparison, GitWorkspace } from './git-workspace'
import { compareReview, markReview, readReview, reviewError } from './review'
import type { ReviewEntry, ReviewList, ReviewMode, ReviewRange, ReviewState } from './review'

const props = defineProps<{
  git: GitWorkspace
  markInDiff?: boolean
  opened: boolean
  generation: number
  dirty: string[]
  confirm: (message: string) => Promise<boolean>
  pathFor: (path: string) => string | null
}>()
const emit = defineEmits<{ close: []; diff: [path: string, data: Comparison]; resetDiff: [] }>()
const range = shallowRef<ReviewRange>({ kind: 'working', paths: [] })
const view = shallowRef<ReviewList>()
const started = ref<string | null>(null)
const selected = ref('')
const selectedMode = ref<ReviewMode>('working')
const filter = ref<ReviewState | 'all'>('all')
const choices = ref<string[]>([])
const showRange = ref(false)
const left = ref('')
const right = ref('')
const error = ref('')
const loading = ref(false)
const comparing = ref(false)
const marking = ref(false)
const displayed = ref<string | null>(null)
const seen = ref<ReviewMode[]>([])
let latestList = 0
let latestDiff = 0
let pending = false
let restoreSelection = false
let timer: ReturnType<typeof setTimeout> | undefined

const rows = computed(() => view.value?.rows ?? [])
const visible = computed(() => rows.value.filter(row => filter.value === 'all' || row.state === filter.value))
const entry = computed(() => rows.value.find(row => row.path === selected.value))
const reviewedCount = computed(() => rows.value.filter(row => row.state === 'reviewed').length)
const counts = computed(() => ({
  added: rows.value.filter(row => row.code === 'A').length, modified: rows.value.filter(row => row.code === 'M').length,
  deleted: rows.value.filter(row => row.code === 'D').length, renamed: rows.value.filter(row => row.code === 'R').length,
  plus: rows.value.reduce((total, row) => total + (row.added ?? 0), 0),
  minus: rows.value.reduce((total, row) => total + (row.removed ?? 0), 0),
}))
const stateName: Record<ReviewState, string> = { reviewed: '已审阅', changed: '需复审', unreviewed: '未审阅' }
const filters = [{ value: 'all', label: '全部' }, ...Object.entries(stateName).map(([value, label]) => ({ value, label }))]
const stageableSelection = computed(() => choices.value.filter(path => rows.value.find(row => row.path === path)?.stageable))
const canStage = computed(() => range.value.kind === 'working' && props.git.snapshot.value?.writable &&
  !props.git.snapshot.value.operation && !props.git.action.value && !!stageableSelection.value.length)
const shownVersion = computed(() => !!entry.value?.fingerprint && displayed.value === entry.value.fingerprint)
const canMark = computed(() => shownVersion.value && !comparing.value && !marking.value &&
  (range.value.kind === 'revisions' || !entry.value || entry.value.index === '.' || entry.value.working === '.' ||
    (seen.value.includes('index') && seen.value.includes('working'))))

/** Coalesces external file/index notifications while retaining the last rendered review state. */
function schedule() {
  if (!props.opened) return
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => { void reload() }, 130)
}

/** Refreshes only the currently selected scope, preserving the active path and verified comparisons. */
async function reload() {
  const repo = props.git.repo.value
  if (repo === null || !props.opened) return
  if (loading.value) { pending = true; return }
  const request = ++latestList
  loading.value = true
  pending = false
  error.value = ''
  try {
    const data = await readReview(repo, range.value)
    if (request !== latestList) return
    if (started.value === null) started.value = data.baseline
    view.value = data
    choices.value = choices.value.filter(path => data.rows.some(row => row.path === path))
    const row = data.rows.find(row => row.path === selected.value)
    if (!row) {
      selected.value = ''
      displayed.value = null
      emit('resetDiff')
    } else if (restoreSelection || (displayed.value && displayed.value !== row.fingerprint)) {
      restoreSelection = false
      if (displayed.value !== row.fingerprint) seen.value = []
      displayed.value = null
      // A newly staged or unstaged path can invalidate the previously displayed layer.
      const previous = selectedMode.value
      const available = previous === 'index' ? row.index !== '.' : row.working !== '.' || row.stageable
      void open(row, available ? previous : undefined)
    }
  } catch (failure) {
    if (request === latestList) error.value = reviewError(failure)
  } finally {
    if (request === latestList) {
      loading.value = false
      if (pending) schedule()
    }
  }
}

/** Opens a single real file layer and records which versions have actually been displayed. */
async function open(row: ReviewEntry, requested?: ReviewMode) {
  const repo = props.git.repo.value
  if (repo === null || row.conflict || !props.opened) return
  const generation = ++latestDiff
  if (selected.value !== row.path) { displayed.value = null; seen.value = [] }
  selected.value = row.path
  const mode = requested ?? (row.index !== '.' && row.working === '.' ? 'index' : 'working')
  selectedMode.value = mode
  comparing.value = true
  error.value = ''
  try {
    const result = await compareReview(repo, range.value, row.path, mode)
    if (generation === latestDiff) {
      if (displayed.value !== result.fingerprint) seen.value = []
      displayed.value = result.fingerprint
      seen.value = [...new Set([...seen.value, mode])]
      emit('diff', row.path, result.diff)
      if (row.fingerprint !== result.fingerprint) schedule()
    }
  } catch (failure) {
    if (generation === latestDiff) { error.value = reviewError(failure); displayed.value = null; emit('resetDiff') }
  } finally { if (generation === latestDiff) comparing.value = false }
}

/** Replaces the scope explicitly and drops selections tied to the old scope. */
function switchRange(next: ReviewRange) {
  latestList++
  latestDiff++
  loading.value = false
  comparing.value = false
  range.value = next
  choices.value = []
  view.value = undefined
  started.value = null
  selected.value = ''
  displayed.value = null
  seen.value = []
  emit('resetDiff')
  void reload()
}

/** Moves to the adjacent visible file or to the next file that needs review. */
function step(direction: number, pendingOnly = false) {
  const candidates = pendingOnly ? visible.value.filter(row => row.state !== 'reviewed' && !row.conflict)
    : visible.value.filter(row => !row.conflict)
  if (!candidates.length) return
  const position = candidates.findIndex(row => row.path === selected.value)
  const next = candidates[position < 0 ? 0 : Math.min(candidates.length - 1, Math.max(0, position + direction))]
  if (next) void open(next)
}

/** Saves or clears the current version flag via the native digest check. */
async function mark(value = true) {
  const repo = props.git.repo.value
  const row = entry.value
  const fingerprint = displayed.value
  if (repo === null || !row || !fingerprint || !canMark.value) return
  marking.value = true
  error.value = ''
  try {
    await markReview(repo, range.value, row.path, fingerprint, value)
    await reload()
  } catch (failure) { error.value = reviewError(failure); schedule() }
  finally { marking.value = false }
}

/** Uses the existing staged-file command with the exact reviewed workbench snapshot. */
async function stage() {
  if (!canStage.value || !view.value?.stamp) return
  const selected = stageableSelection.value
  const baseline = view.value
  const scope = range.value
  const repo = props.git.repo.value
  if (repo === null || !baseline.stamp) return
  if (selected.some(path => props.dirty.includes(props.pathFor(path) ?? ''))) {
    error.value = '存在未保存的所选文件，请先处理编辑器缓冲。'
    return
  }
  const confirm = await props.confirm('将以下工作区文件暂存？\n\n' + selected.join('\n'))
  if (!confirm || repo !== props.git.repo.value || scope !== range.value) return
  try {
    // Git porcelain status can stay identical when an already modified file changes again.
    const current = await readReview(repo, scope)
    const stale = selected.some(path => {
      const original = baseline.rows.find(row => row.path === path)
      const next = current.rows.find(row => row.path === path)
      return !original?.fingerprint || !next?.stageable || next.fingerprint !== original.fingerprint
        || props.dirty.includes(props.pathFor(path) ?? '')
    })
    if (current.stamp !== baseline.stamp || stale || repo !== props.git.repo.value || scope !== range.value) {
      error.value = '所选文件无法核对，或版本已变化。请刷新后重新确认暂存。'
      return
    }
    if (await props.git.run('stage', { paths: selected, confirmed: true }, baseline.stamp)) choices.value = []
    else error.value = props.git.notice.value
    void reload()
  } catch (failure) { error.value = reviewError(failure) }
}

/** Updates the selection independently of the file currently shown in the Diff. */
function pick(path: string, enabled: boolean) {
  choices.value = enabled ? [...new Set([...choices.value, path])] : choices.value.filter(value => value !== path)
}

watch(() => props.opened, opened => {
  if (opened) { schedule(); return }
  // Keep review selection while hidden without allowing delayed results to reopen a Diff.
  latestList++
  latestDiff++
  loading.value = false
  comparing.value = false
  restoreSelection = !!selected.value
  if (timer) clearTimeout(timer)
})
watch(() => props.generation, () => { if (range.value.kind === 'working') schedule() })
watch(props.git.repo, () => switchRange({ kind: 'working', paths: [] }), { immediate: true })
onBeforeUnmount(() => {
  latestList++; latestDiff++
  if (timer) clearTimeout(timer)
})
// Share the real review progress and its write guard with the active Diff toolbar.
const reviewTotal = computed(() => rows.value.length)
const reviewProgress = computed(() => reviewedCount.value + '/' + reviewTotal.value)
defineExpose({ step, mark, canMark, reviewProgress, reviewedCount, reviewTotal })
</script>

<template>
  <aside class="git-panel review-panel" aria-label="变更审阅">
    <div class="git-panel-controls">
      <div class="actions">
        <strong>变更审阅</strong>
        <NButton size="tiny" quaternary @click="showRange = !showRange">审阅范围</NButton>
        <NButton size="tiny" quaternary @click="reload">刷新</NButton>
        <NButton size="tiny" quaternary aria-label="关闭变更审阅" @click="emit('close')">关闭</NButton>
      </div>
      <span class="side-note">{{ range.kind === 'revisions' ? '两次提交' : range.paths.length ? '所选文件' : '当前工作区全部变更' }}
        · {{ reviewedCount }}/{{ rows.length }} 已审阅</span>
      <span v-if="view" class="side-note" :title="view.baseline ?? ''">
        基线 {{ view.baseline?.slice(0, 12) ?? '空树' }}
        <template v-if="view.target"> → {{ view.target.slice(0, 12) }}</template>
        <template v-else-if="started && started !== view.baseline"> · 开始时 {{ started.slice(0, 12) }}</template>
      </span>
      <p class="side-note">范围可能包含已有改动，按实际 Git 版本核对。</p>
      <div v-if="showRange" class="review-range">
        <NButton size="tiny" @click="switchRange({ kind: 'working', paths: [] })">全部工作区</NButton>
        <NButton size="tiny" :disabled="!choices.length" @click="switchRange({ kind: 'working', paths: [...choices] })">限定为所选文件</NButton>
        <NInput v-model:value="left" size="tiny" placeholder="左侧完整提交 Hash" />
        <NInput v-model:value="right" size="tiny" placeholder="右侧完整提交 Hash" />
        <NButton size="tiny" :disabled="!left || !right" @click="switchRange({ kind: 'revisions', left: left.trim(), right: right.trim() })">审阅两次提交</NButton>
      </div>
      <NAlert v-if="error" type="warning">{{ error }}</NAlert>
      <BlLoading v-if="loading || comparing || marking" size="small" />
      <span v-if="view?.limited" class="side-note">已显示有限范围，请缩小审阅范围。</span>
      <span v-if="view" class="side-note">新增 {{ counts.added }} · 修改 {{ counts.modified }} · 删除 {{ counts.deleted }} · 重命名 {{ counts.renamed }}
        · +{{ counts.plus }} −{{ counts.minus }}（可统计）</span>
      <NSelect v-model:value="filter" :options="filters" aria-label="筛选审阅状态" size="tiny" />
      <div class="actions">
        <NButton size="tiny" :disabled="!visible.length" @click="step(-1)">上一文件</NButton>
        <NButton size="tiny" :disabled="!visible.length" @click="step(1)">下一文件</NButton>
        <NButton size="tiny" :disabled="!visible.some(row => row.state !== 'reviewed' && !row.conflict)" @click="step(1, true)">下个未审阅</NButton>
      </div>
    </div>
    <div class="git-groups review-list">
      <div v-for="row in visible" :key="row.path" class="git-row review-row" :class="{ 'review-selected': row.path === selected }"
        :data-review-state="row.state" :data-review-path="row.path">
        <NCheckbox v-if="range.kind === 'working'" :checked="choices.includes(row.path)" size="small" :aria-label="'选中 '+row.path"
          @update:checked="value => pick(row.path, value)" />
        <NButton quaternary size="tiny" class="git-file" :disabled="row.conflict"
          :title="row.original ? row.original + ' → ' + row.path : row.path" @click="open(row)">
          <span class="file-name">{{ row.path }}</span><span class="git-kind">{{ row.code }} · {{ stateName[row.state] }}</span>
        </NButton>
      </div>
      <span v-if="!visible.length && !loading" class="side-note">此范围暂无变更</span>
    </div>
    <div class="git-panel-controls review-actions">
      <div v-if="entry && range.kind === 'working'" class="actions">
        <NButton size="tiny" quaternary :disabled="entry.index === '.' || entry.conflict" @click="open(entry, 'index')">暂存差异</NButton>
        <NButton size="tiny" quaternary :disabled="(entry.working === '.' && !entry.stageable) || entry.conflict" @click="open(entry, 'working')">工作区差异</NButton>
      </div>
      <span v-if="shownVersion && !canMark && range.kind === 'working'" class="side-note">该文件同时有两类差异，请查看两侧。</span>
      <div class="actions">
        <NButton v-if="!markInDiff" size="tiny" type="primary" :disabled="!canMark" @click="mark(true)">标记已审阅</NButton>
        <NButton size="tiny" :disabled="!canMark || entry?.state !== 'reviewed'" @click="mark(false)">取消标记</NButton>
        <NButton v-if="range.kind === 'working'" size="tiny" :disabled="!canStage" @click="stage">暂存所选文件</NButton>
      </div>
    </div>
  </aside>
</template>
