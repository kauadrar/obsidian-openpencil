<script setup lang="ts">
// The Design panel's Shape counts (spec 45, SEL-9): a polygon's or star's Count, and a star's Ratio.
// Shown only when a polygon or star is selected. Count is refused outside 3–60 and writes nothing.
import { computed } from 'vue'
import { useEditor } from '@open-pencil/vue'
import { useNodeProps } from '@open-pencil/vue/controls/node-props'
import CheckedField from './CheckedField.vue'
import {
  innerRadiusToStarRatio,
  parsePointCount,
  parseStarRatio,
  starRatioToInnerRadius,
} from './design-extras'

const editor = useEditor()
const { nodes, merged } = useNodeProps()

const shapes = computed(() => nodes.value.filter((n) => n.type === 'POLYGON' || n.type === 'STAR'))
const stars = computed(() => nodes.value.filter((n) => n.type === 'STAR'))
const readOnly = computed(() => Boolean((editor.state as { readOnly?: boolean }).readOnly))
const disabled = computed(() => readOnly.value || nodes.value.some((n) => n.locked))

// One value when every selected shape shares it, otherwise Mixed.
const count = computed<number | symbol>(() => {
  const values = shapes.value.map((n) => n.pointCount)
  return values.length > 0 && values.every((v) => v === values[0]) ? values[0] : Symbol('mixed')
})
const ratio = computed<number | symbol>(() => {
  const value = merged('starInnerRadius')
  return typeof value === 'number' ? innerRadiusToStarRatio(value) : value
})

function updateEach(nodesToChange: typeof shapes.value, patch: Record<string, number>, label: string) {
  editor.undo.runBatch(label, () => {
    for (const n of nodesToChange) editor.updateNodeWithUndo(n.id, patch, label)
  })
}
</script>

<template>
  <section v-if="shapes.length > 0" class="op-prop">
    <div class="op-prop-head">Shape</div>
    <div class="op-grid2">
      <CheckedField
        label="⬠"
        title="Count"
        :value="count"
        :parse="parsePointCount"
        :disabled="disabled"
        @commit="(v: number) => updateEach(shapes, { pointCount: v }, 'Change point count')"
      />
      <CheckedField
        v-if="stars.length > 0"
        label="✦"
        title="Ratio"
        suffix="%"
        :value="ratio"
        :parse="parseStarRatio"
        :disabled="disabled"
        @commit="(v: number) => updateEach(stars, { starInnerRadius: starRatioToInnerRadius(v) }, 'Change star ratio')"
      />
    </div>
  </section>
</template>
