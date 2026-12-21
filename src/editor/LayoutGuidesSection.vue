<script setup lang="ts">
// The Design panel's Layout guide section (spec 41): grid, column and row guides that the canvas draws. Newest first.
// Guides live on the frame's layoutGrids; each change is one undo step. A locked layer keeps its eye toggle only.
import { computed, ref, watch } from 'vue'
import type { LayoutGrid } from '@open-pencil/scene-graph'
import type { Color } from '@open-pencil/scene-graph/primitives'
import { isAutoGridCount, layoutGridColor, layoutGridCount, layoutGridPattern } from '@open-pencil/scene-graph/layout'
import { useEditor } from '@open-pencil/vue'
import { useNodeProps } from '@open-pencil/vue/controls/node-props'
import { ColorField, NumField } from './fields'
import SharedStylePicker from './SharedStylePicker.vue'
import {
  alignmentChoices,
  countFor,
  effectiveAlignment,
  expandedAfterAdd,
  expandedAfterRemove,
  guideCountError,
  guideSummary,
  newGuide,
  type GuideAlignment,
  type GuidePattern,
} from './layout-grid'

const editor = useEditor()
const { node, isMulti } = useNodeProps()

// Figma-style layout guides can sit on frames, components and instances.
const GUIDE_HOSTS = new Set(['FRAME', 'COMPONENT', 'INSTANCE'])
const target = computed(() => (!isMulti.value ? node.value : null))
const isHost = computed(() => !!target.value && GUIDE_HOSTS.has(target.value.type))
const locked = computed(() => !!target.value?.locked)
const guides = computed<LayoutGrid[]>(() => target.value?.layoutGrids ?? [])

// Which guide rows show their settings. Indexes, so they move with the list when a guide is added or removed.
const expanded = ref<number[]>([])
const countErrors = ref<Record<number, string>>({})
watch(
  () => target.value?.id,
  () => {
    expanded.value = []
    countErrors.value = {}
  },
)

function isOpen(i: number): boolean {
  return expanded.value.includes(i)
}
function toggleOpen(i: number) {
  expanded.value = isOpen(i) ? expanded.value.filter((j) => j !== i) : [...expanded.value, i]
}

function setGuides(next: LayoutGrid[], label: string) {
  const n = target.value
  if (!n) return
  editor.updateNodeWithUndo(n.id, { layoutGrids: next }, label)
}
function patchGuide(i: number, patch: Partial<LayoutGrid>, label: string) {
  setGuides(
    guides.value.map((g, j) => (j === i ? { ...g, ...patch } : g)),
    label,
  )
}

function addGuide() {
  setGuides([newGuide(), ...guides.value], 'Add layout guide')
  expanded.value = expandedAfterAdd(expanded.value)
}
function removeGuide(i: number) {
  setGuides(
    guides.value.filter((_, j) => j !== i),
    'Remove layout guide',
  )
  expanded.value = expandedAfterRemove(expanded.value, i)
}
function isVisible(g: LayoutGrid): boolean {
  return g.visible !== false
}
function toggleVisible(i: number) {
  patchGuide(i, { visible: !isVisible(guides.value[i]) }, 'Toggle layout guide')
}

function setPattern(i: number, pattern: GuidePattern) {
  patchGuide(i, { pattern }, 'Change layout guide pattern')
}
function setCount(i: number, choice: 'auto' | 'custom') {
  // Switching to a number starts at 12, the usual column count; a typed value replaces it.
  patchGuide(i, { count: choice === 'auto' ? countFor('auto') : 12 }, 'Change layout guide count')
}
function commitCount(i: number, value: number) {
  const error = guideCountError(value)
  countErrors.value = { ...countErrors.value, [i]: error ?? '' }
  if (error) return
  patchGuide(i, { count: countFor(value) }, 'Change layout guide count')
}
function setAlignment(i: number, alignment: GuideAlignment) {
  patchGuide(i, { alignment }, 'Change layout guide type')
}
function setNumber(i: number, key: 'sectionSize' | 'offset' | 'gutterSize', value: number) {
  patchGuide(i, { [key]: value }, 'Change layout guide')
}
function setColor(i: number, c: Color) {
  const current = layoutGridColor(guides.value[i])
  patchGuide(i, { color: { r: c.r, g: c.g, b: c.b, a: current.a } }, 'Change layout guide colour')
}
function setOpacity(i: number, opacity: number) {
  const current = layoutGridColor(guides.value[i])
  patchGuide(i, { color: { ...current, a: opacity } }, 'Change layout guide opacity')
}

