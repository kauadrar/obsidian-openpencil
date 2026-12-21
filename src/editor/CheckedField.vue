<script setup lang="ts">
// A number field that refuses a value outside its rule (spec 45): it shows the rule's message and writes
// nothing until the text parses. Mixed values show "Mixed" until typed over.
import { computed, ref, watch } from 'vue'

export type ParseResult = { value: number } | { error: string }

const props = defineProps<{
  label: string
  title: string
  value: number | symbol
  parse: (text: string) => ParseResult
  suffix?: string
  disabled?: boolean
}>()
const emit = defineEmits<{ commit: [value: number] }>()

const shown = computed(() => (typeof props.value === 'number' ? `${props.value}` : ''))
const text = ref(shown.value)
const error = ref<string | null>(null)
watch(shown, (s) => {
  text.value = s
  error.value = null
})

function commit() {
  const result = props.parse(text.value)
  if ('error' in result) {
    error.value = result.error
    return
  }
  error.value = null
  text.value = `${result.value}`
  if (result.value !== props.value) emit('commit', result.value)
}

function onKey(e: KeyboardEvent) {
  e.stopPropagation() // keep editor shortcuts out of the field
  const target = e.target as HTMLInputElement
  if (e.key === 'Enter') target.blur()
  else if (e.key === 'Escape') {
    text.value = shown.value
    error.value = null
    target.blur()
  }
}
</script>

<template>
  <div class="op-checked-field">
    <label class="op-field" :class="{ 'is-disabled': disabled }" :title="title">
      <span class="op-field-label">{{ label }}</span>
      <input
        v-model="text"
        :disabled="disabled"
        :placeholder="typeof value === 'symbol' ? 'Mixed' : ''"
        :aria-label="title"
        spellcheck="false"
        @focus="(e: FocusEvent) => (e.target as HTMLInputElement).select()"
        @blur="commit"
        @keydown="onKey"
      />
      <span v-if="suffix" class="op-field-suffix">{{ suffix }}</span>
    </label>
    <div v-if="error" class="op-prop-note is-warning" role="alert">{{ error }}</div>
  </div>
</template>
