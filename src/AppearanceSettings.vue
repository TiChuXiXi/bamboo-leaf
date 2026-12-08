<script setup lang="ts">
import BlLoading from './BlLoading.vue'
// Edit appearance drafts against the live workbench and save explicit local preferences.
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { Activity, Check, Code, Minus, Paintbrush, Palette, RefreshCw, Search, Settings, X } from '@lucide/vue'
import {
  NAlert, NButton, NCheckbox, NColorPicker, NIcon, NInput, NInputNumber, NModal, NSelect, NTabPane, NTabs,
} from 'naive-ui'
import {
  appearanceError, builtins, cancelTasks, diagnostics, exportTheme, importTheme, newTheme, newWallpaper,
  pickWallpaper, regionOptions, saveAppearance,
} from './appearance-client'
import type { AppearanceBook, AppearanceView, Builtin, Diagnostics, Region, RegionName, Theme, Wallpaper } from './appearance-client'
import { cssTokens, resolveTheme } from './theme'

const props = defineProps<{
  visible: boolean
  view: AppearanceView
  current: string
  systemDark: boolean
  projectFile?: string
  hasProject: boolean
  initialScope: 'project' | 'global'
  initialSection?: 'simple' | 'behavior'
  confirm: (message: string) => Promise<boolean>
  confirmUnsaved: (exitWindow: boolean) => Promise<boolean | null>
  apply: (view: AppearanceView, selection: string | null) => Promise<void>
}>()
const emit = defineEmits<{
  close: []
  'update:visible': [visible: boolean]
  preview: [selection: string, draft?: Theme]
}>()
// Pin the revision when the dialog opens so another window cannot silently overwrite the draft.
const revision = ref(props.view.revision)
const selection = ref(props.current)
const currentTheme = props.view.book.themes.find(theme => theme.id === props.current)
const draft = ref<Theme | undefined>(currentTheme ? copy(currentTheme) : undefined)
const behavior = ref(copy(props.view.book.behavior))
const library = ref(copy(props.view.book.themes))
// Edit the persisted scope even when the window has a project that inherits the global theme.
const scope = ref(props.initialScope)
const area = ref<RegionName>('editor')
const wallSlot = ref<'wallpaper' | 'editorWallpaper'>('wallpaper')
const tab = ref<string>(props.initialSection ?? 'simple')
const loading = ref(false)
const error = ref('')
const notice = ref('')
const report = shallowRef<Diagnostics>()
let diagnosticRequest = 0
const serializedDraft = computed(() => JSON.stringify({
  selection: selection.value, draft: draft.value, library: library.value, behavior: behavior.value, scope: scope.value,
}))
const original = ref(serializedDraft.value)
const modified = computed(() => serializedDraft.value !== original.value)
const query = ref('')
const settingsFields = ref<HTMLElement>()
const categories = [
  { id: 'simple', label: '外观与主题', icon: Paintbrush, keywords: '壁纸 背景 主题 透明度 字体 密度' },
  { id: 'regions', label: '区域与配色', icon: Palette, keywords: '颜色 区域 继承 覆写' },
  { id: 'editor', label: '编辑器语法', icon: Code, keywords: '字号 行高 语法 高亮 字体' },
  { id: 'behavior', label: '常用偏好', icon: Settings, keywords: '项目 编辑器 Git 快捷键 搜索' },
  { id: 'diagnostics', label: '诊断', icon: Activity, keywords: 'Git 搜索 任务 版本 取消' },
]
const matchingCategories = computed(() => categories.filter(item => (item.label + ' ' + item.keywords).toLowerCase().includes(query.value.trim().toLowerCase())))
const choices = computed(() => [...builtins, ...library.value.map(theme => ({ label: theme.name, value: theme.id }))])
const preview = computed(() => resolveTheme(selection.value, library.value, props.systemDark, draft.value))
const activeCategory = computed(() => categories.find(item => item.id === tab.value))

