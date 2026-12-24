<script setup lang="ts">
// The Variables dialog (spec 39): collections, the variable table with a value per mode, the inspector for the active
// collection, and token import and export. Every change goes through the SDK's actions, so each is
// one undo step. Read-only documents get a disabled form, so no control can change anything.
import { computed, nextTick, ref, watch } from 'vue'
import type { VariableType } from '@open-pencil/scene-graph'
import type { Color } from '@open-pencil/scene-graph/primitives'
import { useEditor } from '@open-pencil/vue'
import { useVariables } from '@open-pencil/vue/variables'
import {
  defaultTokenImportOptions,
  exportDesignTokens,
  planTokenImport,
  readDesignTokens,
  type TokenImportPlan,
} from '@open-pencil/core/io/formats/design-tokens'
import ColorField from './ColorField.vue'
import {
  filterVariables,
  holdsTokens,
  modeAttributeError,
  modeConditionKind,
  modeRemovalError,
  NO_VARIABLES_TEXT,
  variableNameError,
  type VariableTypeFilter,
} from './variables-dialog'

const props = defineProps<{
  readOnly: boolean
  /** Lets the person pick a token .json file from the vault; resolves to null when they cancel. */
  pickTokenFile: () => Promise<{ path: string; text: string } | null>
  /** Writes token files next to the design; resolves to the folder they went to. */
  saveTokenFiles: (files: { path: string; text: string }[]) => Promise<string>
}>()

const editor = useEditor()
const {
  collections,
  activeCollection,
  activeCollectionId,
  activeModes,
  variables,
  searchTerm,
  setSearchTerm,
  setActiveCollection,
  addCollection,
  renameCollection,
  removeCollection,
  addVariable,
  removeVariable,
  renameVariable,
  updateVariableValue,
  addMode,
  removeMode,
  renameMode,
  setDefaultMode,
  duplicateMode,
} = useVariables()

const rootEl = ref<HTMLElement | null>(null)
const notice = ref('')
const typeFilter = ref<VariableTypeFilter>('ALL')
const shownVariables = computed(() => filterVariables(variables.value, '', typeFilter.value))
const newType = ref<VariableType>('COLOR')
const editingCollection = ref('')
const confirmDeleteCollection = ref(false)
const switchAttribute = ref('')
const attributeError = ref('')
const conditionDrafts = ref<Record<string, string>>({})
// Modes whose person picked Custom CSS but has not typed a condition yet, so the field stays open.
const customModes = ref<string[]>([])

const variableCount = computed(() => {
  void editor.state.sceneVersion
  return activeCollectionId.value ? editor.getVariablesForCollection(activeCollectionId.value).length : 0
})

// One line covers both an empty collection and a search with no hits, as OpenPencil's dialog does. A filter that
// hides every row says so instead, so a working filter never looks like a table that failed to load.
const emptyText = computed(() =>
  typeFilter.value === 'ALL' ? NO_VARIABLES_TEXT : `No ${typeFilterLabel.value.toLowerCase()} variables in this collection`,
)

const TYPE_LABELS: Record<VariableTypeFilter, string> = {
  ALL: 'All types',
  COLOR: 'Color',
  FLOAT: 'Number',
  STRING: 'Text',
  BOOLEAN: 'Boolean',
}

const typeFilterLabel = computed(() => TYPE_LABELS[typeFilter.value])

// The switch attribute belongs to the active collection, so it follows the selection.
watch(
  activeCollectionId,
  (id) => {
    switchAttribute.value = (id && editor.getCollection(id)?.modeAttribute) || ''
    attributeError.value = ''
    conditionDrafts.value = {}
    customModes.value = []
  },
  { immediate: true },
)

// Names in the active collection, for the duplicate-name check.
function collectionNames(): string[] {
  return activeCollectionId.value ? editor.getVariablesForCollection(activeCollectionId.value).map((v) => v.name) : []
}

