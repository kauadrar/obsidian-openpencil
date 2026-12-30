<script setup lang="ts">
// The Design panel's Export section, after OpenPencil's: export settings (scale and format) kept on
// the selected layers, or on the page with nothing selected, and a button that renders them.
// The files go to the host (Obsidian writes them next to the design); without one, the browser
// downloads them. Several files go into one zip. A collapsed preview shows the first export as a PNG.
import { computed, inject, ref, watch } from 'vue'
import type { ExportSetting } from '@open-pencil/scene-graph'
import { jpgFormat, pngFormat, svgFormat, webpFormat, type ExportTarget, type IOFormatAdapter } from '@open-pencil/core/io'
import { getCanvasKit } from '@open-pencil/core/canvaskit'
import { useExport } from '@open-pencil/vue/document/export'
import { zipSync } from 'fflate'
import { DESIGN_NAME, NOTIFY, WRITE_EXPORT, type WriteExport } from './context'
import { buildExportFileName } from './export-name'
import { dedupeSettings, exportButtonLabel, uniqueName, zipFileName, type ExportTargetKind } from './export-plan'
import { EXPORT_SCALE_PRESETS, exportScaleLabel, nextExportScale, parseExportScale } from './export-scale'

const ex = useExport()
const writeExport = inject(WRITE_EXPORT, null)
const notify = inject(NOTIFY, null)
const designName = inject(DESIGN_NAME, 'Design')

/** The formats the plugin can write; OpenPencil's PDF, PPTX and draw.io need the desktop app. */
const ADAPTERS: Record<string, IOFormatAdapter> = { png: pngFormat, jpg: jpgFormat, webp: webpFormat, svg: svgFormat }
const formatOptions = computed(() => ex.formatOptions.value.filter((o) => o.value in ADAPTERS))

const settings = computed(() => ex.activeSettings.value)
const busy = ref(false)
const status = ref('')

const targetKind = computed<ExportTargetKind>(() => {
  if (ex.activeTarget.value === 'page') return 'page'
  return ex.targetIds.value.length > 1 ? 'selection' : 'node'
})
const buttonLabel = computed(() => exportButtonLabel(targetKind.value, ex.activeName.value, ex.targetIds.value.length))

/** A preset applies at once; the select goes back to its placeholder so the same preset can be picked again. */
function pickPreset(index: number, select: HTMLSelectElement) {
  const scale = Number(select.value)
  if (Number.isFinite(scale) && scale > 0) ex.updateScale(index, scale)
  select.value = ''
}

/**
 * Adds a row at 2x PNG, as OpenPencil's "+" does. The SDK's own addSetting doubles the last row's scale, which
 * made a fresh layer's first row 4x; a row after 1x is 2x too.
 */
function addSetting() {
  const last = settings.value.at(-1)
  ex.addSetting()
  const index = settings.value.length - 1
  if (index < 0) return
  const wanted = nextExportScale(last?.scale)
  if (wanted !== settings.value[index]?.scale) ex.updateScale(index, wanted)
}

/** A typed scale is committed on Enter or when the field loses focus; text that is not a scale reverts. */
function commitScale(index: number, field: HTMLInputElement, current: number) {
  const next = parseExportScale(field.value)
  if (next === null) {
    field.value = exportScaleLabel(current)
    return
  }
  ex.updateScale(index, next)
  field.value = exportScaleLabel(next)
}

function fileName(setting: ExportSetting, ext: string) {
  const ids = ex.targetIds.value
  const nodeId = ex.activeTarget.value !== 'page' && ids.length === 1 ? ids[0] : undefined
  return buildExportFileName(ex.editor, {
    designName,
    targetName: ex.activeName.value || 'Export',
    nodeId,
    suffix: setting.suffix,
    scale: ex.formatSupportsScale(setting.format) ? setting.scale : 1,
    extension: ext,
  })
}

function target(): ExportTarget {
  const ids = ex.targetIds.value
  if (ex.activeTarget.value === 'page') return { scope: 'page', pageId: ex.editor.state.currentPageId }
  return ids.length === 1 ? { scope: 'node', nodeId: ids[0]! } : { scope: 'selection', nodeIds: ids }
}

async function exportContext() {
  return { canvasKit: await getCanvasKit(), renderer: ex.editor.renderer ?? undefined }
}

function download(name: string, data: Uint8Array, mime: string) {
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type: mime }))
  const a = Object.assign(document.createElement('a'), { href: url, download: name })
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function runExport() {
  if (busy.value || !settings.value.length) return
  busy.value = true
  status.value = ''
  const { settings: rows, duplicates } = dedupeSettings(settings.value)
  const files: { name: string; data: Uint8Array; mime: string }[] = []
  const taken = new Set<string>()
  try {
    const context = await exportContext()
    for (const setting of rows) {
      const adapter = ADAPTERS[setting.format]
      if (!adapter?.exportContent) continue
      const result = await adapter.exportContent({ graph: ex.editor.graph, target: target() }, { scale: setting.scale }, context)
      const data = typeof result.data === 'string' ? new TextEncoder().encode(result.data) : result.data
      if (data.length === 0) throw new Error('Nothing to export')
      const name = uniqueName(fileName(setting, result.extension), taken)
      taken.add(name)
      files.push({ name, data, mime: result.mimeType })
    }
    // One file is written as it is; several go into one zip named by the button label.
    const single = files.length === 1
    const outName = single ? files[0]!.name : zipFileName(buttonLabel.value)
    const outData = single ? files[0]!.data : zipSync(Object.fromEntries(files.map((f) => [f.name, f.data])))
    const outMime = single ? files[0]!.mime : 'application/zip'
    if (writeExport) await (writeExport as WriteExport)(outName, outData)
    else download(outName, outData, outMime)
    const note = duplicates > 0 ? `; ${duplicates} duplicate ${duplicates === 1 ? 'setting' : 'settings'} exported once` : ''
    status.value = single ? `Exported ${outName}${note}` : `Exported ${files.length} files to ${outName}${note}`
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e)
    // An empty layer is a normal state, not a failure: the UI says "Nothing to export", so the console stays clean.
    const empty = reason === 'Nothing to export'
    const msg = empty ? reason : `Export failed: ${reason}`
    status.value = msg
    notify?.(msg)
    if (!empty) console.error('[openpencil] export failed', e)
  } finally {
    busy.value = false
  }
}

