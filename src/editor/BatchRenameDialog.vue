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
    <label class="op-batch-field">
      <span>Match</span>
      <input v-model="match" type="text" placeholder="Text to find (optional)" />
    </label>
    <label class="op-batch-field">
      <span>Rename to</span>
      <input ref="templateInput" v-model="template" type="text" />
    </label>
    <div class="op-batch-tokens" role="group" aria-label="Insert a token">
      <button type="button" @click="insertToken('{name}')">{name}</button>
      <button type="button" @click="insertToken('{n}')">{n}</button>
      <button type="button" @click="insertToken('{N}')">{N}</button>
    </div>
    <label class="op-batch-field">
      <span>Start number</span>
      <input v-model.number="startNumber" type="number" step="1" />
    </label>

    <ul class="op-batch-preview" aria-label="Preview">
      <li v-for="row in preview.rows" :key="row.id" class="op-batch-row" :class="{ 'is-duplicate': row.duplicate }">
        <span class="op-batch-from">{{ row.from }}</span>
        <span class="op-batch-arrow" aria-hidden="true">→</span>
        <span class="op-batch-to">{{ row.to }}</span>
        <span v-if="row.duplicate" class="op-batch-dupe">Duplicate</span>
      </li>
    </ul>
    <p v-if="preview.skipped > 0" class="op-batch-note">{{ preview.skipped }} layers are locked and were skipped</p>
    <p v-if="message" class="op-batch-note" role="status">{{ message }}</p>
    <p v-if="error" class="op-batch-error" role="alert">{{ error }}</p>

    <div class="op-batch-actions">
      <button type="button" @click="close()">Cancel</button>
      <button type="submit" class="mod-cta" :disabled="!canRename">Rename</button>
    </div>
  </form>
</template>

<style scoped>
.op-batch-rename { display: flex; flex-direction: column; gap: var(--size-4-3); min-width: 0; }
.op-batch-field { display: grid; grid-template-columns: 7.5em minmax(0, 1fr); align-items: center; gap: var(--size-4-3); color: var(--text-normal); }
.op-batch-field input { width: 100%; min-width: 0; }
.op-batch-tokens { display: flex; flex-wrap: wrap; gap: var(--size-4-1); margin-left: calc(7.5em + var(--size-4-3)); }
.op-batch-tokens button { font-family: var(--font-monospace); font-size: var(--font-ui-small); padding: 0 var(--size-4-2); border-radius: var(--radius-s); }
.op-batch-preview {
  list-style: none;
  margin: 0;
  padding: var(--size-4-1);
  max-height: 40vh;
  overflow-y: auto;
  border: 1px solid var(--background-modifier-border);
  border-radius: var(--radius-m);
  background: var(--background-secondary);
}
.op-batch-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--size-4-2);
  padding: var(--size-4-1) var(--size-4-2);
  font-size: var(--font-ui-small);
  border-radius: var(--radius-s);
}
.op-batch-from { color: var(--text-muted); overflow-wrap: anywhere; }
.op-batch-arrow { color: var(--text-faint); }
.op-batch-to { color: var(--text-normal); overflow-wrap: anywhere; }
.op-batch-row.is-duplicate .op-batch-to { color: var(--text-warning); }
.op-batch-dupe { font-size: var(--font-ui-smaller); color: var(--text-warning); white-space: nowrap; }
.op-batch-note { margin: 0; font-size: var(--font-ui-small); color: var(--text-muted); }
.op-batch-error { margin: 0; font-size: var(--font-ui-small); color: var(--text-error); }
.op-batch-actions { display: flex; justify-content: flex-end; gap: var(--size-4-2); margin-top: var(--size-4-2); }
</style>