function renameVariableTo(id: string, ownName: string, value: string) {
  notice.value = ''
  const error = variableNameError(value, collectionNames(), ownName)
  if (error) {
    notice.value = error
    return
  }
  if (value.trim() !== ownName) renameVariable(id, value.trim())
}

function createVariable() {
  notice.value = ''
  const id = addVariable(newType.value)
  if (!id) return
  void nextTick(() => rootEl.value?.querySelector<HTMLInputElement>(`[data-var-name="${id}"]`)?.focus())
}

function commitCollectionName(id: string, value: string) {
  editingCollection.value = ''
  const name = value.trim()
  if (name) renameCollection(id, name)
}

function selectCollection(id: string) {
  setActiveCollection(id)
  confirmDeleteCollection.value = false
}

function deleteCollection() {
  if (!confirmDeleteCollection.value) {
    confirmDeleteCollection.value = true
    return
  }
  removeCollection(activeCollectionId.value)
  confirmDeleteCollection.value = false
}

function commitSwitchAttribute(value: string) {
  const collectionId = activeCollectionId.value
  if (!collectionId) return
  switchAttribute.value = value
  const error = modeAttributeError(value)
  attributeError.value = error ?? ''
  if (error) return
  editor.setModeAttribute(collectionId, value.trim() || undefined)
}

function removeModeChecked(modeId: string) {
  notice.value = ''
  const error = modeRemovalError(activeModes.value.length)
  if (error) {
    notice.value = error
    return
  }
  removeMode(modeId)
}

// Value cells. A colour variable stores its colour and alpha separately in the form; a value that is an alias or a
// formula is shown as text, because this dialog does not write those.
type CellKind = 'color' | 'number' | 'string' | 'boolean' | 'other'

function cellKind(type: string, value: unknown): CellKind {
  if (type === 'COLOR' && value && typeof value === 'object' && 'r' in value) return 'color'
  if (type === 'FLOAT' && typeof value === 'number') return 'number'
  if (type === 'STRING' && typeof value === 'string') return 'string'
  if (type === 'BOOLEAN' && typeof value === 'boolean') return 'boolean'
  return 'other'
}

function otherLabel(value: unknown): string {
  return value && typeof value === 'object' && 'aliasId' in value ? 'Alias' : 'Formula'
}

function colorOf(value: unknown): Color {
  const c = value as { r: number; g: number; b: number }
  return { r: c.r, g: c.g, b: c.b, a: 1 } as Color
}

function alphaOf(value: unknown): number {
  const a = (value as { a?: number }).a
  return typeof a === 'number' ? a : 1
}

function setColor(id: string, modeId: string, color: Color, opacity: number) {
  updateVariableValue(id, modeId, { r: color.r, g: color.g, b: color.b, a: opacity } as never)
}

function setNumber(id: string, modeId: string, raw: string) {
  const n = Number(raw)
  if (raw.trim() !== '' && Number.isFinite(n)) updateVariableValue(id, modeId, n as never)
}

// Modes: a mode with no condition is switched by hand; one with a condition applies by itself in the browser.
function conditionKind(modeId: string): string {
  const mode = activeModes.value.find((m) => m.modeId === modeId)
  return modeConditionKind(mode?.condition) === 'custom' || customModes.value.includes(modeId) ? 'custom' : 'manual'
}

function draftCondition(modeId: string): string {
  const draft = conditionDrafts.value[modeId]
  return draft ?? activeModes.value.find((m) => m.modeId === modeId)?.condition ?? ''
}

function setConditionKind(modeId: string, kind: string) {
  if (kind === 'custom') {
    if (!customModes.value.includes(modeId)) customModes.value = [...customModes.value, modeId]
    return
  }
  customModes.value = customModes.value.filter((id) => id !== modeId)
  conditionDrafts.value = { ...conditionDrafts.value, [modeId]: '' }
  editor.setModeCondition(activeCollectionId.value, modeId, undefined)
}

