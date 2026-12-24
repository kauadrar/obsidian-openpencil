<script setup lang="ts">
// Authoring for a selected main component or component set (spec 40): nested instances to expose, variant
// properties and values, slots, and the interaction-state behaviour. Instances get none of these; they use the
// instance controls from spec 28.
import { computed, nextTick, ref, watch } from 'vue'
import { useEditor } from '@open-pencil/vue'
import { useComponentPropertyAuthoring } from '@open-pencil/vue/controls/component-props'
import { useVariantAuthoring } from '@open-pencil/vue/controls/variants'
import { useSlotAuthoring } from '@open-pencil/vue/controls/slots'
import { useBehaviour } from '@open-pencil/vue/controls/behaviour'
import {
  BEHAVIOUR_CHOICES,
  filterBehaviours,
  mutationRefusal,
  nameError,
  slotLimitsError,
  statesRows,
  variantValues,
  type StateRow,
} from './component-authoring'

const comp = useComponentPropertyAuthoring()
const variants = useVariantAuthoring()
const slots = useSlotAuthoring()
const behaviour = useBehaviour()
const editor = useEditor()

const editable = computed(() => comp.editable.value)
const note = ref<string | null>(null)
const noteEl = ref<HTMLElement | null>(null)

// The note is the last element in the panel, so it lands under Obsidian's status bar and reads as cut off. Bring
// it into view when it appears.
watch(note, async (text) => {
  if (!text) return
  await nextTick()
  noteEl.value?.scrollIntoView({ block: 'nearest' })
})

// A duplicate-variant conflict is shown by the diagnostics list, not by the note, so it needs the same treatment:
// pressing Duplicate in a maximised window left its first line behind the status bar until the panel was scrolled.
const diagnosticsEl = ref<HTMLElement | null>(null)
watch(
  () => variants.diagnostics.value.length,
  async (count) => {
    if (count === 0) return
    await nextTick()
    diagnosticsEl.value?.scrollIntoView({ block: 'nearest' })
  },
)

/**
 * What a duplicate-variant conflict names: the values the clashing variants share, then how many share them. The
 * variants are duplicates by definition, so their own names are identical ("Size=Small / Size=Small" read as a
 * stutter); the combination is what a person has to change.
 */
function conflictMessage(conflict: { values?: Record<string, string>; componentIds: readonly string[] }): string {
  const shared = Object.entries(conflict.values ?? {})
    .map(([property, value]) => `${property}=${value}`)
    .join(' / ')
  const count = conflict.componentIds.length
  if (!shared) return `${count} variants share the same values`
  return `${count} variants share ${shared}`
}
const behaviourSearch = ref('')
const behaviourOpen = ref(false)
/** Whether the behaviour list has to open upward to stay inside the panel. */
const behaviourAbove = ref(false)
const choices = computed(() => filterBehaviours(behaviourSearch.value))

/**
 * The variant properties with the values the panel should list. The SDK's definitions only carry values some variant
 * already uses, so a value just added is merged back in from the property definition.
 */
const variantDefs = computed(() => {
  const used = editor.collectVariantOptions(componentSetId.value ?? '')
  const declared = new Map(
    editor
      .getComponentSetPropertyDefs(componentSetId.value ?? '')
      .filter((d) => d.type === 'VARIANT')
      .map((d) => [d.id, d.variantOptions ?? []] as const),
  )
  return variants.definitions.value.map((d) => ({
    ...d,
    values: variantValues(declared.get(d.id), used.get(d.name) ? [...(used.get(d.name) as Set<string>)] : d.values),
  }))
})

const componentSetId = computed(() => variants.componentSet.value?.id ?? null)

// Shows the refusal the SDK gives, or nothing when the change went through.
function apply(ok: boolean | undefined | null) {
  note.value = ok === false ? 'The editor did not apply this change' : null
}

function renameVariant(propertyId: string, current: string, event: Event) {
  const input = event.target as HTMLInputElement
  const taken = variants.definitions.value.filter((d) => d.id !== propertyId).map((d) => d.name)
  const err = nameError(input.value, taken, current)
  if (err) {
    note.value = err
    input.value = current
    return
  }
  if (input.value.trim() !== current) apply(variants.renameProperty(propertyId, input.value.trim()))
}

function removeVariant(propertyId: string, name: string) {
  if (!window.confirm(`Remove the "${name}" property?`)) return
  apply(variants.removeProperty(propertyId))
}

function addValue(propertyId: string, input: HTMLInputElement) {
  const value = input.value.trim()
  if (!value) return
  input.value = ''
  apply(comp.addVariantValue(propertyId, value))
}

function removeValue(propertyId: string, value: string) {
  const result = comp.removeVariantValue(propertyId, value)
  note.value = result ? mutationRefusal(result) : null
}

function renameValue(propertyId: string, previous: string, event: Event) {
  const input = event.target as HTMLInputElement
  const value = input.value.trim()
  if (!value || value === previous) {
    input.value = previous
    return
  }
  apply(comp.renameVariantValue(propertyId, previous, value))
}

