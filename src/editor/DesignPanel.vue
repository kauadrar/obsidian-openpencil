<script setup lang="ts">
// The right-hand Design panel, after OpenPencil's: page settings with nothing selected; position,
// appearance, typography, fill and stroke for a selection. Edits go through @open-pencil/vue's
// controls, so they are undoable and follow multi-selection ("Mixed") like the app's panel.
import { computed, inject, ref, watch } from 'vue'
import type { BlendMode, Fill, MaskType, Stroke } from '@open-pencil/scene-graph'
import { clearNodeFillOkHCL, clearNodeStrokeOkHCL, getFillOkHCL, getStrokeOkHCL } from '@open-pencil/scene-graph/color'
import type { Color } from '@open-pencil/scene-graph/primitives'
import { PAGE_DEFAULT_BACKGROUNDS } from '@open-pencil/core/constants'
import { setPageBackgrounds } from '@open-pencil/core/figma-api'
import { useEditor } from '@open-pencil/vue'
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from 'reka-ui'
import { PositionControlsRoot } from '@open-pencil/vue/primitives/PositionControls'
import { ConstraintsControlRoot } from '@open-pencil/vue/primitives/ConstraintsControl'
import type { ConstraintType } from '@open-pencil/scene-graph'
import { useFontPicker } from '@open-pencil/vue/primitives/FontPicker'
import type { FontFamilyOption } from '@open-pencil/core/text'
import { hostFontCatalog, hostFontFamilies, onHostFontsChange } from '../host-fonts'
import { fontSourceBadge } from './font-badges'
import { TypographyControlsRoot } from '@open-pencil/vue/primitives/TypographyControls'
import { useNodeProps } from '@open-pencil/vue/controls/node-props'
import { useEditorPropertyList } from '@open-pencil/vue/controls/property-list'
import { useFillControls } from '@open-pencil/vue/controls/fill'
import { useSelectionColors } from '@open-pencil/vue/controls/selection-colors'
import { useStrokeControls } from '@open-pencil/vue/controls/stroke'
import { useOkHCL } from '@open-pencil/vue/controls/okhcl'
import type { OkHCLControls } from '@open-pencil/vue/controls/color-model'
import { useEditorCommands } from '@open-pencil/vue/editor/commands'
import { AUTO_ARRANGE_GROUPS, type MenuEntry } from '@open-pencil/vue/editor/menu-model'
import { ColorField, NumField } from './fields'
import FillField from './FillField.vue'
import BindableValueRow from './BindableValueRow.vue'
import PageVariables from './PageVariables.vue'
import ComponentProperties from './ComponentProperties.vue'
import ComponentAuthoring from './ComponentAuthoring.vue'
import SharedStylePicker from './SharedStylePicker.vue'
import { fillBlendMode, selectionColorRows, withFillBlend } from './paint-rules'
import FramePresetSelect from './FramePresetSelect.vue'
import FramePresetsPanel from './FramePresetsPanel.vue'
import { readIcon } from '@open-pencil/scene-graph/icons'
import InstanceProperties from './InstanceProperties.vue'
import AutoLayoutSection from './AutoLayoutSection.vue'
import LayoutGuidesSection from './LayoutGuidesSection.vue'
import IconSection from './IconSection.vue'
import EffectsSection from './EffectsSection.vue'
import ExportSection from './ExportSection.vue'
import ShapeSection from './ShapeSection.vue'
import TextExtrasSection from './TextExtrasSection.vue'
import { cornerSmoothingToStored, showSmoothingRow } from './design-extras'
import { OPEN_PRESENT, SHOW_CONTEXT_MENU, TOGGLE_PREVIEW, toContextEntries } from './context'
import PrototypePanel from './prototype/PrototypePanel.vue'
import { useMask } from '@open-pencil/vue/controls/mask'
import { useSelectionCapabilities } from '@open-pencil/vue/editor/selection-capabilities'
import { EYE_ICON, EYE_OFF_ICON, LAYER_ICONS, MASK_ICON } from './icons'

const editor = useEditor()
const togglePreview = inject(TOGGLE_PREVIEW, null)
const openPresent = inject(OPEN_PRESENT, null)
const panelTab = ref<'design' | 'prototype'>('design')
const { node, nodes, isMulti, merged, updateAllWithUndo } = useNodeProps()
const fills = useEditorPropertyList('fills')
const strokes = useEditorPropertyList('strokes')
const { defaultFill } = useFillControls()
const strokeControls = useStrokeControls()
const selectionColors = useSelectionColors()
const showAllColors = ref(false)
const selectionColorView = computed(() => selectionColorRows(selectionColors.colors.value, showAllColors.value))
const okhcl = useOkHCL()
const { menuItem } = useEditorCommands()
const showContextMenu = inject(SHOW_CONTEXT_MENU, null)

const hasSelection = computed(() => nodes.value.length > 0)
const isText = computed(() => nodes.value.length > 0 && nodes.value.some((n) => n.type === 'TEXT'))

/** Fonts shipped with the plugin. */
const BUNDLED_FONTS: FontFamilyOption[] = [{ family: 'Inter', source: 'bundled' }]

/**
 * Why the picker offers no system fonts, when it cannot: the catalog's note, shown under the list (spec 49). The
 * plugin reads the fonts in the background, so this is a ref that fills in when they arrive.
 */
const systemFontsNote = ref(hostFontCatalog().note)
onHostFontsChange(() => {
  systemFontsNote.value = hostFontCatalog().note
})

/**
 * The families the picker offers: the bundled Inter, then the fonts installed on this computer (spec 49). The SDK
 * reads the same catalog, so a family chosen here also renders and exports. The list is read on every open, so the
 * background listing shows up without reopening the design.
 */
const localFontAccess = {
  state: () => 'granted' as const,
  load: async (): Promise<FontFamilyOption[]> => listFontFamilies(),
}

/** The families the picker offers: bundled Inter first, then every family installed on this computer, once. */
async function listFontFamilies(): Promise<FontFamilyOption[]> {
  const result: FontFamilyOption[] = [...BUNDLED_FONTS]
  const seen = new Set(result.map((f) => f.family))
  for (const { family } of hostFontFamilies()) {
    if (seen.has(family)) continue
    seen.add(family)
    result.push({ family, source: 'local' })
  }
  return result
}

const TYPE_NAMES: Record<string, string> = {
  FRAME: 'Frame', GROUP: 'Group', SECTION: 'Section', COMPONENT: 'Component', COMPONENT_SET: 'Component set',
  INSTANCE: 'Instance', RECTANGLE: 'Rectangle', ROUNDED_RECTANGLE: 'Rectangle', ELLIPSE: 'Ellipse',
  LINE: 'Line', POLYGON: 'Polygon', STAR: 'Star', TEXT: 'Text', VECTOR: 'Vector',
  BOOLEAN_OPERATION: 'Boolean', IMAGE: 'Image',
}
const heading = computed(() => {
  if (isMulti.value) return `${nodes.value.length} selected`
  const n = node.value
  return n ? (TYPE_NAMES[n.type] ?? n.type) : ''
})
const headingIcon = computed(() => {
  if (!node.value || isMulti.value) return undefined
  if (node.value.isMask) return MASK_ICON
  return LAYER_ICONS[node.value.type]
})

