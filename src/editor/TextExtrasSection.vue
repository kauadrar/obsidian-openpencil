<script setup lang="ts">
// The Design panel's text controls beyond the basics (spec 45, SEL-10): font variation axes, optical size,
// text direction, truncation, lists and paragraph spacing, and the OpenType features. Shown for text only.
import { computed } from 'vue'
import { useTypography } from '@open-pencil/vue/controls/typography'
import CheckedField from './CheckedField.vue'
import {
  OPENTYPE_FEATURES,
  opticalSizeAutoFor,
  opticalSizeChoiceOf,
  parseMaxLines,
  TEXT_DIRECTIONS,
  type OpticalSizeChoice,
} from './design-extras'
import { NumField } from './fields'

const {
  editor,
  nodes,
  merged,
  axes,
  opticalSizeAuto,
  setAxis,
  setOpticalSizeAuto,
  setDirection,
  setTruncation,
  setListType,
  setHangingList,
  setParagraphSpacing,
  paragraphSpacing,
  listType,
  fontFeature,
  setFontFeature,
} = useTypography()

const texts = computed(() => nodes.value.filter((n) => n.type === 'TEXT'))
const disabled = computed(() => Boolean((editor.state as { readOnly?: boolean }).readOnly) || texts.value.some((n) => n.locked))
const hasOpticalSize = computed(() => axes.value.some((axis) => axis.tag === 'opsz'))
const opticalChoice = computed(() => opticalSizeChoiceOf(opticalSizeAuto.value))
const truncation = computed(() => merged('textTruncation'))
const maxLines = computed(() => merged('maxLines') as number | symbol)
const hanging = computed(() => merged('hangingList'))

const LIST_CHOICES = [
  { value: 'NONE', label: 'No list' },
  { value: 'UNORDERED', label: 'Bulleted' },
  { value: 'ORDERED', label: 'Numbered' },
] as const

function setOptical(choice: string) {
  setOpticalSizeAuto(opticalSizeAutoFor(choice as OpticalSizeChoice))
}

function setMaxLines(lines: number) {
  editor.undo.runBatch('Change maximum lines', () => {
    for (const n of texts.value) editor.updateNodeWithUndo(n.id, { maxLines: lines }, 'Change maximum lines')
  })
}

</script>

<template>
  <section v-if="texts.length > 0" class="op-prop">
    <div class="op-prop-head">Text details</div>

    <template v-if="axes.length > 0">
      <div class="op-grid2">
        <NumField
          v-for="axis in axes"
          :key="axis.tag"
          :label="axis.tag"
          :title="`${axis.name} (${axis.min}–${axis.max})`"
          :min="axis.min"
          :max="axis.max"
          :digits="0"
          :disabled="disabled"
          :value="axis.value"
          @commit="(v: number) => setAxis(axis.tag, v)"
        />
      </div>
      <div v-if="hasOpticalSize" class="op-field-row" style="margin-top: 4px">
        <label class="op-field" title="Optical size">
          <span class="op-field-label">Optical size</span>
          <select
            :value="opticalChoice ?? ''"
            :disabled="disabled"
            aria-label="Optical size"
            @change="(e: Event) => setOptical((e.target as HTMLSelectElement).value)"
          >
            <option v-if="opticalChoice === null" value="" disabled>Mixed</option>
            <option value="AUTO">Auto</option>
            <option value="FIXED">Fixed</option>
          </select>
        </label>
      </div>
    </template>

    <!-- One column, not two: a half-width cell leaves a select 35px once its label has taken the rest. -->
    <div class="op-field-row" style="margin-top: 4px">
      <label class="op-field" title="Text direction">
        <span class="op-field-label">Direction</span>
        <select
          :value="typeof merged('textDirection') === 'string' ? (merged('textDirection') as string) : ''"
          :disabled="disabled"
          aria-label="Text direction"
          @change="(e: Event) => setDirection((e.target as HTMLSelectElement).value as 'AUTO' | 'LTR' | 'RTL')"
        >
          <option v-if="typeof merged('textDirection') !== 'string'" value="" disabled>Mixed</option>
          <option v-for="d in TEXT_DIRECTIONS" :key="d.value" :value="d.value">{{ d.label }}</option>
        </select>
      </label>
    </div>
    <!-- Full width: in a half-width grid cell the "Truncate" label left the select 35px, so "Disabled" was cut
         to "Disab". The same reason the Optical size field has a row of its own. -->
    <div class="op-field-row" style="margin-top: 4px">
      <label class="op-field" title="Truncation">
        <span class="op-field-label">Truncate</span>
        <select
          :value="typeof truncation === 'string' ? truncation : ''"
          :disabled="disabled"
          aria-label="Truncation"
          @change="(e: Event) => setTruncation((e.target as HTMLSelectElement).value as 'DISABLED' | 'ENDING')"
        >
          <option v-if="typeof truncation !== 'string'" value="" disabled>Mixed</option>
          <option value="DISABLED">Disabled</option>
          <option value="ENDING">Ending ellipsis</option>
        </select>
      </label>
    </div>
    <div v-if="truncation === 'ENDING'" class="op-grid2" style="margin-top: 4px">
      <CheckedField
        label="⋯"
        title="Maximum lines"
        :value="maxLines"
        :parse="parseMaxLines"
        :disabled="disabled"
        @commit="setMaxLines"
      />
    </div>

    <div class="op-grid2" style="margin-top: 4px">
      <label class="op-field" title="List">
        <span class="op-field-label">List</span>
        <select
          :value="listType ?? ''"
          :disabled="disabled"
          aria-label="List"
          @change="(e: Event) => setListType((e.target as HTMLSelectElement).value as 'NONE' | 'UNORDERED' | 'ORDERED')"
        >
          <option v-if="listType === null" value="" disabled>Mixed</option>
          <option v-for="c in LIST_CHOICES" :key="c.value" :value="c.value">{{ c.label }}</option>
        </select>
      </label>
      <label class="op-check-row">
        <input
          type="checkbox"
          :checked="hanging === true"
          :disabled="disabled"
          @change="(e: Event) => setHangingList((e.target as HTMLInputElement).checked)"
        />
        Hanging lists
      </label>
    </div>

    <div class="op-grid2" style="margin-top: 4px">
      <NumField
        label="≡"
        title="List spacing"
        :min="0"
        :disabled="disabled"
        :value="paragraphSpacing('listSpacing')"
        @commit="(v: number) => setParagraphSpacing('listSpacing', v)"
      />
      <NumField
        label="¶↕"
        title="Paragraph spacing"
        :min="0"
        :disabled="disabled"
        :value="paragraphSpacing('paragraphSpacing')"
        @commit="(v: number) => setParagraphSpacing('paragraphSpacing', v)"
      />
      <NumField
        label="¶→"
        title="Paragraph indent"
        :min="0"
        :disabled="disabled"
        :value="paragraphSpacing('paragraphIndent')"
        @commit="(v: number) => setParagraphSpacing('paragraphIndent', v)"
      />
    </div>

    <div class="op-prop-head" style="margin-top: 8px">OpenType</div>
    <label v-for="f in OPENTYPE_FEATURES" :key="f.tag" class="op-check-row">
      <input
        type="checkbox"
        :checked="fontFeature(f.tag) === true"
        :disabled="disabled"
        @change="(e: Event) => setFontFeature(f.tag, (e.target as HTMLInputElement).checked)"
      />
      {{ f.label }}
      <span v-if="typeof fontFeature(f.tag) !== 'boolean'" class="op-prop-note">Mixed</span>
    </label>
  </section>
</template>