// ---- Preview: the first export as a PNG, rendered only while the preview is open.
const previewOpen = ref(false)
const previewUrl = ref<string | null>(null)
const previewState = ref<'idle' | 'rendering' | 'ready' | 'failed'>('idle')
let previewToken = 0

async function renderPreview() {
  const token = ++previewToken
  const first = settings.value[0]
  if (!previewOpen.value || !first || ex.targetIds.value.length === 0 && ex.activeTarget.value !== 'page') {
    previewState.value = 'idle'
    return
  }
  previewState.value = 'rendering'
  try {
    const png = ADAPTERS.png
    if (!png?.exportContent) throw new Error('PNG export unavailable')
    const result = await png.exportContent(
      { graph: ex.editor.graph, target: target() },
      { scale: ex.clampExportScale(first.scale) },
      await exportContext(),
    )
    const data = result.data as Uint8Array
    if (token !== previewToken) return
    if (data.length === 0) throw new Error('Nothing to export')
    if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
    previewUrl.value = URL.createObjectURL(new Blob([data as BlobPart], { type: 'image/png' }))
    previewState.value = 'ready'
  } catch {
    if (token !== previewToken) return
    previewUrl.value = null
    previewState.value = 'failed'
  }
}

watch(
  () => [previewOpen.value, ex.activeTarget.value, ex.targetIds.value.join(','), settings.value[0]?.scale, settings.value[0]?.format],
  () => void renderPreview(),
)
</script>

<template>
  <section class="op-prop">
    <div class="op-prop-head">
      Export
      <button class="op-icon-btn" title="Add export setting" @click="addSetting()">
        <svg class="op-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"><path d="M8 3v10M3 8h10" /></svg>
      </button>
    </div>
    <div v-if="ex.mixed.value" class="op-prop-note">Click + to replace mixed export settings</div>
    <template v-else>
      <div v-for="(setting, i) in settings" :key="i" class="op-paint">
        <label class="op-field op-export-scale" :class="{ 'is-disabled': !ex.formatSupportsScale(setting.format) }">
          <input
            type="text"
            spellcheck="false"
            :value="exportScaleLabel(setting.scale)"
            :disabled="!ex.formatSupportsScale(setting.format)"
            aria-label="Export scale"
            title="Export scale (0.01x to 1024x)"
            @keydown.stop="(e: KeyboardEvent) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()"
            @blur="(e: FocusEvent) => commitScale(i, e.target as HTMLInputElement, setting.scale)"
          />
        </label>
        <select
          class="op-export-preset"
          aria-label="Export scale presets"
          :disabled="!ex.formatSupportsScale(setting.format)"
          @change="(e: Event) => pickPreset(i, e.target as HTMLSelectElement)"
        >
          <option value="" disabled selected>Preset</option>
          <option v-for="p in EXPORT_SCALE_PRESETS" :key="p" :value="p">{{ exportScaleLabel(p) }}</option>
        </select>
        <label class="op-field op-export-format">
          <select :value="setting.format" @change="(e: Event) => ex.updateFormat(i, (e.target as HTMLSelectElement).value as ExportSetting['format'])">
            <option v-if="!(setting.format in ADAPTERS)" :value="setting.format" disabled>{{ setting.format.toUpperCase() }} (desktop app)</option>
            <option v-for="o in formatOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
          </select>
        </label>
        <button class="op-icon-btn" title="Remove export setting" @click="ex.removeSetting(i)">
          <svg class="op-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"><path d="M3 8h10" /></svg>
        </button>
      </div>
      <button v-if="settings.length" class="op-export-btn" :disabled="busy" @click="runExport">
        {{ busy ? 'Exporting…' : buttonLabel }}
      </button>
      <div v-if="status" class="op-prop-note" :class="{ 'is-warning': status.startsWith('Export failed'), 'is-empty': status === 'Nothing to export' }">{{ status }}</div>

      <button v-if="settings.length" type="button" class="op-export-preview-toggle" :aria-expanded="previewOpen" @click="previewOpen = !previewOpen">
        Preview
      </button>
      <div v-if="previewOpen" class="op-export-preview">
        <img v-if="previewUrl" :src="previewUrl" alt="Export preview" />
        <span v-else-if="previewState === 'rendering'" class="op-prop-note">Rendering preview…</span>
        <span v-else-if="previewState === 'failed'" class="op-prop-note">Preview not available</span>
      </div>
    </template>
  </section>
</template>
