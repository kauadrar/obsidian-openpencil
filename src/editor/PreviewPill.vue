<script setup lang="ts">
// Floating top-left pill shown while Preview mode is active (spec 52).
defineProps<{
  name: string
}>()
const emit = defineEmits<{
  reset: []
  exit: []
}>()
</script>

<template>
  <div class="op-preview-pill" role="status" aria-label="Preview mode">
    <svg class="op-preview-pill-logo" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="1.5" y="1.5" width="13" height="13" rx="3.5" fill="currentColor" fill-opacity="0.14" stroke="currentColor" stroke-width="1.25" />
      <path d="M5.5 11.2V4.8h2.6a2.1 2.1 0 0 1 0 4.2H5.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
    <span class="op-preview-pill-name" :title="name">{{ name }}</span>
    <span class="op-preview-pill-badge">
      <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">
        <path d="M4.5 2.75L13 8l-8.5 5.25V2.75z" />
      </svg>
      <span>Previewing</span>
    </span>
    <button type="button" class="op-preview-pill-reset" @click="emit('reset')">Reset</button>
    <button
      type="button"
      class="op-preview-pill-close"
      title="Leave preview (⌥⌘↵)"
      aria-label="Leave preview (⌥⌘↵)"
      @click="emit('exit')"
    >
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
        <path d="M4 4l8 8M12 4l-8 8" />
      </svg>
    </button>
  </div>
</template>