function commitCondition(modeId: string, value: string) {
  conditionDrafts.value = { ...conditionDrafts.value, [modeId]: value }
  editor.setModeCondition(activeCollectionId.value, modeId, value.trim() || undefined)
}

// Import: read the picked file, show the plan, and apply only on confirm.
const pendingPlan = ref<TokenImportPlan | null>(null)

async function chooseImport() {
  notice.value = ''
  const file = await props.pickTokenFile()
  if (!file) return
  try {
    const bundle = readDesignTokens([file])
    if (!holdsTokens(bundle)) {
      notice.value = 'This file is not a design token file'
      return
    }
    pendingPlan.value = planTokenImport(editor.graph, bundle, defaultTokenImportOptions(editor.graph, bundle))
  } catch {
    notice.value = 'This file is not a design token file'
  }
}

function applyImport() {
  if (!pendingPlan.value) return
  editor.importDesignTokens(pendingPlan.value)
  pendingPlan.value = null
  notice.value = 'Import applied'
}

function cancelImport() {
  pendingPlan.value = null
}

// Export: one set of token files next to the design; a second export gets a new folder, never overwrites.
async function exportTokens() {
  notice.value = ''
  const result = exportDesignTokens(editor.graph)
  const files = result.files.map((f) => ({ path: f.path, text: JSON.stringify(f.content, null, 2) }))
  const where = await props.saveTokenFiles(files)
  notice.value = result.issues.length
    ? `Exported to ${where}. ${result.issues.length} items were left out.`
    : `Exported to ${where}`
}
</script>

