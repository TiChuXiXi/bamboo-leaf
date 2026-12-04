<script setup lang="ts">
// Use the same file symbols and language colors in the tree, tabs and changes list.
import { computed } from 'vue'
import { NIcon } from 'naive-ui'
import { fileSymbol } from './file-icons'

const props = defineProps<{ path: string; directory?: boolean; expanded?: boolean }>()
const symbol = computed(() => fileSymbol(props.path, props.directory, props.expanded))
</script>

<template>
  <!-- The associated file name carries the accessible label. These marks are purely visual. -->
  <span v-if="symbol.text" class="file-type-mark" :data-file-kind="symbol.kind" aria-hidden="true">{{ symbol.text }}</span>
  <NIcon v-else class="file-type-icon" :data-file-kind="symbol.kind" :component="symbol.icon" aria-hidden="true" />
</template>
