<script setup lang="ts">
// Paint a managed wallpaper and independent tint behind the interactive surface.
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'
import { appearanceError, readWallpaper } from './appearance-client'
import type { Wallpaper } from './appearance-client'

const props = defineProps<{ wallpaper: Wallpaper }>()
const emit = defineEmits<{ assetError: [message: string] }>()
const url = shallowRef('')
let sequence = 0

/** Resolves the current native asset key, updating only this decorative layer. */
async function load(asset: string | undefined) {
  const request = ++sequence
  url.value = ''
  if (!asset) return
  try {
    const image = await readWallpaper(asset)
    if (request === sequence) url.value = image.url
  } catch (failure) {
    if (request === sequence) emit('assetError', appearanceError(failure))
  }
}

watch(() => props.wallpaper.enabled ? props.wallpaper.asset : undefined, load, { immediate: true })
onBeforeUnmount(() => { sequence++ })

const imageStyle = computed(() => {
  const wall = props.wallpaper
  return {
    backgroundImage: `url("${url.value}")`,
    backgroundPosition: wall.position,
    backgroundRepeat: wall.size === 'tile' ? 'repeat' : 'no-repeat',
    backgroundSize: wall.size === 'stretch' ? '100% 100%' : wall.size === 'tile' ? 'auto' : wall.size,
    opacity: wall.opacity,
    filter: wall.brightness === 1 ? undefined : `brightness(${wall.brightness})`,
  }
})
</script>

<template>
  <div v-if="url" class="wallpaper-layer" aria-hidden="true">
    <div :style="imageStyle"></div>
    <div :style="{ backgroundColor: wallpaper.tint, opacity: wallpaper.tintOpacity }"></div>
  </div>
</template>