<template>
  <div ref="rootEl" class="op-variables-dialog">
    <!-- One reserved row holds the read-only and status lines, so showing a message never resizes the modal. -->
    <div class="op-variables-status" role="status" aria-live="polite">
      <p v-if="readOnly" class="op-variables-note">This document is read-only, so variables cannot be changed here.</p>
      <p v-else-if="notice" class="op-variables-note">{{ notice }}</p>
    </div>
    <fieldset :disabled="readOnly" class="op-variables-form">
      <div v-if="collections.length === 0" class="op-variables-empty">
        <p>No variable collections yet</p>
        <div class="op-variables-actions">
          <button type="button" class="mod-cta" @click="addCollection()">Create collection</button>
          <button type="button" @click="chooseImport()">Import design tokens</button>
        </div>
      </div>

      <div v-else class="op-variables-layout">
        <aside class="op-variables-pane" aria-label="Collections">
          <div class="op-variables-head">
            <span>Collections</span>
            <button type="button" class="op-variables-icon" aria-label="Add collection" @click="addCollection()">+</button>
          </div>
          <ul class="op-variables-list">
            <li v-for="c in collections" :key="c.id">
              <button
                v-if="editingCollection !== c.id"
                type="button"
                class="op-variables-collection"
                :aria-pressed="c.id === activeCollectionId"
                :class="{ 'is-active': c.id === activeCollectionId }"
                @click="selectCollection(c.id)"
                @dblclick="editingCollection = c.id"
              >
                {{ c.name }}
              </button>
              <input
                v-else
                type="text"
                :value="c.name"
                aria-label="Collection name"
                @keydown.enter="commitCollectionName(c.id, ($event.target as HTMLInputElement).value)"
                @blur="commitCollectionName(c.id, ($event.target as HTMLInputElement).value)"
              />
            </li>
          </ul>
          <div v-if="activeCollection" class="op-variables-actions">
            <button type="button" @click="deleteCollection()">
              {{ confirmDeleteCollection ? `Confirm delete (${variableCount} variables)` : 'Delete collection' }}
            </button>
          </div>
        </aside>

        <section class="op-variables-main" aria-label="Variables">
          <div class="op-variables-toolbar">
            <input
              class="op-variables-search"
              type="search"
              placeholder="Search variables"
              aria-label="Search variables"
              :value="searchTerm"
              @input="setSearchTerm(($event.target as HTMLInputElement).value)"
            />
            <label class="op-variables-inline">
              <span class="op-variables-label">Type</span>
              <select v-model="typeFilter" aria-label="Filter by type">
                <option value="ALL">All types</option>
                <option value="COLOR">Color</option>
                <option value="FLOAT">Number</option>
                <option value="STRING">Text</option>
                <option value="BOOLEAN">Boolean</option>
              </select>
            </label>
          </div>
          <!-- Creating a variable is its own row: as a second bare dropdown beside the filter, the type picker
               read as a filter that did nothing. -->
          <div class="op-variables-create">
            <label class="op-variables-inline">
              <span class="op-variables-label">New variable</span>
              <select v-model="newType" aria-label="New variable type">
                <option value="COLOR">Color</option>
                <option value="FLOAT">Number</option>
                <option value="STRING">Text</option>
                <option value="BOOLEAN">Boolean</option>
              </select>
            </label>
            <button type="button" @click="createVariable()">Create variable</button>
          </div>
          <div class="op-variables-scroll">
            <table v-if="activeCollection && shownVariables.length > 0">
              <thead>
                <tr>
                  <th class="op-variables-name-col">Name</th>
                  <th v-for="m in activeModes" :key="m.modeId">{{ m.name }}</th>
                  <th class="op-variables-action-col" aria-label="Row actions" />
                </tr>
              </thead>
              <tbody>
                <tr v-for="v in shownVariables" :key="v.id">
                  <td class="op-variables-name-col">
                    <input
                      :data-var-name="v.id"
                      type="text"
                      :value="v.name"
                      aria-label="Variable name"
                      @change="renameVariableTo(v.id, v.name, ($event.target as HTMLInputElement).value)"
                    />
                  </td>
                  <td v-for="m in activeModes" :key="m.modeId">
                    <template v-if="cellKind(v.type, v.valuesByMode[m.modeId]) === 'color'">
                      <ColorField
                        :color="colorOf(v.valuesByMode[m.modeId])"
                        :opacity="alphaOf(v.valuesByMode[m.modeId])"
                        @color="(c: Color) => setColor(v.id, m.modeId, c, alphaOf(v.valuesByMode[m.modeId]))"
                        @opacity="(o: number) => setColor(v.id, m.modeId, colorOf(v.valuesByMode[m.modeId]), o)"
                      />
                    </template>
                    <input
                      v-else-if="cellKind(v.type, v.valuesByMode[m.modeId]) === 'number'"
                      type="number"
                      :value="v.valuesByMode[m.modeId] as number"
                      :aria-label="`${v.name} in ${m.name}`"
                      @change="setNumber(v.id, m.modeId, ($event.target as HTMLInputElement).value)"
                    />
                    <input
                      v-else-if="cellKind(v.type, v.valuesByMode[m.modeId]) === 'string'"
                      type="text"
                      :value="v.valuesByMode[m.modeId] as string"
                      :aria-label="`${v.name} in ${m.name}`"
                      @change="updateVariableValue(v.id, m.modeId, ($event.target as HTMLInputElement).value as never)"
                    />
                    <input
                      v-else-if="cellKind(v.type, v.valuesByMode[m.modeId]) === 'boolean'"
                      type="checkbox"
                      :checked="v.valuesByMode[m.modeId] as boolean"
                      :aria-label="`${v.name} in ${m.name}`"
                      @change="updateVariableValue(v.id, m.modeId, ($event.target as HTMLInputElement).checked as never)"
                    />
                    <span v-else class="op-variables-muted">{{ otherLabel(v.valuesByMode[m.modeId]) }}</span>
                  </td>
                  <td class="op-variables-action-col">
                    <button type="button" class="op-variables-icon" :aria-label="`Remove ${v.name}`" @click="removeVariable(v.id)">−</button>
                  </td>
                </tr>
              </tbody>
            </table>
            <p v-else class="op-variables-empty-line">{{ emptyText }}</p>          </div>
        </section>

        <aside class="op-variables-pane" aria-label="Collection">
          <div class="op-variables-head"><span>Modes</span></div>
          <ul v-if="activeCollection" class="op-variables-list">
            <li v-for="m in activeModes" :key="m.modeId" class="op-variables-mode">
              <div class="op-variables-mode-head">
                <input
                  type="text"
                  :value="m.name"
                  :aria-label="`Mode name ${m.name}`"
                  @change="renameMode(m.modeId, ($event.target as HTMLInputElement).value.trim() || m.name)"
                />
                <button type="button" class="op-variables-icon" :aria-label="`Remove mode ${m.name}`" @click="removeModeChecked(m.modeId)">−</button>
              </div>
              <label class="op-variables-default">
                <input
                  type="radio"
                  name="default-mode"
                  :checked="activeCollection.defaultModeId === m.modeId"
                  @change="setDefaultMode(m.modeId)"
                />
                <span>Default</span>
              </label>
              <label class="op-variables-field">
                <span class="op-variables-label">Applies when</span>
                <select
                  :value="conditionKind(m.modeId)"
                  :aria-label="`Applies when for ${m.name}`"
                  @change="setConditionKind(m.modeId, ($event.target as HTMLSelectElement).value)"
                >
                  <option value="manual">Switched manually</option>
                  <option value="custom">Custom CSS</option>
                </select>
              </label>
              <label v-if="conditionKind(m.modeId) === 'custom'" class="op-variables-field">
                <span class="op-variables-label">Condition</span>
                <input
                  type="text"
                  :value="draftCondition(m.modeId)"
                  placeholder='[data-theme="dark"]'
                  :aria-label="`Condition for ${m.name}`"
                  @change="commitCondition(m.modeId, ($event.target as HTMLInputElement).value)"
                />
              </label>
              <button type="button" class="op-variables-wide" @click="duplicateMode(m.modeId)">Duplicate mode</button>
            </li>
          </ul>
          <button type="button" class="op-variables-wide" aria-label="Add mode" @click="addMode()">+ Add mode</button>

          <label v-if="activeCollection" class="op-variables-field">
            <span class="op-variables-label">Switch attribute</span>
            <input
              type="text"
              :value="switchAttribute"
              placeholder="data-theme"
              aria-label="Switch attribute"
              @input="switchAttribute = ($event.target as HTMLInputElement).value"
              @change="commitSwitchAttribute(($event.target as HTMLInputElement).value)"
            />
          </label>
          <p v-if="attributeError" class="op-variables-error" role="alert">{{ attributeError }}</p>

          <div class="op-variables-head"><span>Design tokens</span></div>
          <div class="op-variables-actions">
            <button type="button" @click="chooseImport()">Import design tokens</button>
            <button type="button" @click="exportTokens()">Export tokens</button>
          </div>
          <div v-if="pendingPlan" class="op-variables-plan">
            <p>
              Will add {{ pendingPlan.counts.added }}, update {{ pendingPlan.counts.updated }}, skip
              {{ pendingPlan.counts.skipped }}.
            </p>
            <ul>
              <li v-for="(s, i) in pendingPlan.skipped" :key="i">{{ s.name }}: {{ s.reason }}</li>
            </ul>
            <div class="op-variables-actions">
              <button type="button" class="mod-cta" @click="applyImport()">Apply import</button>
              <button type="button" @click="cancelImport()">Cancel</button>
            </div>
          </div>
        </aside>
      </div>
    </fieldset>
  </div>