/** Selects a category by id and resets the form scroll on a category change. Returns nothing. */
function selectCategory(id: string) {
  const changed = tab.value !== id
  tab.value = id
  if (changed) void nextTick(() => { if (settingsFields.value) settingsFields.value.scrollTop = 0 })
}
// Cards show real preset colors independently of the draft applied to the workbench.
const themeCards = builtins.slice(0, 3).map(preset => ({
  ...preset, tokens: cssTokens(resolveTheme(preset.value, [], false)),
}))
const densities = [{ value: 'compact', label: '紧凑' }, { value: 'normal', label: '标准' }, { value: 'comfortable', label: '舒适' }] as const
const selectedRegion = computed(() => draft.value?.regions[area.value] ?? {})
const wallpaper = computed(() => draft.value?.[wallSlot.value] ?? undefined)
const colors = [
  ['accent', '主题色'], ['background', '工位背景'], ['panel', '面板'], ['editor', '编辑区'], ['text', '文字'],
  ['muted', '次要文字'], ['border', '边框'], ['selected', '选中状态'], ['warning', '警示'], ['success', 'Git 新增'],
  ['accentHover', '悬停'], ['diffAdded', '差异新增行'], ['diffRemoved', '差异删除行'],
  ['diffInlineAdded', '新增行内'], ['diffInlineRemoved', '删除行内'],
] as const
const regionColors = [['background', '背景'], ['text', '文字和图标'], ['muted', '次要文字'], ['border', '分隔线'], ['accent', '强调'], ['selected', '选中']] as const
const syntaxColors = [['keyword', '关键字'], ['comment', '注释'], ['string', '字符串'], ['number', '数值'], ['type', '类型'],
  ['function', '函数'], ['gutter', '行号'], ['line', '当前行'], ['selection', '选区'], ['caret', '光标'],
  ['search', '搜索匹配'], ['blame', '行提交记录'], ['indent', '缩进线']] as const
const encodings = ['UTF-8', 'GBK', 'GB18030', 'Big5', 'UTF-16LE', 'UTF-16BE', 'windows-1252'].map(value => ({ label: value, value }))
const browserVersion = navigator.userAgent.match(/Edg\/([\d.]+)/)?.[1] ?? navigator.userAgent.match(/Chrome\/([\d.]+)/)?.[1] ?? '可用'

/** Copies serialized configuration without reactive proxies or shared references. */
function copy<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T }

/** Selects a preset or makes a writable draft from the chosen library item. */
function choose(id: string) {
  selection.value = id
  const value = library.value.find(theme => theme.id === id)
  draft.value = value ? copy(value) : undefined
  error.value = ''
}

/** Creates a private copy from the currently previewed theme and keeps its inherited style. */
function duplicate() {
  const clone = draft.value ? copy(draft.value) : newTheme(selection.value as Builtin, '我的主题')
  const label = choices.value.find(item => item.value === selection.value)?.label ?? '主题'
  clone.id = newTheme(clone.base, label).id
  clone.name = (label + ' 副本').slice(0, 64)
  selection.value = clone.id
  draft.value = clone
}

/** Applies the selected color to the preview draft. Creates a private copy on the first preset edit. */
function setAccent(value: string): void {
  if (value === preview.value.tokens.accent) return
  if (!draft.value) duplicate()
  if (draft.value) draft.value.tokens.accent = value
}

/** Applies an interface density to the draft without writing the preset or saving settings. */
function setDensity(value: Theme['density']): void {
  if (value === (draft.value?.density ?? 'normal')) return
  if (!draft.value) duplicate()
  if (draft.value) draft.value.density = value
}

/** Restores the current draft's inherited look, or reselects the default built-in preset. */
function resetTheme() {
  if (draft.value) {
    const { id, base, name } = draft.value
    draft.value = { ...newTheme(base, name), id }
  } else choose('light')
}

/** Updates one regional value without copying unrelated settings. */
function updateRegion<Key extends keyof Region>(key: Key, value: Region[Key]) {
  if (!draft.value) return
  draft.value.regions[area.value] = { ...selectedRegion.value, [key]: value }
}

/** Updates one managed wallpaper field in the current draft. */
function updateWall<Key extends keyof Wallpaper>(key: Key, value: Wallpaper[Key]) {
  if (wallpaper.value) wallpaper.value[key] = value
}