const mask = useMask()
const caps = useSelectionCapabilities()
const layerName = ref('')
watch(
  () => node.value?.name ?? '',
  (v) => (layerName.value = v),
  { immediate: true },
)
function commitLayerName() {
  const n = node.value
  const trimmed = layerName.value.trim()
  if (!n || !trimmed || trimmed === n.name) {
    layerName.value = n?.name ?? ''
    return
  }
  editor.updateNodeWithUndo(n.id, { name: trimmed }, 'Rename layer')
}

function openLayerTypeMenu(event: MouseEvent) {
  const n = node.value
  if (!n) return
  const isTopLevel = n.parentId === editor.state.currentPageId
  const canGroup = n.type !== 'SECTION' && n.childIds.length > 0
  openMenuAtButton(
    [
      {
        label: n.type === 'SECTION' ? '✓ Section' : 'Section',
        disabled: !isTopLevel,
        action: () => {
          if (n.type !== 'SECTION') editor.wrapInSection([n])
        },
      },
      {
        label: n.type === 'FRAME' ? '✓ Frame' : 'Frame',
        action: () => {
          if (n.type !== 'FRAME') editor.frameSelection()
        },
      },
      {
        label: n.type === 'GROUP' ? '✓ Group' : 'Group',
        disabled: !canGroup,
        action: () => {
          if (n.type !== 'GROUP') editor.groupSelected()
        },
      },
    ],
    event,
  )
}

function openMenuAtButton(entries: MenuEntry[], event: MouseEvent) {
  if (!showContextMenu) return
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  showContextMenu(toContextEntries(entries), { x: rect.left, y: rect.bottom })
}

function openBooleanMenu(event: MouseEvent) {
  openMenuAtButton(
    [
      menuItem('selection.booleanUnion'),
      menuItem('selection.booleanSubtract'),
      menuItem('selection.booleanIntersect'),
      menuItem('selection.booleanExclude'),
      { separator: true },
      menuItem('selection.flatten'),
    ],
    event,
  )
}

function openArrangeMenu(event: MouseEvent) {
  const autoArrangeSub: MenuEntry[] = AUTO_ARRANGE_GROUPS.flatMap((group, i) => [
    ...(i > 0 ? [{ separator: true } as const] : []),
    ...group.map((id) => menuItem(id)),
  ])
  openMenuAtButton(
    [
      menuItem('selection.tidyUp'),
      menuItem('selection.distributeVertical'),
      menuItem('selection.distributeHorizontal'),
      { separator: true },
      menuItem('selection.packHorizontal'),
      menuItem('selection.packVertical'),
      { separator: true },
      { label: 'Auto arrange', sub: autoArrangeSub },
    ],
    event,
  )
}

const num = (v: unknown): number | symbol => (typeof v === 'number' ? v : typeof v === 'symbol' ? v : 0)

/** Previews then commits a numeric property, as dragging a field in the app does. */
function setProp(
  a: { updateProp: (k: never, v: never) => void; commitProp: (k: never, v: never, p: never) => void },
  key: string,
  value: number,
  previous: number,
) {
  a.updateProp(key as never, value as never)
  a.commitProp(key as never, value as never, previous as never)
}

// ---- Page (nothing selected)
const page = computed(() => {
  void editor.state.sceneVersion
  return editor.graph.getNode(editor.state.currentPageId) ?? null
})
// The preset select is for one frame that is not an icon (an icon is a glyph, not an artboard).
const presetFrame = computed(() => {
  const n = node.value
  return !isMulti.value && n && n.type === 'FRAME' && !readIcon(n) ? n : null
})

// Variable bindings apply to one layer at a time; with several selected the fields stay plain.
const bindNodeId = computed(() => (!isMulti.value && node.value ? node.value.id : null))
const pageColor = computed<Color>(() => ({ ...editor.state.pageColor, a: 1 }))
function setPageColor(color: Color, opacity = editor.state.pageColor.a) {
  const target = page.value
  if (!target) return
  editor.recordEdit({ label: 'Change page color' }, () =>
    setPageBackgrounds(editor.graph, target, [
      { type: 'SOLID', color: { ...color, a: 1 }, opacity, visible: true, blendMode: 'NORMAL' },
    ]),
  )
}
const pageIsDefault = computed(() =>
  (['dark', 'light'] as const).some((t) => {
    const d = PAGE_DEFAULT_BACKGROUNDS[t]
    const c = editor.state.pageColor
    return Math.abs(d.r - c.r) + Math.abs(d.g - c.g) + Math.abs(d.b - c.b) < 0.01
  }),
)