</template>

<style scoped>
.op-variables-dialog {
  display: flex;
  flex-direction: column;
  gap: var(--size-4-3);
  min-height: 0;
  color: var(--text-normal);
}
.op-variables-form {
  border: 0;
  margin: 0;
  padding: 0;
  min-width: 0;
}
.op-variables-note {
  margin: 0;
  color: var(--text-muted);
  font-size: var(--font-ui-small);
}
/* Fixed height for the status row: a message appears inside it instead of pushing the layout down. */
.op-variables-status {
  display: flex;
  align-items: center;
  min-height: 20px;
  flex: none;
  overflow: hidden;
}
.op-variables-status > p {
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.op-variables-error {
  margin: 0;
  color: var(--text-error);
  font-size: var(--font-ui-smaller);
}
.op-variables-muted {
  color: var(--text-muted);
  font-size: var(--font-ui-smaller);
}

/* Three fixed columns and one height, so filtering or adding a mode never moves the dialog. The side panes are
   kept narrow so a three-mode table fits without scrolling sideways. */
.op-variables-layout {
  display: grid;
  grid-template-columns: 180px minmax(0, 1fr) 232px;
  gap: var(--size-4-3);
  height: min(62vh, 620px);
  min-height: 380px;
}
.op-variables-pane,
.op-variables-main {
  display: flex;
  flex-direction: column;
  gap: var(--size-4-2);
  min-width: 0;
  min-height: 0;
}
.op-variables-pane {
  overflow-y: auto;
  overflow-x: hidden;
  box-sizing: border-box;
  padding-right: var(--size-4-3);
}

.op-variables-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 24px;
  margin: var(--size-4-2) 0 0;
  font-size: var(--font-ui-small);
  font-weight: var(--font-semibold);
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.op-variables-pane > .op-variables-head:first-child {
  margin-top: 0;
}

.op-variables-list {
  display: flex;
  flex-direction: column;
  gap: var(--size-4-1);
  list-style: none;
  margin: 0;
  padding: 0;
}

/* Collections */
.op-variables-collection {
  width: 100%;
  padding: var(--size-4-1) var(--size-4-2);
  border: 0;
  border-radius: var(--radius-s);
  background: transparent;
  box-shadow: none;
  color: var(--text-normal);
  font-size: var(--font-ui-small);
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.op-variables-collection:hover {
  background: var(--background-modifier-hover);
}
.op-variables-collection.is-active {
  background: var(--background-modifier-active-hover);
  color: var(--text-accent);
  font-weight: var(--font-medium);
}

/* Table */
.op-variables-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--size-4-2);
}
.op-variables-search {
  flex: 1 1 160px;
  min-width: 0;
}
/* A labelled control keeps its select at its natural width, so the label reads as part of the control. */
.op-variables-inline {
  display: flex;
  align-items: center;
  gap: var(--size-4-1);
  min-width: 0;
}
.op-variables-inline select {
  width: auto;
  flex: 0 0 auto;
}
.op-variables-create {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--size-4-2);
  padding-bottom: var(--size-4-1);
  border-bottom: 1px solid var(--background-modifier-border);
}