const limitErrors = computed(() => {
  const map: Record<string, string | null> = {}
  for (const s of slots.slots.value) map[s.id] = slotLimitsError(s.minChildren, s.maxChildren)
  return map
})

function setLimit(propertyId: string, which: 'minChildren' | 'maxChildren', event: Event, current: { minChildren?: number; maxChildren?: number }) {
  const raw = (event.target as HTMLInputElement).value.trim()
  const value = raw === '' ? undefined : Number(raw)
  const next = { minChildren: current.minChildren, maxChildren: current.maxChildren, [which]: value }
  if (slotLimitsError(next.minChildren, next.maxChildren)) {
    note.value = slotLimitsError(next.minChildren, next.maxChildren)
    ;(event.target as HTMLInputElement).value = raw === '' ? '' : String(current[which] ?? '')
    return
  }
  slots.setLimits(propertyId, next)
}

function removeSlot(propertyId: string, name: string) {
  if (!window.confirm(`Remove the "${name}" slot?`)) return
  slots.remove(propertyId)
}

const states = computed<StateRow[]>(() => {
  const b = behaviour.behaviour.value
  if (!b) return []
  const bound = b.states.propertyId
  const def = b.states.options.find((o) => o.id === bound)
  return statesRows(b.states.available, b.states.values, def ? def.values : null)
})

function mapState(row: StateRow, value: string) {
  behaviour.mapState(row.state, value)
}

/**
 * Opens or closes the behaviour list, deciding which way it faces. The list is ~230px tall and the panel scrolls,
 * so opening downward from a section near the bottom would put it past the panel's edge and look like nothing
 * happened. Measured from the button, against the panel's visible box.
 */
function toggleBehaviourMenu(event: MouseEvent) {
  if (behaviourOpen.value) {
    behaviourOpen.value = false
    return
  }
  const button = event.currentTarget as HTMLElement
  const panel = button.closest('.op-design')
  const buttonBox = button.getBoundingClientRect()
  const panelBox = panel ? panel.getBoundingClientRect() : { bottom: window.innerHeight, top: 0 }
  const MENU_HEIGHT = 240
  behaviourAbove.value = buttonBox.bottom + MENU_HEIGHT > panelBox.bottom && buttonBox.top - panelBox.top > MENU_HEIGHT
  behaviourOpen.value = true
}
</script>