function patternOf(g: LayoutGrid): GuidePattern {
  return layoutGridPattern(g)
}
function countOf(g: LayoutGrid): number {
  return layoutGridCount(g)
}
</script>

<template>
  <section v-if="target && isHost" class="op-prop op-layout-guides">
    <div class="op-prop-head">
      Layout guide
      <button
        type="button"
        class="op-icon-btn"
        title="Add layout guide"
        aria-label="Add layout guide"
        :disabled="locked"
        @click="addGuide"
      >
        <svg class="op-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"><path d="M8 3v10M3 8h10" /></svg>
      </button>
    </div>
    <SharedStylePicker kind="grid" label="Grid style" :disabled="locked" />

    <ul v-if="guides.length" class="op-guide-list">
      <li v-for="(g, i) in guides" :key="i" class="op-guide">
        <div class="op-guide-row">
          <button
            type="button"
            class="op-icon-btn"
            :class="{ 'is-on': isOpen(i) }"
            :aria-expanded="isOpen(i)"
            :title="isOpen(i) ? 'Hide guide settings' : 'Show guide settings'"
            :aria-label="isOpen(i) ? 'Hide guide settings' : 'Show guide settings'"
            @click="toggleOpen(i)"
          >{{ isOpen(i) ? '▾' : '▸' }}</button>
          <select
            class="op-cp-select"
            :value="patternOf(g)"
            aria-label="Guide pattern"
            :disabled="locked"
            @change="(e: Event) => setPattern(i, (e.target as HTMLSelectElement).value as GuidePattern)"
          >
            <option value="GRID">Grid</option>
            <option value="COLUMNS">Columns</option>
            <option value="ROWS">Rows</option>
          </select>
          <span class="op-guide-summary">{{ guideSummary(g) }}</span>
          <button
            type="button"
            class="op-icon-btn"
            :class="{ 'is-on': isVisible(g) }"
            :aria-pressed="isVisible(g)"
            :title="isVisible(g) ? 'Hide guide' : 'Show guide'"
            :aria-label="isVisible(g) ? 'Hide guide' : 'Show guide'"
            @click="toggleVisible(i)"
          >
            <svg class="op-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round">
              <path d="M1.5 8s2.4-4 6.5-4 6.5 4 6.5 4-2.4 4-6.5 4S1.5 8 1.5 8z" />
              <circle cx="8" cy="8" r="2" />
              <path v-if="!isVisible(g)" d="M2.5 2.5l11 11" />
            </svg>
          </button>
          <button
            type="button"
            class="op-icon-btn"
            title="Remove layout guide"
            aria-label="Remove layout guide"
            :disabled="locked"
            @click="removeGuide(i)"
          >×</button>
        </div>

        <fieldset v-if="isOpen(i)" :disabled="locked" class="op-guide-settings">
          <template v-if="patternOf(g) !== 'GRID'">
            <label class="op-guide-field" title="Count">
              <span class="op-guide-label">Count</span>
              <select
                :value="isAutoGridCount(countOf(g)) ? 'auto' : 'custom'"
                aria-label="Guide count"
                @change="(e: Event) => setCount(i, (e.target as HTMLSelectElement).value as 'auto' | 'custom')"
              >
                <option value="auto">Auto</option>
                <option value="custom">Number</option>
              </select>
            </label>
            <label v-if="!isAutoGridCount(countOf(g))" class="op-guide-field" title="Number of lines">
              <span class="op-guide-label">Lines</span>
              <NumField
                label=""
                title="Count"
                :min="1"
                :value="countOf(g)"
                @commit="(v: number) => commitCount(i, v)"
              />
            </label>
            <p v-if="countErrors[i]" class="op-prop-note is-error">{{ countErrors[i] }}</p>
            <label class="op-guide-field" title="Type">
              <span class="op-guide-label">Type</span>
              <select
                :value="effectiveAlignment(g)"
                aria-label="Guide type"
                @change="(e: Event) => setAlignment(i, (e.target as HTMLSelectElement).value as GuideAlignment)"
              >
                <option v-for="o in alignmentChoices(patternOf(g))" :key="o.value" :value="o.value">{{ o.label }}</option>
              </select>
            </label>
            <label class="op-guide-field" :title="patternOf(g) === 'COLUMNS' ? 'Column width' : 'Row height'">
              <span class="op-guide-label">{{ patternOf(g) === 'COLUMNS' ? 'Width' : 'Height' }}</span>
              <NumField
                label=""
                :title="patternOf(g) === 'COLUMNS' ? 'Column width' : 'Row height'"
                :min="1"
                :value="g.sectionSize ?? 10"
                @commit="(v: number) => setNumber(i, 'sectionSize', v)"
              />
            </label>
            <label class="op-guide-field" title="Margin or offset">
              <span class="op-guide-label">Margin</span>
              <NumField
                label=""
                title="Margin or offset"
                :value="g.offset ?? 0"
                @commit="(v: number) => setNumber(i, 'offset', v)"
              />
            </label>
            <label class="op-guide-field" title="Gutter">
              <span class="op-guide-label">Gutter</span>
              <NumField
                label=""
                title="Gutter"
                :min="0"
                :value="g.gutterSize ?? 0"
                @commit="(v: number) => setNumber(i, 'gutterSize', v)"
              />
            </label>
          </template>
          <template v-else>
            <label class="op-guide-field" title="Grid size">
              <span class="op-guide-label">Size</span>
              <NumField
                label=""
                title="Grid size"
                :min="1"
                :value="g.sectionSize ?? 10"
                @commit="(v: number) => setNumber(i, 'sectionSize', v)"
              />
            </label>
          </template>
          <label class="op-guide-field op-guide-color" title="Colour">
            <span class="op-guide-label">Color</span>
            <ColorField
              :color="layoutGridColor(g)"
              :opacity="layoutGridColor(g).a"
              @color="(c: Color) => setColor(i, c)"
              @opacity="(o: number) => setOpacity(i, o)"
            />
          </label>
        </fieldset>
      </li>
    </ul>
  </section>