/* The scroll wrapper keeps a wide table inside the column instead of clipping at the modal edge. */
.op-variables-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  border: 1px solid var(--background-modifier-border);
  border-radius: var(--radius-m);
}
.op-variables-scroll table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--font-ui-small);
}
.op-variables-scroll th,
.op-variables-scroll td {
  box-sizing: border-box;
  padding: var(--size-4-1) var(--size-4-2);
  text-align: left;
  vertical-align: middle;
  border-bottom: 1px solid var(--background-modifier-border);
}
.op-variables-scroll thead th {
  position: sticky;
  top: 0;
  z-index: 2;
  background: var(--background-secondary);
  color: var(--text-muted);
  font-weight: var(--font-medium);
  white-space: nowrap;
}
.op-variables-scroll tbody tr:last-child td {
  border-bottom: 0;
}
.op-variables-scroll tbody tr:hover {
  background: var(--background-modifier-hover);
}
.op-variables-scroll td input[type='text'],
.op-variables-scroll td input[type='number'] {
  width: 100%;
  min-width: 0;
}
/* The Name column stays put when the table scrolls sideways, so a value is never read without its variable.
   It needs its own opaque background, or the cells sliding underneath would show through. */
.op-variables-name-col {
  position: sticky;
  left: 0;
  z-index: 1;
  min-width: 160px;
  background: var(--background-primary);
}
.op-variables-scroll thead th.op-variables-name-col {
  z-index: 3;
  background: var(--background-secondary);
}
.op-variables-scroll tbody tr:hover .op-variables-name-col {
  background: var(--background-modifier-hover);
}
/* A mode column is wide enough for a swatch, a full RRGGBB hex and the opacity field without cutting either.
   When the modes outgrow the dialog the table scrolls sideways, and the Name column above stays in view. */
