<script setup lang="ts">
// The batch rename dialog (spec 47): a match and a new name for several layers, with a live preview.
import { computed, ref } from 'vue'
import { useEditor } from '@open-pencil/vue'
import {
  applyBatchRename,
  clampStartNumber,
  EMPTY_NAME_TEXT,
  INVALID_PATTERN_TEXT,
  NO_MATCH_TEXT,
  previewBatchRename,
  sameSelection,
  SELECTION_CHANGED_TEXT,
  type BatchRenameNode,
} from './batch-rename'

const props = defineProps<{ ids: string[]; close: () => void }>()
const editor = useEditor()

const match = ref('')
const template = ref('')
const startNumber = ref(1)
const error = ref<string | null>(null)
const templateInput = ref<HTMLInputElement | null>(null)

// The layers as they were when the dialog opened; the preview works on them, not the live selection.
const nodes = computed<BatchRenameNode[]>(() =>
  props.ids
    .map((id) => editor.graph.getNode(id))
    .filter((node): node is NonNullable<typeof node> => node !== undefined)
    .map((node) => ({ id: node.id, name: node.name, locked: !!node.locked })),
)

const preview = computed(() =>
  previewBatchRename(nodes.value, { match: match.value, template: template.value, startNumber: clampStartNumber(startNumber.value) }),
)

const message = computed(() => {
  if (preview.value.error === 'invalid-pattern') return INVALID_PATTERN_TEXT
  if (template.value.trim() === '') return EMPTY_NAME_TEXT
  if (!preview.value.matched) return NO_MATCH_TEXT
  return null
})

const canRename = computed(() => !message.value && preview.value.rows.length > 0)

// Tokens go in at the cursor, so the input keeps its caret position between clicks.
function insertToken(token: string) {
  const input = templateInput.value
  const start = input?.selectionStart ?? template.value.length
  const end = input?.selectionEnd ?? start
  template.value = template.value.slice(0, start) + token + template.value.slice(end)
  const caret = start + token.length
  queueMicrotask(() => input?.setSelectionRange(caret, caret))
}

function rename() {
  error.value = null
  if (!canRename.value) return
  if (!sameSelection(props.ids, [...editor.state.selectedIds])) {
    error.value = SELECTION_CHANGED_TEXT
    return
  }
  applyBatchRename(editor, preview.value.rows)
  props.close()
}
</script>

<template>
  <form class="op-batch-rename" @submit.prevent="rename">
    <label class="op-field">
      <span>Match</span>
      <input v-model="match" type="text" placeholder="Text to find (optional)" />
    </label>
    <label class="op-field">
      <span>Rename to</span>
      <input ref="templateInput" v-model="template" type="text" />
    </label>
    <div class="op-batch-tokens">
      <button type="button" @click="insertToken('{name}')">{name}</button>
      <button type="button" @click="insertToken('{n}')">{n}</button>
      <button type="button" @click="insertToken('{N}')">{N}</button>
    </div>
    <label class="op-field">
      <span>Start number</span>
      <input v-model.number="startNumber" type="number" step="1" />
    </label>

    <ul class="op-batch-preview" aria-label="Preview">
      <li v-for="row in preview.rows" :key="row.id" :class="{ 'is-duplicate': row.duplicate }">
        <span>{{ row.from }}</span>
        <span aria-hidden="true">→</span>
        <span>{{ row.to }}</span>
        <span v-if="row.duplicate" class="op-batch-dupe">Duplicate</span>
      </li>
    </ul>
    <div v-if="preview.skipped > 0" class="op-prop-note">{{ preview.skipped }} layers are locked and were skipped</div>
    <div v-if="message" class="op-prop-note" role="status">{{ message }}</div>
    <div v-if="error" class="op-prop-error" role="alert">{{ error }}</div>

    <div class="op-batch-actions">
      <button type="button" @click="close()">Cancel</button>
      <button type="submit" :disabled="!canRename">Rename</button>
    </div>
  </form>
</template>