/** Updates the files panel opacity from the simple controls without changing the advanced region selection. */
function setFileOpacity(value: number | null) {
  if (draft.value) draft.value.regions.files = { ...draft.value.regions.files, opacity: value }
}

/** Copies an explicitly chosen image and previews it in the selected wallpaper slot. */
async function chooseImage(project = false) {
  if (!draft.value) return
  loading.value = true
  error.value = ''
  try {
    const key = await pickWallpaper(project ? props.projectFile : undefined)
    if (key && draft.value) draft.value[wallSlot.value] = { ...(wallpaper.value ?? newWallpaper(key)), asset: key, enabled: true }
  } catch (failure) { error.value = appearanceError(failure) }
  finally { loading.value = false }
}

/** Imports a validated local package as a separate unsaved draft, preserving existing names or IDs. */
async function importDraft(project = false) {
  loading.value = true
  error.value = ''
  try {
    const value = await importTheme(project ? props.projectFile : undefined)
    if (!value) return
    if (library.value.some(theme => theme.id === value.id)) value.id = newTheme(value.base, value.name).id
    selection.value = value.id
    draft.value = value
  } catch (failure) { error.value = appearanceError(failure) }
  finally { loading.value = false }
}

/** Exports the current draft or serialized preset using the native save dialog. */
async function exportDraft(pack: boolean) {
  const value = draft.value ?? newTheme(preview.value.preset, choices.value.find(item => item.value === selection.value)?.label ?? '自定义主题')
  loading.value = true
  error.value = ''
  try { if (await exportTheme(copy(value), pack)) notice.value = '主题已导出。' }
  catch (failure) { error.value = appearanceError(failure) }
  finally { loading.value = false }
}

/** Removes the selected local copy after review confirmation; disk changes wait for Save. */
async function deleteTheme() {
  const value = draft.value
  if (!value || !(await props.confirm('删除自定义主题「' + value.name + '」？保存设置时生效。'))) return
  library.value = library.value.filter(item => item.id !== value.id)
  if (behavior.value.defaultTheme === value.id) behavior.value.defaultTheme = null
  choose(value.base)
}

/**
 * Writes the draft, applies its scope and updates the saved baseline. When closeAfter is true,
 * dismisses settings on success. Resolves to false if busy or if a write fails, keeping the draft.
 */
async function save(closeAfter = true): Promise<boolean> {
  if (loading.value) return false
  const saved = library.value.filter(item => item.id !== draft.value?.id)
  if (draft.value) saved.push(copy(draft.value))
  const book: AppearanceBook = { version: 1, themes: saved, behavior: copy(behavior.value) }
  if (scope.value === 'global') book.behavior.defaultTheme = selection.value
  loading.value = true
  error.value = ''
  try {
    const view = await saveAppearance(revision.value, book)
    revision.value = view.revision
    await props.apply(view, scope.value === 'project' ? selection.value : null)
    library.value = copy(view.book.themes)
    behavior.value = copy(view.book.behavior)
    original.value = serializedDraft.value
    if (closeAfter) emit('close')
    else notice.value = '已应用设置。'
    return true
  } catch (failure) {
    error.value = appearanceError(failure)
    return false
  } finally { loading.value = false }
}

/** Checks whether settings or the containing window may close. May save the draft or reveal a save error. */
async function canClose(exitWindow = false): Promise<boolean> {
  if (loading.value) return false
  if (!modified.value) return true
  const decision = await props.confirmUnsaved(exitWindow)
  if (decision === null) return false
  if (!decision) return true
  if (await save(false)) return true
  // A failed save during exit must expose the error even if the settings were minimized.
  emit('update:visible', true)
  return false
}

/** Waits for the close decision, then dismisses the settings session. Takes no arguments. */
async function close(): Promise<void> {
  if (await canClose()) emit('close')
}
defineExpose({ canClose, modified })

/** Computes readable contrast between the effective foreground and a solid theme surface. */
function luminance(color: string) {
  const channels = [1, 3, 5].map(start => Number.parseInt(color.slice(start, start + 2), 16) / 255)
    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722
}
const lowContrast = computed(() => {
  const tokens = preview.value.tokens
  const a = luminance(tokens.text)
  const b = luminance(tokens.panel)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) < 4.5
})

