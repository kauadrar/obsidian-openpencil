<script setup lang="ts">
// Shared style picker (spec 42): binds the selection to a style of one kind, or detaches it with None. Shown in a
// section header only when the file has styles of that kind or one is already applied.
import { computed, ref } from 'vue'
import type { SharedStyleKind } from '@open-pencil/scene-graph'
import { useSharedStyleBinding } from '@open-pencil/vue/controls/shared-style'
import { MIXED } from '@open-pencil/vue/controls/node-props'
import { appliedStyleName, pickerVisible, styleAction, styleMatches } from './style-picker'

const props = defineProps<{ kind: SharedStyleKind; label: string; disabled?: boolean }>()

/** A search field earns its space only when the list is long enough that scanning it is slow. */
const SEARCH_THRESHOLD = 8

const shared = useSharedStyleBinding(props.kind)
const query = ref('')
const mixed = computed(() => shared.styleId.value === MIXED)
const applied = computed<string | null>(() => (mixed.value ? null : (shared.styleId.value as string | null)))
const visible = computed(() => pickerVisible(shared.styles.value.length, mixed.value || applied.value !== null))
const choices = computed(() => styleMatches(shared.styles.value, query.value))
const currentName = computed(() => appliedStyleName(shared.styles.value, applied.value))

function choose(event: Event) {
  const action = styleAction((event.target as HTMLSelectElement).value)
  if (action.kind === 'unbind') shared.unbind()
  else shared.bind(action.id)
}
</script>

<template>
  <div v-if="visible" class="op-style-picker">
    <span class="op-style-label">{{ label }}</span>
    <span v-if="mixed" class="op-style-current">Mixed</span>
    <span v-else class="op-style-current">{{ currentName ?? 'None' }}</span>
    <template v-if="shared.styles.value.length">
      <!-- The select takes the row, since its value is what a person reads; the search sits under it and only
           appears when the list is long enough to need narrowing. -->
      <select class="op-style-select" :aria-label="label" :value="applied ?? ''" :disabled="disabled" @change="choose">
        <option v-if="mixed" value="" disabled>Mixed</option>
        <option value="">None</option>
        <option v-for="s in choices" :key="s.id" :value="s.id">{{ s.name }}</option>
      </select>
      <input
        v-if="shared.styles.value.length > SEARCH_THRESHOLD"
        v-model="query"
        class="op-style-search"
        type="search"
        placeholder="Search styles"
        :aria-label="`Search ${label.toLowerCase()}s`"
        :disabled="disabled"
      />
    </template>
  </div>
</template>