// ---- Appearance
const FILL_BLEND_CHOICES = computed(() => BLEND_MODES.filter((m) => !m.containerOnly))
const BLEND_MODES: { value: BlendMode; label: string; containerOnly?: boolean }[] = [
  { value: 'PASS_THROUGH', label: 'Pass through', containerOnly: true },
  { value: 'NORMAL', label: 'Normal' },
  { value: 'DARKEN', label: 'Darken' },
  { value: 'MULTIPLY', label: 'Multiply' },
  { value: 'LINEAR_BURN', label: 'Plus darker' },
  { value: 'COLOR_BURN', label: 'Color burn' },
  { value: 'LIGHTEN', label: 'Lighten' },
  { value: 'SCREEN', label: 'Screen' },
  { value: 'LINEAR_DODGE', label: 'Plus lighter' },
  { value: 'COLOR_DODGE', label: 'Color dodge' },
  { value: 'OVERLAY', label: 'Overlay' },
  { value: 'SOFT_LIGHT', label: 'Soft light' },
  { value: 'HARD_LIGHT', label: 'Hard light' },
  { value: 'DIFFERENCE', label: 'Difference' },
  { value: 'EXCLUSION', label: 'Exclusion' },
  { value: 'HUE', label: 'Hue' },
  { value: 'SATURATION', label: 'Saturation' },
  { value: 'COLOR', label: 'Color' },
  { value: 'LUMINOSITY', label: 'Luminosity' },
]
// PASS_THROUGH is the SDK's default blendMode for every node, not only containers, so the select must be able to
// show it on a rectangle too. Otherwise the layer's real value has no matching option and the select reads blank.
const blendModeOptions = computed(() => BLEND_MODES)
const blendMode = computed(() => merged('blendMode'))
const opacity = computed(() => num(merged('opacity')))
const radius = computed(() => num(merged('cornerRadius')))
const independentCorners = computed(() => {
  void editor.state.sceneVersion
  return nodes.value.some((n) => n.independentCorners)
})
const topLeftRadius = computed(() => num(merged('topLeftRadius')))
const topRightRadius = computed(() => num(merged('topRightRadius')))
const bottomLeftRadius = computed(() => num(merged('bottomLeftRadius')))
const bottomRightRadius = computed(() => num(merged('bottomRightRadius')))
const hasRadius = computed(() =>
  nodes.value.some((n) => ['RECTANGLE', 'ROUNDED_RECTANGLE', 'FRAME', 'COMPONENT', 'INSTANCE', 'IMAGE'].includes(n.type)),
)
const maxCornerRadius = computed(() => {
  const n = node.value
  return n ? Math.max(0, Math.floor(Math.min(n.width, n.height) / 2)) : Infinity
})
function clampRadius(v: number): number {
  return Math.min(maxCornerRadius.value, Math.max(0, v))
}
// Corner smoothing (spec 45): a 0–100 % row under the corner radii. It shows once revealed, or while set above 0.
const smoothingRevealed = ref(false)
const smoothingPercent = computed(() => {
  const v = merged('cornerSmoothing')
  return typeof v === 'number' ? Math.round(Math.min(1, Math.max(0, v)) * 100) : v
})
const showSmoothing = computed(() => hasRadius.value && showSmoothingRow(smoothingRevealed.value, smoothingPercent.value))
function toggleIndependentCorners() {
  const next = !independentCorners.value
  editor.undo.runBatch('Toggle independent corners', () => {
    for (const n of nodes.value) {
      if (next) {
        const r = clampRadius(n.cornerRadius)
        editor.updateNodeWithUndo(
          n.id,
          { independentCorners: true, topLeftRadius: r, topRightRadius: r, bottomLeftRadius: r, bottomRightRadius: r },
          'Toggle independent corners',
        )
      } else {
        editor.updateNodeWithUndo(n.id, { independentCorners: false }, 'Toggle independent corners')
      }
    }
  })
}

// ---- Stroke
const strokeWeight = computed(() => num(merged('strokeWeight')))
const strokeAlign = computed(() => strokeControls.currentAlign())
const hasStrokeSides = computed(() =>
  nodes.value.length > 0 &&
  nodes.value.every((n) => ['RECTANGLE', 'ROUNDED_RECTANGLE', 'FRAME', 'COMPONENT', 'INSTANCE'].includes(n.type)),
)
const strokeSidesCustom = computed(() => {
  void editor.state.sceneVersion
  return nodes.value.some((n) => n.independentStrokeWeights)
})
const strokeDash = computed(() => {
  void editor.state.sceneVersion
  const s = strokes.items.value[0]
  return s ? strokeControls.dashState(s) : { on: false, dash: 6, gap: 6 }
})
function toggleStrokeSides() {
  strokeControls.selectSide(strokeSidesCustom.value ? 'ALL' : 'CUSTOM')
}

// ---- Fill/stroke rows
const addFill = () => fills.actions.add(structuredClone(defaultFill) as Fill)
const addStroke = () => strokes.actions.add(structuredClone(strokeControls.defaultStroke) as Stroke)
function fillOkHCL(i: number): OkHCLControls | null {
  const n = node.value
  if (!n || isMulti.value) return null
  const info = okhcl.getFillPreviewInfo(n, i)
  return {
    fieldFormat: okhcl.getFieldFormat(n, i, 'fill'),
    fieldOptions: okhcl.fieldOptions,
    okhcl: okhcl.getFillOkHCLColor(n, i),
    previewColorSpace: info.previewColorSpace,
    clipped: info.clipped,
    setFieldFormat: (fmt) => okhcl.setFillFieldFormat(n, i, fmt),
    updateOkHCL: (patch) => okhcl.updateFillOkHCL(n, i, patch),
  }
}
function strokeOkHCL(i: number): OkHCLControls | null {
  const n = node.value
  if (!n || isMulti.value) return null
  const info = okhcl.getStrokePreviewInfo(n, i)
  return {
    fieldFormat: okhcl.getFieldFormat(n, i, 'stroke'),
    fieldOptions: okhcl.fieldOptions,
    okhcl: okhcl.getStrokeOkHCLColor(n, i),
    previewColorSpace: info.previewColorSpace,
    clipped: info.clipped,
    setFieldFormat: (fmt) => okhcl.setStrokeFieldFormat(n, i, fmt),
    updateOkHCL: (patch) => okhcl.updateStrokeOkHCL(n, i, patch),
  }
}
function setFillColor(i: number, c: Color) {
  fills.actions.patch(i, { color: c })
  const n = node.value
  if (n && !isMulti.value && getFillOkHCL(n, i)) {
    editor.updateNodeWithUndo(n.id, clearNodeFillOkHCL(n, i), 'Change fill')
  }
}
function setStrokeColor(i: number, c: Color) {
  strokes.actions.patch(i, { color: c })
  const n = node.value
  if (n && !isMulti.value && getStrokeOkHCL(n, i)) {
    editor.updateNodeWithUndo(n.id, clearNodeStrokeOkHCL(n, i), 'Change stroke')
  }
}
function fillLabel(f: Fill) {
  if (f.type === 'SOLID') return null
  if (f.type.startsWith('GRADIENT')) return f.type.replace('GRADIENT_', '').toLowerCase() + ' gradient'
  return f.type.toLowerCase()
}

// ---- Typography
const fontFamily = ref('')

const {
  searchTerm: fontSearch,
  open: fontPickerOpen,
  filtered: filteredFonts,
  select: selectFontFamily,
} = useFontPicker({
  modelValue: fontFamily,
  listFamilies: listFontFamilies,
  localFontAccess,
})
watch(
  () => (isText.value ? merged('fontFamily') : ''),
  (v) => (fontFamily.value = typeof v === 'string' ? v : ''),
  { immediate: true },
)
const lengthValue = (v: unknown) =>
  v && typeof v === 'object' && 'value' in v ? (v as { value: number }).value : typeof v === 'symbol' ? v : 0
/** A TextLength keeps the unit it has: percent stays percent, pixels stay pixels. */
const lengthUnit = (v: unknown): 'PIXELS' | 'PERCENT' =>
  v && typeof v === 'object' && (v as { unit?: string }).unit === 'PERCENT' ? 'PERCENT' : 'PIXELS'
</script>