/** Samples live local diagnostics, dropping responses from a previous tab or closed modal. */
async function refreshDiagnostics() {
  if (!props.hasProject) return
  const id = ++diagnosticRequest
  try {
    const data = await diagnostics()
    if (id === diagnosticRequest) report.value = data
  } catch (failure) { if (id === diagnosticRequest) error.value = appearanceError(failure) }
}

/** Cancels the exact local class shown in diagnostics and reads the next observed state. */
async function stop(kind: 'git' | 'search' | 'history') {
  await cancelTasks(kind)
  await refreshDiagnostics()
}

watch(() => [selection.value, draft.value], () => emit('preview', selection.value, draft.value), { deep: true })
watch(tab, value => { if (value === 'diagnostics') void refreshDiagnostics() })
onBeforeUnmount(() => { diagnosticRequest++ })
</script>

<template>
  <!-- Keep the settings session and form mounted while the modal is minimized. -->
  <NModal :show="visible" display-directive="show" preset="card" aria-label="工作台设置" class="appearance-dialog"
    :segmented="{ footer: true }" :closable="false" :mask-closable="false" :close-on-esc="!loading" @update:show="close">
    <template #header><span class="settings-title">设置</span></template>
    <template #header-extra>
      <div class="settings-window-actions">
        <NButton quaternary size="small" title="最小化设置" aria-label="最小化设置" :disabled="loading" @click="emit('update:visible', false)">
          <NIcon :component="Minus" />
        </NButton>
        <NButton quaternary size="small" title="关闭设置" aria-label="关闭设置" :disabled="loading" @click="close">
          <NIcon :component="X" />
        </NButton>
      </div>
    </template>
    <div class="settings-center" :inert="loading">
      <nav class="settings-navigation" aria-label="设置分类">
        <NInput v-model:value="query" size="small" clearable placeholder="搜索设置" aria-label="搜索设置"
          @keydown.enter="!$event.isComposing && matchingCategories[0] && selectCategory(matchingCategories[0].id)">
          <template #prefix><NIcon :component="Search" /></template>
        </NInput>
        <NButton v-for="category in matchingCategories" :key="category.id" quaternary
          :aria-pressed="tab === category.id" @click="selectCategory(category.id)">
          <template #icon><NIcon :component="category.icon" /></template>{{ category.label }}
        </NButton>
        <span v-if="!matchingCategories.length" class="side-note">找不到相关设置</span>

      </nav>
      <section ref="settingsFields" class="settings-fields" :aria-label="activeCategory?.label">
        <header class="settings-section-heading">
          <NIcon v-if="activeCategory" :component="activeCategory.icon" />
          <div><h2>{{ activeCategory?.label }}</h2><p v-if="tab === 'simple'">调整工作台的主题、配色、背景和界面密度。</p></div>
        </header>
    <NAlert v-if="error || notice || view.warning" :type="error || view.warning ? 'warning' : 'info'">{{ error || notice || appearanceError(view.warning) }}</NAlert>
    <NTabs v-model:value="tab" type="line" size="small" class="settings-tabs">
      <NTabPane name="simple" tab="主题与背景">
        <h3 class="settings-group-title">主题</h3>
        <div class="theme-cards" aria-label="主题预设">
          <button v-for="preset in themeCards" :key="preset.value" type="button" class="theme-card"
            :aria-pressed="selection === preset.value" @click="choose(preset.value)">
            <span class="theme-card-swatch" :style="preset.tokens" aria-hidden="true">
              <span class="theme-card-chrome"><i></i></span>
              <span class="theme-card-sidebar"><i></i><i></i><i></i></span>
              <span class="theme-card-code"><i></i><i></i><i></i><i></i></span>
              <NIcon v-if="selection === preset.value" :component="Check" />
            </span>
            <span>{{ preset.label }}</span>
          </button>
        </div>
        <div class="appearance-fields">
          <label>主题</label><NSelect :value="selection" :options="choices" aria-label="工作台主题" @update:value="choose" />
          <label>应用范围</label><NSelect v-model:value="scope" aria-label="应用范围"
            :options="[{ label: '当前项目', value: 'project', disabled: !hasProject }, { label: '全局默认', value: 'global' }]" />
          <template v-if="draft">
            <label>主题名称</label><NInput v-model:value="draft.name" placeholder="主题名称" maxlength="64" />
          </template>
          <label>主题色</label><NColorPicker :value="preview.tokens.accent" :show-alpha="false" :modes="['hex']"
            aria-label="主题色" @update:value="setAccent" />
          <label>界面密度</label>
          <div class="settings-density" role="group" aria-label="界面密度">
            <NButton v-for="option in densities" :key="option.value" quaternary size="small"
              :aria-pressed="(draft?.density ?? 'normal') === option.value" @click="setDensity(option.value)">{{ option.label }}</NButton>
          </div>
        </div>
        <details class="settings-advanced">
          <summary>主题管理</summary>
          <div class="actions">
          <NButton size="small" @click="duplicate">复制为自定义主题</NButton>
          <NButton v-if="draft" size="small" @click="deleteTheme">删除主题副本</NButton>
          <NButton size="small" :loading="loading" @click="importDraft()">导入主题</NButton>
          <NButton size="small" :loading="loading" @click="exportDraft(false)">导出 JSON</NButton>
          <NButton size="small" :loading="loading" @click="exportDraft(true)">导出主题包</NButton>
          </div>
        </details>
        <h3 class="settings-group-title">背景与透明度</h3>
        <template v-if="draft">
          <div class="appearance-fields">
            <label>背景区域</label><NSelect v-model:value="wallSlot" aria-label="背景区域" :options="[{ label: '全局背景', value: 'wallpaper' }, { label: '独立编辑区背景', value: 'editorWallpaper' }]" />
            <label>背景图片</label>
            <div class="actions">
              <NButton size="small" :loading="loading" @click="chooseImage()">选择背景图片</NButton>
              <NButton v-if="projectFile && /\.(png|jpe?g|webp)$/i.test(projectFile)" size="small" @click="chooseImage(true)">使用当前项目图片</NButton>
              <NCheckbox v-if="wallpaper" :checked="wallpaper.enabled" @update:checked="value => updateWall('enabled', value)">显示图片</NCheckbox>
              <NButton v-if="wallpaper" size="small" quaternary @click="draft[wallSlot] = null">移除图片</NButton>
            </div>
            <template v-if="wallpaper">
              <label>图片填充</label><NSelect :value="wallpaper.size" :options="[{ label: '覆盖', value: 'cover' }, { label: '适应', value: 'contain' }, { label: '拉伸', value: 'stretch' }, { label: '平铺', value: 'tile' }]" @update:value="value => updateWall('size', value)" />
              <label>图片位置</label><NSelect :value="wallpaper.position" :options="[{ label: '居中', value: 'center' }, { label: '上方', value: 'top' }, { label: '下方', value: 'bottom' }, { label: '左侧', value: 'left' }, { label: '右侧', value: 'right' }]" @update:value="value => updateWall('position', value)" />
              <label>图片不透明度</label><NInputNumber :value="wallpaper.opacity" :min="0" :max="1" :step="0.05" @update:value="value => value !== null && updateWall('opacity', value)" />
              <label>亮度</label><NInputNumber :value="wallpaper.brightness" :min="0.35" :max="1.5" :step="0.05" @update:value="value => value !== null && updateWall('brightness', value)" />
              <label>遮罩颜色</label><NColorPicker :value="wallpaper.tint" :show-alpha="false" :modes="['hex']" @update:value="value => updateWall('tint', value)" />
              <label>遮罩不透明度</label><NInputNumber :value="wallpaper.tintOpacity" :min="0" :max="1" :step="0.05" @update:value="value => value !== null && updateWall('tintOpacity', value)" />
            </template>
          </div>
        </template>
        <div v-else class="settings-background-status">
          <span><NIcon :component="Check" /> 使用主题背景</span>
          <NButton size="small" @click="duplicate">复制主题以设置背景</NButton>
        </div>
        <details v-if="draft" class="settings-advanced">
          <summary>高级外观</summary>
          <div class="appearance-fields">
            <label>继承预设</label><NSelect v-model:value="draft.base" :options="builtins" />
            <label>UI 缩放</label><NInputNumber v-model:value="draft.uiScale" :min="0.85" :max="1.4" :step="0.05" />
            <label>界面字体</label><NInput v-model:value="draft.fontFamily" placeholder="留空继承" />
            <label>面板不透明度</label><NInputNumber :value="draft.regions.files?.opacity" :min="0" :max="1" :step="0.05"
              placeholder="继承" @update:value="value => setFileOpacity(value)" />
          </div>
        </details>
        <h3 class="settings-group-title">区域配色</h3>
        <NButton quaternary size="small" @click="selectCategory('regions')">编辑区域颜色与继承设置</NButton>
      </NTabPane>
      <NTabPane name="regions" tab="区域与配色">
        <div v-if="draft" class="appearance-columns">
          <section class="appearance-fields">
            <template v-for="[key, label] in colors" :key="key">
              <label>{{ label }}</label><NColorPicker :value="draft.tokens[key] ?? preview.tokens[key]" :show-alpha="false" :modes="['hex']" @update:value="value => draft && (draft.tokens[key] = value)" />
            </template>
          </section>
          <section class="appearance-fields">
            <label>覆盖区域</label><NSelect v-model:value="area" :options="regionOptions" aria-label="覆盖区域" />
            <template v-for="[key, label] in regionColors" :key="key">
              <label>{{ label }}</label><NColorPicker :value="selectedRegion[key] ?? preview.tokens[key === 'background' ? 'panel' : key]" :show-alpha="false"
                :modes="['hex']" @update:value="value => updateRegion(key, value)" />
            </template>
            <label>区域不透明度</label><NInputNumber :value="selectedRegion.opacity" :min="0" :max="1" :step="0.05" placeholder="继承" @update:value="value => updateRegion('opacity', value)" />
            <label>字体</label><NInput :value="selectedRegion.fontFamily" placeholder="继承" @update:value="value => updateRegion('fontFamily', value)" />
            <label>字号</label><NInputNumber :value="selectedRegion.fontSize" :min="9" :max="26" placeholder="继承" @update:value="value => updateRegion('fontSize', value)" />
            <label>行高与尺寸</label><NInputNumber :value="selectedRegion.height" :min="18" :max="64" placeholder="继承" @update:value="value => updateRegion('height', value)" />
            <div class="actions"><NButton size="small" @click="delete draft.regions[area]">恢复区域继承</NButton></div>
          </section>
        </div>
        <NButton v-else size="small" @click="duplicate">复制主题并编辑区域</NButton>
      </NTabPane>
      <NTabPane name="editor" tab="编辑器语法">
        <div v-if="draft" class="appearance-fields syntax-fields">
          <label>语法预设</label><NSelect v-model:value="draft.editor.scheme" :options="[{ label: '继承工作台', value: 'inherit' }, ...builtins.filter(item => ['light', 'dark', 'warm', 'nord'].includes(item.value))]" />
          <label>等宽字体</label><NInput v-model:value="draft.editor.fontFamily" placeholder="留空继承" />
          <label>字号</label><NInputNumber v-model:value="draft.editor.fontSize" :min="9" :max="30" />
          <label>行高</label><NInputNumber v-model:value="draft.editor.lineHeight" :min="1.1" :max="2.4" :step="0.05" />
          <template v-for="[key, label] in syntaxColors" :key="key">
            <label>{{ label }}</label><NColorPicker :value="draft.editor.colors[key] ?? preview.tokens.text" :show-alpha="false" :modes="['hex']" @update:value="value => draft && (draft.editor.colors[key] = value)" />
          </template>
          <NButton size="small" @click="draft.editor.colors = {}">恢复语法预设</NButton>
        </div>
        <NButton v-else size="small" @click="duplicate">复制主题并编辑语法</NButton>
      </NTabPane>
      <NTabPane name="behavior" tab="常用偏好">
        <div class="appearance-fields">
          <label>全局默认主题</label><NSelect v-model:value="behavior.defaultTheme" :options="choices" clearable placeholder="使用项目选择" />
          <label>默认解码</label><NSelect v-model:value="behavior.defaultEncoding" :options="encodings" clearable placeholder="自动识别" />
          <label>默认全文搜索范围</label><NInput v-model:value="behavior.searchGlob" placeholder="ripgrep glob，可用 ! 排除" />
        </div>
        <div class="appearance-options">
          <NCheckbox v-model:checked="behavior.restoreTabs">重开项目时恢复编辑器标签</NCheckbox>
          <NCheckbox v-model:checked="behavior.showGenerated">默认显示生成目录</NCheckbox>
          <NCheckbox v-model:checked="behavior.previewImages">打开可用图片时进入预览</NCheckbox>
          <NCheckbox v-model:checked="behavior.reviewShortcut">启用 Ctrl+Shift+R 打开变更审阅</NCheckbox>
        </div>
      </NTabPane>
      <NTabPane name="diagnostics" tab="诊断">
        <p v-if="!hasProject" class="side-note">请先打开项目，即可查看项目诊断和正在运行的任务。</p>
        <template v-else>
        <NButton size="small" @click="refreshDiagnostics">刷新诊断</NButton>
        <div v-if="report" class="diagnostic-lines">
          <span>工作台 {{ report.version }} · WebView2 {{ browserVersion }}</span>
          <span>{{ report.git ?? 'Git 不可用。安装 Git for Windows、加入 PATH 后重开工作台。' }}</span>
          <span>{{ report.ripgrep ?? '全文搜索不可用。请检查安装目录的 ripgrep 或重新安装工作台。' }}</span>
          <span>应用核心私有内存 {{ report.nativePrivateBytes == null ? '不可用' : (report.nativePrivateBytes / 1048576).toFixed(1) + ' MiB' }}
            · 工作集 {{ report.nativeWorkingSetBytes == null ? '不可用' : (report.nativeWorkingSetBytes / 1048576).toFixed(1) + ' MiB' }}</span>
          <span>{{ report.projects }} 个项目窗口 · 文件监听 {{ report.fileWatch ? '开启' : '未注册' }} · Git 监听 {{ report.gitWatch ? '开启' : '未注册' }}</span>
          <div class="actions">
            <NButton size="small" :disabled="!report.gitTasks" @click="stop('git')">取消 Git（{{ report.gitTasks }}）</NButton>
            <NButton size="small" :disabled="!report.searchTasks" @click="stop('search')">取消搜索（{{ report.searchTasks }}）</NButton>
            <NButton size="small" :disabled="!report.historyTasks" @click="stop('history')">取消历史（{{ report.historyTasks }}）</NButton>
          </div>
          <strong>本窗口 Git 操作</strong>
          <div v-for="(item, index) in report.operations" :key="index" class="diagnostic-event">
            {{ new Date(item.startedAt * 1000).toLocaleTimeString() }} · {{ item.operation }} · {{ item.result }} · {{ item.durationMs }} ms
          </div>
        </div>
        </template>
      </NTabPane>
    </NTabs>
      </section>

    </div>
    <!-- Keep commit and cancel reachable while the settings form scrolls independently. -->
    <template #footer>
    <div class="actions appearance-footer">
      <NButton size="small" class="settings-reset" :disabled="loading" @click="resetTheme"><template #icon><NIcon :component="RefreshCw" /></template>恢复默认样式</NButton>
      <span v-if="modified" class="settings-unsaved">设置尚未保存</span>
      <NAlert v-if="lowContrast" type="warning">当前面板文字对比度偏低。</NAlert>
      <BlLoading v-if="loading" size="small" />
      <NButton :disabled="loading" @click="close">取消</NButton>
      <NButton :disabled="loading || !modified" secondary @click="save(false)">应用</NButton>
      <NButton :loading="loading" type="primary" @click="save(true)">保存设置</NButton>
    </div>
    </template>
  </NModal>
</template>
