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
  modeRemovalError,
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

const variableCount = computed(() => {
  void editor.state.sceneVersion
  return activeCollectionId.value ? editor.getVariablesForCollection(activeCollectionId.value).length : 0
})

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

function deleteCollection() {
  if (!confirmDeleteCollection.value) {
    confirmDeleteCollection.value = true
    return
  }
  removeCollection(activeCollectionId.value)
  confirmDeleteCollection.value = false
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
    <p v-if="readOnly" class="op-prop-note">This document is read-only, so variables cannot be changed here.</p>
    <p v-if="notice" class="op-prop-note" role="status">{{ notice }}</p>
    <fieldset :disabled="readOnly" class="op-variables-form">
      <div v-if="collections.length === 0" class="op-variables-empty">
        <p>No variable collections yet</p>
        <button type="button" @click="addCollection()">Create collection</button>
        <button type="button" @click="chooseImport()">Import design tokens</button>
      </div>

      <div v-else class="op-variables-layout">
        <aside class="op-variables-collections" aria-label="Collections">
          <div class="op-variables-head">
            <span>Collections</span>
            <button type="button" aria-label="Add collection" @click="addCollection()">+</button>
          </div>
          <ul>
            <li v-for="c in collections" :key="c.id">
              <button
                v-if="editingCollection !== c.id"
                type="button"
                :aria-pressed="c.id === activeCollectionId"
                @click="setActiveCollection(c.id)"
                @dblclick="editingCollection = c.id"
              >
                {{ c.name }}
              </button>
              <input
                v-else
                :value="c.name"
                aria-label="Collection name"
                @keydown.enter="commitCollectionName(c.id, ($event.target as HTMLInputElement).value)"
                @blur="commitCollectionName(c.id, ($event.target as HTMLInputElement).value)"
              />
            </li>
          </ul>
          <div v-if="activeCollection" class="op-variables-delete">
            <button type="button" @click="deleteCollection()">
              {{ confirmDeleteCollection ? `Confirm delete (${variableCount} variables)` : 'Delete collection' }}
            </button>
          </div>
        </aside>

        <section class="op-variables-table" aria-label="Variables">
          <div class="op-variables-toolbar">
            <input
              type="search"
              placeholder="Search variables"
              aria-label="Search variables"
              :value="searchTerm"
              @input="setSearchTerm(($event.target as HTMLInputElement).value)"
            />
            <select v-model="typeFilter" aria-label="Filter by type">
              <option value="ALL">All types</option>
              <option value="COLOR">Color</option>
              <option value="FLOAT">Number</option>
              <option value="STRING">Text</option>
              <option value="BOOLEAN">Boolean</option>
            </select>
            <select v-model="newType" aria-label="New variable type">
              <option value="COLOR">Color</option>
              <option value="FLOAT">Number</option>
              <option value="STRING">Text</option>
              <option value="BOOLEAN">Boolean</option>
            </select>
            <button type="button" @click="createVariable()">Create variable</button>
          </div>
          <table v-if="activeCollection">
            <thead>
              <tr>
                <th>Name</th>
                <th v-for="m in activeModes" :key="m.modeId">{{ m.name }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="v in shownVariables" :key="v.id">
                <td>
                  <input
                    :data-var-name="v.id"
                    :value="v.name"
                    aria-label="Variable name"
                    @change="renameVariableTo(v.id, v.name, ($event.target as HTMLInputElement).value)"
                  />
                  <button type="button" :aria-label="`Remove ${v.name}`" @click="removeVariable(v.id)">−</button>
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
                  <span v-else class="op-prop-note">{{ otherLabel(v.valuesByMode[m.modeId]) }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </section>

        <aside class="op-variables-inspector" aria-label="Collection">
          <div class="op-variables-head"><span>Modes</span></div>
          <ul v-if="activeCollection">
            <li v-for="m in activeModes" :key="m.modeId" class="op-variables-mode">
              <input
                :value="m.name"
                :aria-label="`Mode name ${m.name}`"
                @change="renameMode(m.modeId, ($event.target as HTMLInputElement).value.trim() || m.name)"
              />
              <label>
                <input
                  type="radio"
                  name="default-mode"
                  :checked="activeCollection.defaultModeId === m.modeId"
                  @change="setDefaultMode(m.modeId)"
                />
                Default
              </label>
              <button type="button" @click="duplicateMode(m.modeId)">Duplicate</button>
              <button type="button" @click="removeModeChecked(m.modeId)">Remove</button>
            </li>
          </ul>
          <button type="button" aria-label="Add mode" @click="addMode()">+ Add mode</button>

          <div class="op-variables-head"><span>Design tokens</span></div>
          <button type="button" @click="chooseImport()">Import design tokens</button>
          <button type="button" @click="exportTokens()">Export tokens</button>
          <div v-if="pendingPlan" class="op-variables-plan">
            <p>
              Will add {{ pendingPlan.counts.added }}, update {{ pendingPlan.counts.updated }}, skip
              {{ pendingPlan.counts.skipped }}.
            </p>
            <ul>
              <li v-for="(s, i) in pendingPlan.skipped" :key="i">{{ s.name }}: {{ s.reason }}</li>
            </ul>
            <button type="button" @click="applyImport()">Apply import</button>
            <button type="button" @click="cancelImport()">Cancel</button>
          </div>
        </aside>
      </div>
    </fieldset>
  </div>
</template>

<style scoped>
.op-variables-dialog { display: flex; flex-direction: column; gap: 8px; min-height: 0; }
.op-variables-form { border: 0; margin: 0; padding: 0; min-width: 0; }
.op-variables-layout { display: grid; grid-template-columns: 180px 1fr 240px; gap: 12px; min-height: 60vh; }
.op-variables-collections ul, .op-variables-inspector ul { list-style: none; padding: 0; margin: 0; }
.op-variables-head { display: flex; justify-content: space-between; align-items: center; font-weight: 600; margin: 8px 0 4px; }
.op-variables-toolbar { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 8px; }
.op-variables-table { overflow: auto; }
.op-variables-table table { width: 100%; border-collapse: collapse; }
.op-variables-table th, .op-variables-table td { text-align: left; padding: 4px; border-bottom: 1px solid var(--background-modifier-border); }
.op-variables-mode { display: flex; flex-direction: column; gap: 4px; padding: 6px 0; }
</style>