<template>
  <aside class="op-design">
    <div class="op-design-tabs">
      <div class="op-design-tab-group">
        <button type="button" class="op-design-tab" :class="{ 'is-active': panelTab === 'design' }" @click="panelTab = 'design'">Design</button>
        <button type="button" class="op-design-tab" :class="{ 'is-active': panelTab === 'prototype' }" @click="panelTab = 'prototype'">Prototype</button>
      </div>
      <div class="op-design-header-actions">
        <button
          v-if="togglePreview"
          type="button"
          class="op-preview-btn"
          title="Preview (⌥⌘↵)"
          aria-label="Preview"
          @click="togglePreview()"
        ><svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" aria-hidden="true"><path d="M3 2l7 4-7 4V2z" /></svg><span>Preview</span></button>
        <button
          v-if="openPresent"
          type="button"
          class="op-preview-btn"
          title="Present (⇧⌘↵)"
          aria-label="Present"
          @click="openPresent()"
        ><svg width="10" height="10" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><path d="M3 1.75l7.25 4.25L3 10.25V1.75z" /></svg><span>Present</span></button>
      </div>
    </div>
    <PrototypePanel v-if="panelTab === 'prototype'" />
    <template v-else>

    <!-- Frame tool with nothing drawn yet: the preset list only -->
    <FramePresetsPanel v-if="!hasSelection && editor.state.activeTool === 'FRAME'" />
    <!-- Nothing selected: the page -->
    <template v-else-if="!hasSelection">
      <section class="op-prop">
        <div class="op-prop-head">Page</div>
        <ColorField
          :color="pageColor"
          :opacity="editor.state.pageColor.a"
          @color="(c: Color) => setPageColor(c)"
          @opacity="(o: number) => setPageColor(pageColor, o)"
        />
        <button v-if="!pageIsDefault" class="op-link" @click="setPageColor({ ...PAGE_DEFAULT_BACKGROUNDS[editor.state.theme ?? 'light'] })">
          Reset to default
        </button>
      </section>
      <section class="op-prop">
        <div class="op-prop-head">Document</div>
        <div class="op-prop-note">{{ editor.graph.getPages().length }} page(s) · {{ page?.childIds.length ?? 0 }} top-level layer(s) on this page</div>
      </section>
      <PageVariables />
      <ExportSection />
    </template>

    <!-- A selection -->
    <template v-else>
      <section class="op-prop op-prop-title">
        <template v-if="!isMulti && node">
          <button
            v-if="node.type === 'FRAME' || node.type === 'GROUP' || node.type === 'SECTION'"
            type="button"
            class="op-icon-btn op-layer-type-btn"
            title="Layer type"
            @click="openLayerTypeMenu"
          >
            <svg v-if="headingIcon" class="op-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" v-html="headingIcon" />
          </button>
          <svg v-else-if="headingIcon" class="op-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" v-html="headingIcon" />
          <input
            v-model="layerName"
            class="op-title-name"
            aria-label="Layer name"
            spellcheck="false"
            @keydown.stop="(e: KeyboardEvent) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()"
            @change="commitLayerName"
          />
          <div class="op-title-actions">
            <button v-if="caps.canCreateComponent.value" type="button" class="op-icon-btn" title="Create component" @click="editor.createComponentFromSelection()">◆</button>
            <button v-if="caps.canGoToMainComponent.value" type="button" class="op-icon-btn" title="Go to main component" @click="editor.goToMainComponent()">↗</button>
            <button v-if="caps.canDetachInstance.value" type="button" class="op-icon-btn" title="Detach instance" @click="editor.detachInstance()">⛓‍💥</button>
            <button
              v-if="caps.canToggleMask.value"
              type="button"
              class="op-icon-btn"
              :class="{ 'is-active': node.isMask }"
              title="Use as mask"
              @click="editor.updateNodeWithUndo(node.id, { isMask: !node.isMask }, 'Toggle mask')"
            >
              <svg class="op-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" v-html="MASK_ICON" />
            </button>
          </div>
        </template>
        <template v-else>
          <span>{{ heading }}</span>
          <div class="op-title-actions">
            <button v-if="caps.canCreateComponent.value" type="button" class="op-icon-btn" title="Create component" @click="editor.createComponentFromSelection()">◆</button>
            <button v-if="caps.canBooleanOperation.value" type="button" class="op-icon-btn op-title-action" title="Boolean operations" @click="openBooleanMenu">
              <svg class="op-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25">
                <rect x="2.5" y="2.5" width="7" height="7" rx="1" /><rect x="6.5" y="6.5" width="7" height="7" rx="1" />
              </svg>
            </button>
          </div>
        </template>
      </section>

      <FramePresetSelect v-if="presetFrame" :frame="presetFrame" />
      <section v-if="mask.active.value" class="op-prop op-mask-section">
        <div class="op-prop-head">Mask</div>
        <label class="op-field op-field-wide">
          <span>Mask type</span>
          <select
            aria-label="Mask type"
            :value="mask.maskType.value"
            @change="(e: Event) => mask.setMaskType((e.target as HTMLSelectElement).value as MaskType)"
          >
            <option value="ALPHA">Alpha</option>
            <option value="VECTOR">Vector</option>
            <option value="LUMINANCE">Luminance</option>
          </select>
        </label>
      </section>

      <PositionControlsRoot v-slot="pos">
        <section class="op-prop">
          <div class="op-prop-head">
            Position
            <button v-if="isMulti" class="op-icon-btn" title="Arrange" @click="openArrangeMenu">⋯</button>
          </div>
          <div class="op-align-row">
            <button v-for="a in (['min', 'center', 'max'] as const)" :key="'h' + a" class="op-icon-btn" :title="`Align ${a === 'min' ? 'left' : a === 'max' ? 'right' : 'horizontal centers'}`" @click="pos.actions.align('horizontal', a)">
              <svg class="op-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round">
                <path :d="a === 'min' ? 'M2.5 2v12' : a === 'max' ? 'M13.5 2v12' : 'M8 2v12'" />
                <rect :x="a === 'min' ? 4.5 : a === 'max' ? 5.5 : 4" y="4" :width="a === 'center' ? 8 : 6" height="3" rx=".5" />
                <rect :x="a === 'min' ? 4.5 : a === 'max' ? 3.5 : 5" y="9" :width="a === 'center' ? 6 : 8" height="3" rx=".5" />
              </svg>
            </button>
            <span class="op-sep" />
            <button v-for="a in (['min', 'center', 'max'] as const)" :key="'v' + a" class="op-icon-btn" :title="`Align ${a === 'min' ? 'top' : a === 'max' ? 'bottom' : 'vertical centers'}`" @click="pos.actions.align('vertical', a)">
              <svg class="op-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round">
                <path :d="a === 'min' ? 'M2 2.5h12' : a === 'max' ? 'M2 13.5h12' : 'M2 8h12'" />
                <rect x="4" :y="a === 'min' ? 4.5 : a === 'max' ? 5.5 : 4" width="3" :height="a === 'center' ? 8 : 6" rx=".5" />
                <rect x="9" :y="a === 'min' ? 4.5 : a === 'max' ? 3.5 : 5" width="3" :height="a === 'center' ? 6 : 8" rx=".5" />
              </svg>
            </button>
          </div>
          <div class="op-grid2">
            <template v-if="!pos.inAutoLayout || pos.ignoresAutoLayout">
              <NumField label="X" :value="pos.xValue" @commit="(v: number, p: number) => setProp(pos.actions, 'x', v, p)" />
              <NumField label="Y" :value="pos.yValue" @commit="(v: number, p: number) => setProp(pos.actions, 'y', v, p)" />
            </template>
            <NumField v-if="pos.rotates" label="↻" title="Rotation" suffix="°" :value="pos.rotationValue" @commit="(v: number) => setProp(pos.actions, 'rotation', v, pos.rotationValue as number)" />
          </div>
          <div class="op-transform-row">
            <button class="op-icon-btn" title="Flip horizontal (Shift+H)" @click="pos.actions.flip('horizontal')">⇄</button>
            <button class="op-icon-btn" title="Flip vertical (Shift+V)" @click="pos.actions.flip('vertical')">⇅</button>
            <button v-if="pos.rotates" class="op-icon-btn" title="Rotate 90°" @click="pos.actions.rotate(90)">↻90°</button>
            <button
              v-if="pos.inAutoLayout"
              class="op-icon-btn op-ignore-layout"
              :class="{ 'is-on': pos.ignoresAutoLayout }"
              title="Ignore auto layout"
              @click="pos.actions.toggleIgnoreAutoLayout()"
            >
              Ignore auto layout
            </button>
          </div>
        </section>
      </PositionControlsRoot>

      <ConstraintsControlRoot v-slot="con">
        <section v-if="con.active" class="op-prop op-constraints-section">
          <div class="op-prop-head">Constraints</div>
          <div class="op-constraints-row">
            <div class="op-constraints-diagram" title="Click pin to set, Shift+click to add">
              <div class="op-constraints-inner">
                <div
                  role="button"
                  tabindex="0"
                  class="op-pin op-pin-h-center"
                  :class="{ 'is-active': con.horizontal === 'CENTER' }"
                  title="Horizontal center"
                  @click="con.actions.setCenter('horizontal')"
                />
                <div
                  role="button"
                  tabindex="0"
                  class="op-pin op-pin-v-center"
                  :class="{ 'is-active': con.vertical === 'CENTER' }"
                  title="Vertical center"
                  @click="con.actions.setCenter('vertical')"
                />
              </div>
              <div
                role="button"
                tabindex="0"
                class="op-pin op-pin-left"
                :class="{ 'is-active': con.horizontal === 'MIN' || con.horizontal === 'STRETCH' }"
                title="Left"
                @click="(e: MouseEvent) => con.actions.togglePin('horizontal', 'leading', e.shiftKey)"
              />
              <div
                role="button"
                tabindex="0"
                class="op-pin op-pin-right"
                :class="{ 'is-active': con.horizontal === 'MAX' || con.horizontal === 'STRETCH' }"
                title="Right"
                @click="(e: MouseEvent) => con.actions.togglePin('horizontal', 'trailing', e.shiftKey)"
              />
              <div
                role="button"
                tabindex="0"
                class="op-pin op-pin-top"
                :class="{ 'is-active': con.vertical === 'MIN' || con.vertical === 'STRETCH' }"
                title="Top"
                @click="(e: MouseEvent) => con.actions.togglePin('vertical', 'leading', e.shiftKey)"
              />
              <div
                role="button"
                tabindex="0"
                class="op-pin op-pin-bottom"
                :class="{ 'is-active': con.vertical === 'MAX' || con.vertical === 'STRETCH' }"
                title="Bottom"
                @click="(e: MouseEvent) => con.actions.togglePin('vertical', 'trailing', e.shiftKey)"
              />
              <span
                v-if="con.horizontal === 'SCALE' || con.vertical === 'SCALE'"
                class="op-constraints-scale-badge"
              >Scale</span>
            </div>
            <div class="op-constraints-selects">
              <label class="op-field">
                <select
                  aria-label="Horizontal constraint"
                  :value="typeof con.horizontal === 'string' ? con.horizontal : ''"
                  @change="(e: Event) => con.actions.setHorizontal((e.target as HTMLSelectElement).value as ConstraintType)"
                >
                  <option v-if="typeof con.horizontal !== 'string'" value="" disabled>Mixed</option>
                  <option value="MIN">Left</option>
                  <option value="CENTER">Center</option>
                  <option value="MAX">Right</option>
                  <option value="STRETCH">Left and right</option>
                  <option value="SCALE">Scale</option>
                </select>
              </label>
              <label class="op-field">
                <select
                  aria-label="Vertical constraint"
                  :value="typeof con.vertical === 'string' ? con.vertical : ''"
                  @change="(e: Event) => con.actions.setVertical((e.target as HTMLSelectElement).value as ConstraintType)"
                >
                  <option v-if="typeof con.vertical !== 'string'" value="" disabled>Mixed</option>
                  <option value="MIN">Top</option>
                  <option value="CENTER">Center</option>
                  <option value="MAX">Bottom</option>
                  <option value="STRETCH">Top and bottom</option>
                  <option value="SCALE">Scale</option>
                </select>
              </label>
            </div>
          </div>
        </section>
      </ConstraintsControlRoot>

      <AutoLayoutSection />
      <LayoutGuidesSection />

      <section class="op-prop">
        <div class="op-prop-head">Appearance</div>
        <div class="op-grid2">
          <label class="op-field">
            <select
              :value="typeof blendMode === 'string' ? blendMode : ''"
              aria-label="Blend mode"
              @change="(e: Event) => updateAllWithUndo({ blendMode: (e.target as HTMLSelectElement).value as BlendMode }, 'Change blend mode')"
            >
              <option v-if="typeof blendMode !== 'string'" value="" disabled>Mixed</option>
              <option v-for="m in blendModeOptions" :key="m.value" :value="m.value">{{ m.label }}</option>
            </select>
          </label>
          <BindableValueRow :node-id="bindNodeId" path="opacity" kind="number" :value="opacity">
            <NumField label="◐" title="Opacity" suffix="%" :digits="0" :min="0" :max="100"
              :value="typeof opacity === 'number' ? opacity * 100 : opacity"
              @commit="(v: number) => updateAllWithUndo({ opacity: v / 100 }, 'Change opacity')" />
          </BindableValueRow>
        </div>
        <div v-if="hasRadius" class="op-grid2" style="margin-top: 4px">
          <BindableValueRow v-if="!independentCorners" :node-id="bindNodeId" path="cornerRadius" kind="number" :value="radius">
            <NumField label="◜" title="Corner radius" :min="0" :max="maxCornerRadius"
              :value="radius"
              @commit="(v: number) => updateAllWithUndo({ cornerRadius: clampRadius(v) }, 'Change corner radius')" />
          </BindableValueRow>
          <span v-else class="op-prop-note">Corners</span>
          <button
            type="button"
            class="op-icon-btn"
            :class="{ 'is-on': showSmoothing }"
            title="Corner smoothing"
            aria-label="Corner smoothing"
            @click="smoothingRevealed = !smoothingRevealed"
          >
            <svg class="op-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25">
              <path d="M3 13V7c0-2 1-4 4-4h6" />
            </svg>
          </button>
          <button
            type="button"
            class="op-icon-btn"
            :class="{ 'is-on': independentCorners }"
            title="Independent corner radii"
            aria-label="Independent corner radii"
            @click="toggleIndependentCorners"
          >
            <svg class="op-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25">
              <path d="M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3" />
            </svg>
          </button>
        </div>
        <div v-if="showSmoothing" class="op-grid2" style="margin-top: 4px">
          <NumField label="◠" title="Corner smoothing" suffix="%" :digits="0" :min="0" :max="100"
            :disabled="!!node?.locked"
            :value="smoothingPercent"
            @commit="(v: number) => updateAllWithUndo({ cornerSmoothing: cornerSmoothingToStored(v) }, 'Change corner smoothing')" />
        </div>
        <div v-if="hasRadius && independentCorners" class="op-grid2" style="margin-top: 4px">
          <BindableValueRow :node-id="bindNodeId" path="topLeftRadius" kind="number" :value="topLeftRadius">
            <NumField label="TL" title="Top-left radius" :min="0" :max="maxCornerRadius" :value="topLeftRadius"
              @commit="(v: number) => updateAllWithUndo({ topLeftRadius: clampRadius(v) }, 'Change top-left radius')" />
          </BindableValueRow>
          <BindableValueRow :node-id="bindNodeId" path="topRightRadius" kind="number" :value="topRightRadius">
            <NumField label="TR" title="Top-right radius" :min="0" :max="maxCornerRadius" :value="topRightRadius"
              @commit="(v: number) => updateAllWithUndo({ topRightRadius: clampRadius(v) }, 'Change top-right radius')" />
          </BindableValueRow>
          <BindableValueRow :node-id="bindNodeId" path="bottomLeftRadius" kind="number" :value="bottomLeftRadius">
            <NumField label="BL" title="Bottom-left radius" :min="0" :max="maxCornerRadius" :value="bottomLeftRadius"
              @commit="(v: number) => updateAllWithUndo({ bottomLeftRadius: clampRadius(v) }, 'Change bottom-left radius')" />
          </BindableValueRow>
          <BindableValueRow :node-id="bindNodeId" path="bottomRightRadius" kind="number" :value="bottomRightRadius">
            <NumField label="BR" title="Bottom-right radius" :min="0" :max="maxCornerRadius" :value="bottomRightRadius"
              @commit="(v: number) => updateAllWithUndo({ bottomRightRadius: clampRadius(v) }, 'Change bottom-right radius')" />
          </BindableValueRow>
        </div>
      </section>

      <ShapeSection />
      <TypographyControlsRoot v-if="isText" v-slot="type">
        <section class="op-prop">
          <div class="op-prop-head">Typography</div>
          <SharedStylePicker kind="text" label="Text style" :disabled="!!node?.locked" />
          <PopoverRoot v-model:open="fontPickerOpen">
            <PopoverTrigger as-child>
              <button
                type="button"
                class="op-field op-field-wide op-font-picker-trigger"
                :class="{ 'is-open': fontPickerOpen, 'is-missing': type.hasMissingFonts.value }"
                :title="type.hasMissingFonts.value ? `Missing font: ${type.missingFonts.value.join(', ')}` : 'Font family'"
              >
                <span class="op-font-picker-value" :style="typeof merged('fontFamily') === 'string' ? { fontFamily } : undefined">
                  {{ typeof merged('fontFamily') === 'symbol' ? 'Mixed' : (fontFamily || 'Font family') }}
                </span>
                <span class="op-font-picker-caret">▾</span>
              </button>
            </PopoverTrigger>
            <PopoverPortal>
              <PopoverContent class="op-font-picker-content" side="left" :side-offset="8" align="start">
                <input
                  v-model="fontSearch"
                  class="op-font-picker-search"
                  placeholder="Search fonts…"
                  spellcheck="false"
                  @keydown.stop
                />
                <div class="op-font-picker-viewport">
                  <div
                    v-for="f in filteredFonts"
                    :key="f.family"
                    class="op-font-picker-row"
                    :class="{ 'is-selected': f.family === fontFamily }"
                    @click="() => { selectFontFamily(f.family); type.actions.setFamily(f.family) }"
                  >
                    <div class="op-font-picker-item">
                      <span class="op-font-picker-name" :style="{ fontFamily: f.family }">{{ f.family }}</span>
                      <span class="op-font-picker-badge">{{ fontSourceBadge(f.source) }}</span>
                    </div>
                  </div>
                  <div v-if="filteredFonts.length === 0" class="op-font-picker-empty">
                    No matching fonts
                  </div>
                </div>
                <div v-if="systemFontsNote" class="op-font-picker-note">{{ systemFontsNote }}</div>
              </PopoverContent>
            </PopoverPortal>
          </PopoverRoot>
          <div class="op-grid2">
            <label class="op-field">
              <select
                :value="typeof type.faceName.value === 'string' ? type.faceName.value : ''"
                @change="(e: Event) => type.actions.setFace((e.target as HTMLSelectElement).value)"
              >
                <option v-if="typeof type.faceName.value !== 'string'" value="" disabled>Mixed</option>
                <option v-for="f in type.faces.value" :key="f.value" :value="f.value">{{ f.label }}</option>
              </select>
            </label>
            <NumField label="Aa" title="Font size" :min="1"
              :value="num(type.merged('fontSize'))"
              @commit="(v: number, p: number) => setProp(type.actions, 'fontSize', v, p)" />
            <NumField label="↕" title="Line height" :min="0"
              :suffix="lengthUnit(type.merged('lineHeight')) === 'PERCENT' ? '%' : ''"
              :value="lengthValue(type.merged('lineHeight'))"
              @commit="(v: number) => updateAllWithUndo({ lineHeight: { value: v, unit: lengthUnit(type.merged('lineHeight')) } }, 'Change line height')" />
            <NumField label="↔" title="Letter spacing"
              :suffix="lengthUnit(type.merged('letterSpacing')) === 'PERCENT' ? '%' : ''"
              :value="lengthValue(type.merged('letterSpacing'))"
              @commit="(v: number) => updateAllWithUndo({ letterSpacing: { value: v, unit: lengthUnit(type.merged('letterSpacing')) } }, 'Change letter spacing')" />
          </div>
          <div class="op-segmented">
            <button
              v-for="a in (['LEFT', 'CENTER', 'RIGHT', 'JUSTIFIED'] as const)"
              :key="a"
              :class="{ 'is-active': type.merged('textAlignHorizontal') === a }"
              :title="`Align ${a.toLowerCase()}`"
              @click="type.actions.align(a)"
            >
              <svg class="op-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round">
                <path :d="a === 'LEFT' ? 'M2 4h12M2 8h8M2 12h10' : a === 'CENTER' ? 'M2 4h12M4 8h8M3 12h10' : a === 'RIGHT' ? 'M2 4h12M6 8h8M4 12h10' : 'M2 4h12M2 8h12M2 12h12'" />
              </svg>
            </button>
          </div>
          <div class="op-segmented">
            <button
              v-for="va in (['TOP', 'CENTER', 'BOTTOM'] as const)"
              :key="va"
              :class="{ 'is-active': type.merged('textAlignVertical') === va }"
              :title="`Vertical align ${va === 'CENTER' ? 'middle' : va.toLowerCase()}`"
              @click="type.actions.setVerticalAlign(va)"
            >
              <svg class="op-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round">
                <path :d="va === 'TOP' ? 'M3 3h10M8 5v8M5.5 7.5L8 5l2.5 2.5' : va === 'CENTER' ? 'M3 8h10M8 2v4M8 10v4' : 'M3 13h10M8 3v8M5.5 8.5L8 11l2.5-2.5'" />
              </svg>
            </button>
          </div>
          <div class="op-segmented">
            <button
              :class="{ 'is-active': type.activeFormatting.value.includes('BOLD') }"
              title="Bold"
              @click="type.actions.toggleBold()"
            >
              <strong>B</strong>
            </button>
            <button
              :class="{ 'is-active': type.activeFormatting.value.includes('ITALIC') }"
              title="Italic"
              @click="type.actions.toggleItalic()"
            >
              <em>I</em>
            </button>
            <button
              :class="{ 'is-active': type.activeFormatting.value.includes('UNDERLINE') }"
              title="Underline"
              @click="type.actions.toggleDecoration('UNDERLINE')"
            >
              <u>U</u>
            </button>
            <button
              :class="{ 'is-active': type.activeFormatting.value.includes('STRIKETHROUGH') }"
              title="Strikethrough"
              @click="type.actions.toggleDecoration('STRIKETHROUGH')"
            >
              <s>S</s>
            </button>
          </div>
          <div class="op-segmented">
            <button
              v-for="tc in ([
                { value: 'ORIGINAL', label: 'Ag', title: 'Original case' },
                { value: 'UPPER', label: 'AG', title: 'Uppercase' },
                { value: 'LOWER', label: 'ag', title: 'Lowercase' },
                { value: 'TITLE', label: 'Ab', title: 'Title case' },
              ] as const)"
              :key="tc.value"
              :class="{ 'is-active': type.merged('textCase') === tc.value }"
              :title="tc.title"
              @click="type.actions.setTextCase(tc.value)"
            >
              {{ tc.label }}
            </button>
          </div>
          <div v-if="type.hasMissingFonts.value" class="op-prop-note is-warning">Missing font: {{ type.missingFonts.value.join(', ') }}</div>
        </section>
      </TypographyControlsRoot>
      <TextExtrasSection v-if="isText" />

      <section class="op-prop">
        <div class="op-prop-head">
          Fill
          <button class="op-icon-btn" title="Add fill" @click="addFill">
            <svg class="op-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"><path d="M8 3v10M3 8h10" /></svg>
          </button>
        </div>
        <SharedStylePicker kind="fill" label="Fill style" :disabled="!!node?.locked" />
        <div v-if="fills.isMixed.value" class="op-prop-note">Click + to replace mixed fills</div>
        <div v-for="(fill, i) in fills.items.value" v-else :key="i" class="op-paint" :class="{ 'is-hidden': !fill.visible }">
          <FillField
            v-if="fill.type === 'SOLID' || fill.type.startsWith('GRADIENT_') || fill.type === 'IMAGE'"
            :fill="fill"
            :index="i"
            :node-id="node?.id ?? null"
            :okhcl="fillOkHCL(i)"
            @update="(next: Fill) => fills.actions.update(i, next)"
            @color="(c: Color) => setFillColor(i, c)"
            @opacity="(o: number) => fills.actions.patch(i, { opacity: o })"
          />
          <span v-else class="op-paint-label">{{ fillLabel(fill) }}</span>
          <select
            class="op-fill-blend"
            aria-label="Fill blend mode"
            :value="fillBlendMode(fill)"
            :disabled="!!node?.locked"
            @change="(e: Event) => fills.actions.update(i, withFillBlend(fill, (e.target as HTMLSelectElement).value as BlendMode))"
          >
            <option v-for="m in FILL_BLEND_CHOICES" :key="m.value" :value="m.value">{{ m.label }}</option>
          </select>
          <button class="op-icon-btn" :title="fill.visible ? 'Hide fill' : 'Show fill'" @click="fills.actions.toggleVisibility(i)">
            <svg class="op-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" v-html="fill.visible ? EYE_ICON : EYE_OFF_ICON" />
          </button>
          <button class="op-icon-btn" title="Remove fill" @click="fills.actions.remove(i)">
            <svg class="op-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"><path d="M3 8h10" /></svg>
          </button>
        </div>
      </section>

      <section class="op-prop">
        <div class="op-prop-head">
          Stroke
          <button class="op-icon-btn" title="Add stroke" @click="addStroke">
            <svg class="op-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"><path d="M8 3v10M3 8h10" /></svg>
          </button>
        </div>
        <SharedStylePicker kind="stroke" label="Stroke style" :disabled="!!node?.locked" />
        <div v-if="strokes.isMixed.value" class="op-prop-note">Click + to replace mixed strokes</div>
        <template v-else>
          <div v-for="(stroke, i) in strokes.items.value" :key="i" class="op-paint" :class="{ 'is-hidden': !stroke.visible }">
            <FillField
              :fill="stroke"
              :index="i"
              paint="strokes"
              :node-id="node?.id ?? null"
              :okhcl="strokeOkHCL(i)"
              @update="(next: Fill) => strokes.actions.update(i, next as Stroke)"
              @color="(c: Color) => setStrokeColor(i, c)"
              @opacity="(o: number) => strokes.actions.patch(i, { opacity: o })"
            />
            <button class="op-icon-btn" :title="stroke.visible ? 'Hide stroke' : 'Show stroke'" @click="strokes.actions.toggleVisibility(i)">
              <svg class="op-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" v-html="stroke.visible ? EYE_ICON : EYE_OFF_ICON" />
            </button>
            <button class="op-icon-btn" title="Remove stroke" @click="strokes.actions.remove(i)">
              <svg class="op-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"><path d="M3 8h10" /></svg>
            </button>
          </div>
          <div v-if="strokes.items.value.length" class="op-stroke-controls">
            <label class="op-field">
              <select
                :value="typeof strokeAlign === 'string' ? strokeAlign : ''"
                @change="(e: Event) => strokeControls.updateAlign((e.target as HTMLSelectElement).value as Stroke['align'])"
              >
                <option v-if="typeof strokeAlign !== 'string'" value="" disabled>Mixed</option>
                <option v-for="o in strokeControls.alignOptions.value" :key="o.value" :value="o.value">{{ o.label }}</option>
              </select>
            </label>
            <NumField label="≡" title="Stroke weight" :min="0" :value="strokeWeight"
              @commit="(v: number) => updateAllWithUndo({ strokeWeight: v }, 'Change stroke weight')" />
            <button
              v-if="hasStrokeSides"
              type="button"
              class="op-icon-btn"
              :class="{ 'is-on': strokeSidesCustom }"
              title="Individual sides"
              aria-label="Individual sides"
              @click="toggleStrokeSides"
            >
              <svg class="op-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25">
                <rect x="3" y="3" width="10" height="10" rx="1" stroke-dasharray="2 2" />
                <path d="M3 3h10" />
              </svg>
            </button>
            <PopoverRoot>
              <PopoverTrigger as-child>
                <button
                  type="button"
                  class="op-icon-btn"
                  :class="{ 'is-on': strokeControls.advancedActive.value }"
                  title="Stroke settings"
                  aria-label="Stroke settings"
                >
                  <svg class="op-icon" width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
                    <circle cx="3.5" cy="8" r="1.25" />
                    <circle cx="8" cy="8" r="1.25" />
                    <circle cx="12.5" cy="8" r="1.25" />
                  </svg>
                </button>
              </PopoverTrigger>
              <PopoverPortal>
                <PopoverContent side="left" :side-offset="8" class="op-cp-popover op-stroke-popover" @keydown.stop>
                  <div class="op-cp">
                    <label class="op-stroke-switch">
                      <span>Dashed stroke</span>
                      <input
                        type="checkbox"
                        :checked="strokeDash.on"
                        @change="() => { const s = strokes.items.value[0]; if (s) strokes.actions.patch(0, strokeControls.toggleDash(s)) }"
                      />
                    </label>
                    <div v-if="strokeDash.on" class="op-grid2">
                      <NumField
                        label="Dash"
                        :min="0"
                        :digits="1"
                        :value="strokeDash.dash"
                        @commit="(v: number) => { const s = strokes.items.value[0]; if (s) strokes.actions.patch(0, v <= 0 ? { dashPattern: [] } : strokeControls.setDash(s, v)) }"
                      />
                      <NumField label="Gap" :min="0" :digits="1" :value="strokeDash.gap" @commit="(v: number) => { const s = strokes.items.value[0]; if (s) strokes.actions.patch(0, strokeControls.setGap(s, v)) }" />
                    </div>
                    <div class="op-stroke-row">
                      <span class="op-img-adj-label">Cap</span>
                      <select
                        class="op-cp-select"
                        :value="typeof strokeControls.cap.value === 'string' ? strokeControls.cap.value : ''"
                        aria-label="Stroke cap"
                        @change="(e: Event) => strokeControls.setCap((e.target as HTMLSelectElement).value as Stroke['cap'] & string)"
                      >
                        <option v-if="typeof strokeControls.cap.value !== 'string'" value="" disabled>Mixed</option>
                        <option v-for="o in strokeControls.capOptions.value" :key="o.value" :value="o.value">{{ o.label }}</option>
                      </select>
                    </div>
                    <div class="op-stroke-row">
                      <span class="op-img-adj-label">Join</span>
                      <select
                        class="op-cp-select"
                        :value="typeof strokeControls.join.value === 'string' ? strokeControls.join.value : ''"
                        aria-label="Stroke join"
                        @change="(e: Event) => strokeControls.setJoin((e.target as HTMLSelectElement).value as Stroke['join'] & string)"
                      >
                        <option v-if="typeof strokeControls.join.value !== 'string'" value="" disabled>Mixed</option>
                        <option v-for="o in strokeControls.joinOptions.value" :key="o.value" :value="o.value">{{ o.label }}</option>
                      </select>
                    </div>
                    <div class="op-stroke-row">
                      <span class="op-img-adj-label">Miter limit</span>
                      <NumField
                        :min="1"
                        :digits="2"
                        :value="typeof strokeControls.miterLimit.value === 'number' ? strokeControls.miterLimit.value : strokeControls.miterLimit.value"
                        @commit="(v: number) => { strokeControls.updateMiterLimit(v); strokeControls.commitMiterLimit() }"
                      />
                    </div>
                  </div>
                </PopoverContent>
              </PopoverPortal>
            </PopoverRoot>
          </div>
          <div v-if="strokes.items.value.length && hasStrokeSides && strokeSidesCustom" class="op-grid2 op-stroke-sides">
            <NumField label="T" title="Top stroke weight" :min="0" :value="strokeControls.borderWeight('top')" @commit="(v: number) => strokeControls.updateBorderWeight('top', v)" />
            <NumField label="R" title="Right stroke weight" :min="0" :value="strokeControls.borderWeight('right')" @commit="(v: number) => strokeControls.updateBorderWeight('right', v)" />
            <NumField label="B" title="Bottom stroke weight" :min="0" :value="strokeControls.borderWeight('bottom')" @commit="(v: number) => strokeControls.updateBorderWeight('bottom', v)" />
            <NumField label="L" title="Left stroke weight" :min="0" :value="strokeControls.borderWeight('left')" @commit="(v: number) => strokeControls.updateBorderWeight('left', v)" />
          </div>
        </template>
      </section>

      <section v-if="selectionColors.shown.value && selectionColors.colors.value.length > 0" class="op-prop">
        <div class="op-prop-head">Selection colors</div>
        <div v-for="(item, i) in selectionColorView.rows" :key="i" class="op-paint">
          <ColorField
            :color="item.color"
            :opacity="item.opacity"
            @color="(c: Color) => { selectionColors.begin(); selectionColors.replace(i, { color: c, opacity: item.opacity }); selectionColors.finish() }"
            @opacity="(o: number) => { selectionColors.begin(); selectionColors.replace(i, { color: item.color, opacity: o }); selectionColors.finish() }"
          />
        </div>
        <button v-if="selectionColorView.hidden > 0" type="button" class="op-text-btn" @click="showAllColors = true">Show all ({{ selectionColorView.hidden }} more)</button>
      </section>

      <ComponentProperties v-if="!isMulti && node && (node.type === 'COMPONENT' || node.type === 'COMPONENT_SET')" />
      <ComponentAuthoring v-if="!isMulti && node && (node.type === 'COMPONENT' || node.type === 'COMPONENT_SET')" />
      <InstanceProperties v-if="!isMulti && node && node.type === 'INSTANCE'" />
      <IconSection v-if="!isMulti" />
      <EffectsSection />
      <ExportSection />
    </template>
    </template>
  </aside>
</template>