<template>
  <div class="op-component-authoring" :class="{ 'is-readonly': !editable }">
    <!-- Nested instances -->
    <section v-if="comp.nestedInstances.value.length" class="op-prop op-nested-instances">
      <div class="op-prop-head"><span>Nested instances</span></div>
      <div v-for="inst in comp.nestedInstances.value" :key="inst.id" class="op-nested-row">
        <span class="op-nested-name">{{ inst.name }}</span>
        <label class="op-nested-expose">
          <input
            type="checkbox"
            :checked="inst.exposed"
            :disabled="!editable || !inst.available"
            :title="inst.available ? undefined : 'Not available'"
            @change="comp.setExposed(inst.id, !inst.exposed)"
          />
          <span>Expose</span>
        </label>
      </div>
    </section>

    <!-- Variants -->
    <section v-if="variants.active.value" class="op-prop op-variants">
      <div class="op-prop-head">
        <span>Variants</span>
        <span>
          <button type="button" class="op-icon-btn" title="Add variant" aria-label="Add variant" :disabled="!editable" @click="apply(variants.addVariant() !== undefined ? true : false)">+ Variant</button>
          <button type="button" class="op-icon-btn" title="Duplicate variant" aria-label="Duplicate variant" :disabled="!editable" @click="apply(variants.duplicateVariant() !== undefined ? true : false)">Duplicate</button>
        </span>
      </div>
      <div v-if="variants.definitions.value.length === 0" class="op-prop-note">Add a property to start</div>
      <div v-for="def in variantDefs" :key="def.id" class="op-variant-prop">
        <div class="op-variant-prop-head">
          <input
            class="op-component-prop-name"
            :value="def.name"
            aria-label="Variant property name"
            :disabled="!editable"
            @change="(e: Event) => renameVariant(def.id, def.name, e)"
          />
          <button type="button" class="op-icon-btn" title="Remove property" aria-label="Remove variant property" :disabled="!editable" @click="removeVariant(def.id, def.name)">−</button>
        </div>
        <div class="op-variant-values">
          <span v-for="value in def.values" :key="value" class="op-variant-value">
            <input
              class="op-component-prop-default"
              :value="value"
              aria-label="Variant value"
              :disabled="!editable"
              @change="(e: Event) => renameValue(def.id, value, e)"
            />
            <button type="button" class="op-icon-btn" title="Remove value" aria-label="Remove value" :disabled="!editable" @click="removeValue(def.id, value)">×</button>
          </span>
          <input
            class="op-component-prop-default"
            placeholder="New value"
            aria-label="New value"
            :disabled="!editable"
            @keydown.enter.prevent="(e: KeyboardEvent) => addValue(def.id, e.target as HTMLInputElement)"
          />
        </div>
      </div>
      <button type="button" class="op-icon-btn" title="Add property" aria-label="Add variant property" :disabled="!editable" @click="apply(variants.addProperty() !== undefined ? true : false)">+ Property</button>
      <ul v-if="variants.diagnostics.value.length" ref="diagnosticsEl" class="op-variant-diagnostics">
        <li v-for="(d, i) in variants.diagnostics.value" :key="i">
          {{ conflictMessage(d) }}
        </li>
      </ul>    </section>

    <!-- Slots -->
    <section v-if="slots.active.value" class="op-prop op-slots">
      <div class="op-prop-head">
        <span>Slots</span>
        <button type="button" class="op-icon-btn" title="Create slot" aria-label="Create slot" :disabled="!editable || !slots.canCreate.value" @click="apply(slots.create() !== null)">+ Slot</button>
      </div>
      <div v-for="s in slots.slots.value" :key="s.id" class="op-slot-row">
        <input class="op-component-prop-name" :value="s.name" aria-label="Slot name" :disabled="!editable" @change="(e: Event) => slots.rename(s.id, (e.target as HTMLInputElement).value.trim() || s.name)" />
        <input class="op-component-prop-default" :value="s.description" placeholder="Description" aria-label="Slot description" :disabled="!editable" @change="(e: Event) => slots.describe(s.id, (e.target as HTMLInputElement).value)" />
        <label>Minimum <input type="number" min="0" :value="s.minChildren ?? ''" aria-label="Minimum layers" :disabled="!editable" @change="(e: Event) => setLimit(s.id, 'minChildren', e, s)" /></label>
        <label>Maximum <input type="number" min="0" :value="s.maxChildren ?? ''" aria-label="Maximum layers" :disabled="!editable" @change="(e: Event) => setLimit(s.id, 'maxChildren', e, s)" /></label>
        <span v-if="limitErrors[s.id]" class="op-prop-error">{{ limitErrors[s.id] }}</span>
        <label class="op-nested-expose">
          <input type="checkbox" :checked="s.preferredOnly" :disabled="!editable" @change="(e: Event) => slots.setPreferredOnly(s.id, (e.target as HTMLInputElement).checked)" />
          <span>Preferred only</span>
        </label>
        <div class="op-slot-preferred">
          <label v-for="opt in slots.options(s.id)" :key="opt.id" class="op-nested-expose">
            <input type="checkbox" :checked="opt.preferred" :disabled="!editable" @change="(e: Event) => slots.setPreferred(s.id, opt.id, (e.target as HTMLInputElement).checked)" />
            <span>{{ opt.name }}</span>
          </label>
        </div>
        <button type="button" class="op-icon-btn" title="Remove slot" aria-label="Remove slot" :disabled="!editable" @click="removeSlot(s.id, s.name)">Remove slot</button>
      </div>
    </section>

    <!-- Behaviour -->
    <section v-if="behaviour.active.value" class="op-prop op-behaviour">
      <div class="op-prop-head">
        <span>Behaviour</span>
        <!-- The list is absolutely positioned, so it needs a positioned wrapper of its own; without one it escaped
             to the page bottom, below the viewport, and the click looked like it did nothing. -->
        <div class="op-add-wrap">
          <button
            type="button"
            class="op-icon-btn"
            title="Add behaviour"
            aria-label="Add behaviour"
            :aria-expanded="behaviourOpen"
            :disabled="!editable"
            @click="toggleBehaviourMenu"
          >
            +
          </button>
          <div v-if="behaviourOpen && !behaviour.behaviour.value" class="op-add-menu" :class="{ 'is-above': behaviourAbove }">
            <input v-model="behaviourSearch" class="op-component-prop-name" placeholder="Search" aria-label="Search behaviours" />
            <ul role="menu">
              <li v-for="c in choices" :key="c.kind">
                <button type="button" role="menuitem" class="op-add-item" @click="behaviour.add(c.kind); behaviourOpen = false">{{ c.label }}</button>
              </li>
            </ul>
          </div>
        </div>
      </div>
      <div v-if="behaviour.behaviour.value">
        <div class="op-prop-note">{{ BEHAVIOUR_CHOICES.find((c) => c.kind === behaviour.behaviour.value?.kind)?.label }}</div>
        <table class="op-states-table">
          <thead><tr><th>State</th><th>Variant value</th></tr></thead>
          <tbody>
            <tr v-for="row in states" :key="row.state">
              <td>{{ row.label }}</td>
              <td>
                <select :value="row.value ?? ''" :aria-label="`${row.label} value`" :disabled="!editable" @change="(e: Event) => mapState(row, (e.target as HTMLSelectElement).value)">
                  <option value="">Unmapped</option>
                  <option v-for="v in behaviour.behaviour.value.states.options.find((o) => o.id === behaviour.behaviour.value?.states.propertyId)?.values ?? []" :key="v" :value="v">{{ v }}</option>
                </select>
              </td>
            </tr>
          </tbody>
        </table>
        <button type="button" class="op-icon-btn" :disabled="!editable" @click="behaviour.remove()">Remove behaviour</button>
      </div>
    </section>

    <div v-if="note" ref="noteEl" class="op-prop-error" role="alert">{{ note }}</div>
  </div>
</template>
