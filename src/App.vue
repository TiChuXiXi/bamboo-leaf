<script setup lang="ts">
// Present the native workspace picker, file editor, and live tool status in one desktop window.
import { FileText, FolderOpen, GitBranch, RefreshCw } from '@lucide/vue'
import { NAlert, NButton, NConfigProvider, NIcon, NSelect, NSpin, NSplit } from 'naive-ui'
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import type { EditorView } from '@codemirror/view'
import { readDocument } from './ipc'
import type { DocumentInfo } from './ipc'
import { cssTokens, naiveTokens } from './theme'
import type { Appearance } from './theme'
import { useWorkspace } from './workspace-store'

const ws = useWorkspace()
const appearance = ref<Appearance>('light')
const appearanceOptions = [
  { label: '浅色', value: 'light' }, { label: '深色', value: 'dark' }, { label: '暖色', value: 'warm' },
]
const styles = computed(() => cssTokens(appearance.value))
const naive = computed(() => naiveTokens(appearance.value))
const activeFile = ref('')
const editorHost = ref<HTMLElement>()
const documentInfo = ref<Omit<DocumentInfo, 'text'> | null>(null)
const error = ref('')
const loadingFile = ref(false)
const dirty = ref(false)
let view: EditorView | undefined
let selection = 0

/** Opens name through scoped IPC and replaces the visible editor on success. Returns when loaded. */
async function openFile(name: string, discard = false) {
  if (dirty.value && !discard) {
    error.value = '当前文件有临时改动。请先放弃改动，再切换文件。'
    return
  }
  const request = ++selection
  loadingFile.value = true
  error.value = ''
  try {
    const [{ text, ...metadata }, { mountEditor }] = await Promise.all([readDocument(name), import('./editor')])
    if (request !== selection) return
    // Keep the current buffer if it changed while a different read was running.
    if (dirty.value && !discard) {
      error.value = '当前文件有临时改动。请先放弃改动，再切换文件。'
      return
    }
    await nextTick()
    if (request !== selection || !editorHost.value) return
    view?.destroy()
    view = mountEditor(editorHost.value, text, changed => { dirty.value = changed })
    activeFile.value = name
    documentInfo.value = metadata
    dirty.value = false
  } catch (failure) {
    if (request === selection) error.value = String(failure)
  } finally {
    if (request === selection) loadingFile.value = false
  }
}

onMounted(() => { void ws.refresh() })
onBeforeUnmount(() => {
  selection++
  view?.destroy()
})
</script>

<template>
  <NConfigProvider :theme="naive.theme" :theme-overrides="naive.overrides" inline-theme-disabled>
    <div class="workbench" :style="styles">
      <header class="toolbar">
        <NButton size="small" secondary :disabled="ws.loading" :loading="ws.picking" @click="ws.pick()">
          <template #icon><NIcon :component="FolderOpen" /></template>
          打开文件夹
        </NButton>
        <NButton v-if="ws.snapshot" size="small" quaternary :loading="ws.refreshing" @click="ws.refresh()">
          <template #icon><NIcon :component="RefreshCw" /></template>
          刷新
        </NButton>
        <span v-if="ws.snapshot" class="root-path" :title="ws.snapshot.root">{{ ws.snapshot.root }}</span>
        <NSelect v-model:value="appearance" class="appearance" size="small" aria-label="主题" :options="appearanceOptions" />
      </header>

      <NAlert v-if="ws.error" type="error" class="notice">打开或刷新失败 · {{ ws.error }}</NAlert>

      <main v-if="ws.snapshot" class="main">
        <NSplit default-size="232px" min="160px" max="360px" :resize-trigger-size="4">
          <template #1>
            <aside class="files" aria-label="项目文件">
              <h2>项目文件</h2>
              <NButton
                v-for="name in ws.snapshot.files" :key="name" :title="name"
                :class="{ selected: name === activeFile }" class="file-button"
                :aria-current="name === activeFile ? 'true' : undefined"
                quaternary size="small" @click="openFile(name)"
              >
                <template #icon><NIcon :component="FileText" /></template>
                <span class="file-name">{{ name }}</span>
              </NButton>
              <p v-if="!ws.snapshot.files.length" class="side-note">根目录没有可读文件</p>
              <p v-if="ws.snapshot.listingLimited" class="side-note">已达到根目录列表上限</p>
            </aside>
          </template>
          <template #2>
            <section class="document" aria-label="文档编辑器">
              <div class="document-bar">
                <span class="file-name">{{ activeFile || '编辑器' }}</span>
                <span v-if="dirty" class="dirty">临时改动 · 关闭后丢弃</span>
                <NButton
                  v-if="dirty" quaternary size="tiny" :disabled="loadingFile"
                  @click="openFile(activeFile, true)"
                >放弃改动</NButton>
                <NSpin v-if="loadingFile" size="small" aria-label="正在读取文件" />
              </div>
              <NAlert v-if="error" type="warning" class="notice">{{ error }}</NAlert>
              <div v-if="!activeFile" class="editor-empty">选择文件以读取内容</div>
              <div ref="editorHost" class="editor-host" />
            </section>
          </template>
        </NSplit>
      </main>

      <main v-else class="launcher">
        <NSpin v-if="ws.loading" size="small" />
        <template v-else>
          <NIcon :component="FolderOpen" size="30" />
          <h1>代码工作台</h1>
          <p>打开本地文件夹以查看文件和 Git 状态。</p>
        </template>
      </main>

      <footer v-if="ws.snapshot" class="status" aria-label="工作区状态">
        <NIcon :component="GitBranch" />
        <span v-if="ws.snapshot.git.kind === 'repository'" :title="ws.snapshot.git.root">
          已暂存 {{ ws.snapshot.git.staged }} · 未暂存 {{ ws.snapshot.git.unstaged }} · 未跟踪 {{ ws.snapshot.git.untracked }}
        </span>
        <span v-else-if="ws.snapshot.git.kind === 'ordinaryDirectory'">普通目录</span>
        <span v-else-if="ws.snapshot.git.kind === 'unavailable'">Git 不可用</span>
        <span v-else :title="ws.snapshot.git.reason">Git 状态读取失败</span>
        <span>{{ ws.snapshot.ripgrep || 'ripgrep 不可用' }}</span>
        <span v-if="documentInfo" class="encoding">
          {{ documentInfo.encoding }}{{ documentInfo.guessed ? '（检测）' : '' }}
          {{ documentInfo.bom ? ' · BOM' : '' }} · {{ documentInfo.eol }}
        </span>
      </footer>
    </div>
  </NConfigProvider>
</template>
