<script setup lang="ts">
import BlLoading from './BlLoading.vue'
// Render a bounded, read-only project image or sanitized Markdown result.
import { onBeforeUnmount, shallowRef, watch } from 'vue'
import { NAlert, NButton } from 'naive-ui'
import { appearanceError, markdownPreview, rasterPreview } from './appearance-client'
import type { ImagePreview } from './appearance-client'

const props = defineProps<{ path: string; kind: 'markdown' | 'image'; source?: string; generation: number }>()
const emit = defineEmits<{ close: [] }>()
const image = shallowRef<ImagePreview>()
const html = shallowRef('')
const error = shallowRef('')
const loading = shallowRef(false)
let sequence = 0

/** Loads the current props through native validation, ignoring results from superseded requests. */
async function refresh() {
  const request = ++sequence
  loading.value = true
  image.value = undefined
  html.value = ''
  error.value = ''
  try {
    if (props.kind === 'image') {
      const data = await rasterPreview(props.path)
      if (request === sequence) image.value = data
    } else {
      const data = await markdownPreview(props.path, props.source)
      if (request === sequence) html.value = data
    }
  } catch (failure) {
    if (request === sequence) error.value = appearanceError(failure)
  } finally {
    if (request === sequence) loading.value = false
  }
}

watch(() => [props.path, props.kind, props.source, props.generation], refresh, { immediate: true })
onBeforeUnmount(() => { sequence++ })
</script>

<template>
  <section class="project-preview" aria-label="文件预览">
    <header class="document-bar">
      <strong :title="path">{{ path }}</strong>
      <span v-if="image">{{ image.width }} × {{ image.height }}</span>
      <span>只读预览</span>
      <NButton size="small" quaternary @click="emit('close')">关闭预览</NButton>
    </header>
    <NAlert v-if="error" type="error">{{ error }}</NAlert>
    <BlLoading v-else-if="loading" size="small" aria-label="加载预览" />
    <div v-else-if="image" class="preview-image"><img :src="image.url" :alt="path" /></div>
    <!-- Native rendering escapes raw HTML and removes link and image destinations. -->
    <article v-else class="preview-markdown" v-html="html"></article>
  </section>
</template>