</template>

<style>
.op-guide-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.op-guide-row { display: flex; align-items: center; gap: 4px; }
.op-guide-summary { flex: 1; font-size: 12px; color: var(--text-muted); }
/* A clean two-column grid with readable labels, as OpenPencil shows: label on the left, control on the right. */
.op-guide-settings {
  border: none;
  margin: 8px 0 0;
  padding: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 8px 10px;
  align-items: center;
}
.op-guide-field { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.op-guide-label {
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.2;
}
.op-guide-field > select,
.op-guide-field > .op-field { width: 100%; min-width: 0; box-sizing: border-box; }
.op-guide-field > .op-field { height: 28px; }
/* A guide's count error and the colour span both columns, so neither is squeezed into a half-width cell.
   Scoped under .op-shell to outweigh the shell's own .op-color rules (flex: none, fixed padding). */
.op-shell .op-guide-settings > .op-prop-note,
.op-shell .op-guide-settings > .op-guide-color { grid-column: 1 / -1; }
.op-shell .op-guide-color .op-color {
  flex: 1 1 auto;
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding-right: 0;
}
.op-shell .op-guide-color .op-hex { min-width: 0; flex: 1 1 auto; max-width: 7em; }
.op-shell .op-guide-color .op-color-opacity { flex: none; width: 48px; }
</style>