.op-variables-scroll th:not(.op-variables-name-col):not(.op-variables-action-col),
.op-variables-scroll td:not(.op-variables-name-col):not(.op-variables-action-col) {
  width: 178px;
  min-width: 178px;
  max-width: 178px;
}
.op-variables-scroll .op-color {
  gap: var(--size-4-1);
}
/* The hex keeps its full RRGGBB. It is a text input now, so it carries the dialog's 13px font rather than the
   browser's default, and six digits plus padding need about 84px; the swatch and the opacity field share the cell,
   so the opacity drops to its own line when the room runs out rather than squeezing the hex. */
.op-variables-scroll .op-color {
  flex-wrap: wrap;
}
.op-variables-scroll .op-hex {
  flex: 1 0 auto;
  min-width: 84px;
  width: auto;
  padding: 0 8px;
  font-variant-numeric: tabular-nums;
}
.op-variables-scroll .op-color-opacity {
  flex: none;
  width: 58px;
}
.op-variables-action-col {
  box-sizing: border-box;
  width: 36px;
  min-width: 36px;
  padding-left: 0;
  padding-right: var(--size-4-2);
  text-align: right;
}
.op-variables-empty-line {
  margin: 0;
  padding: var(--size-4-4);
  color: var(--text-muted);
  font-size: var(--font-ui-small);
  text-align: center;
}

/* Inspector */
.op-variables-mode {
  display: flex;
  flex-direction: column;
  gap: var(--size-4-1);
  padding: var(--size-4-2);
  border: 1px solid var(--background-modifier-border);
  border-radius: var(--radius-m);
  background: var(--background-secondary);
}
.op-variables-mode-head {
  display: flex;
  align-items: center;
  gap: var(--size-4-1);
}
.op-variables-mode-head input {
  flex: 1 1 auto;
  min-width: 0;
}
.op-variables-default {
  display: flex;
  align-items: center;
  gap: var(--size-4-1);
  font-size: var(--font-ui-smaller);
  color: var(--text-muted);
}
.op-variables-default input[type='radio'] {
  margin: 0;
}
.op-variables-field {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.op-variables-label {
  font-size: var(--font-ui-smaller);
  color: var(--text-muted);
}
.op-variables-field input,
.op-variables-field select {
  width: 100%;
  min-width: 0;
}
.op-variables-wide {
  width: 100%;
  /* The pane is a flex column with a fixed height, so a button with no flex rule shrinks to its text (18px). */
  flex: none;
}

/* Actions sit on their own row, so a button never touches the heading above it. */
.op-variables-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--size-4-2);
}
.op-variables-icon {
  flex: none;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-s);
  background: transparent;
  box-shadow: none;
  color: var(--text-muted);
  line-height: 1;
  cursor: pointer;
}
.op-variables-icon:hover {
  background: var(--background-modifier-hover);
  color: var(--text-normal);
}

.op-variables-plan {
  display: flex;
  flex-direction: column;
  gap: var(--size-4-1);
  padding: var(--size-4-2);
  border: 1px solid var(--background-modifier-border);
  border-radius: var(--radius-m);
  background: var(--background-secondary);
  font-size: var(--font-ui-smaller);
}
.op-variables-plan p,
.op-variables-plan ul {
  margin: 0;
}
.op-variables-plan ul {
  padding-left: var(--size-4-4);
  color: var(--text-muted);
}

.op-variables-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--size-4-3);
  padding: var(--size-4-8) var(--size-4-4);
  border: 1px dashed var(--background-modifier-border);
  border-radius: var(--radius-m);
  color: var(--text-muted);
}
.op-variables-empty p {
  margin: 0;
}
</style>
