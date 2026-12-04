<!-- Compact theme-aware loading indicator with delayed appearance for short tasks. -->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'

// The parent controls the indicator lifetime through conditional rendering.
withDefaults(defineProps<{ size?: 'small' | 'medium' | 'large' }>(), { size: 'medium' })
const visible = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined

// Delay the visual indicator without delaying the actual operation.
onMounted(() => { timer = setTimeout(() => { visible.value = true }, 150) })
// Cancel pending display when an operation finishes or the containing view is removed.
onBeforeUnmount(() => { if (timer) clearTimeout(timer) })
</script>

<template>
  <span v-if="visible" class="bl-loading" :class="'bl-loading--' + size" role="status" aria-label="加载中">
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle class="bl-loading-track" cx="8" cy="8" r="6.1" fill="none" stroke-width="1.5" />
      <path class="bl-loading-arc" d="M 8 1.9 A 6.1 6.1 0 0 1 13.8 9.9" fill="none" stroke-width="1.5" stroke-linecap="round" />
    </svg>
  </span>
</template>

<style scoped>
/* Semantic theme tokens keep the track subtle across built-in and custom palettes. */
.bl-loading { display: inline-flex; flex: none; width: 14px; height: 14px; vertical-align: middle; }
.bl-loading--small { width: 12px; height: 12px; }
.bl-loading--large { width: 18px; height: 18px; }
.bl-loading svg { width: 100%; height: 100%; animation: bl-loading-turn 850ms linear infinite; }
.bl-loading-track { stroke: color-mix(in srgb, var(--accent) 18%, var(--panel)); }
.bl-loading-arc { stroke: var(--accent); }
@keyframes bl-loading-turn { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .bl-loading svg { animation: none; } }
</style>
