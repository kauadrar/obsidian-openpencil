<script setup lang="ts">
// Two-layer canvas matching OpenPencil's tiled architecture:
// - `scene` canvas runs the SDK's TiledSceneController (GPU tile cache, 8ms budget, incremental pan/zoom).
// - `overlays` canvas draws selection boxes, handles, labels, marquee, guides, and rulers only.
// Toggling rulers only recreates the lightweight overlay layer, keeping every cached scene tile intact.
import { defineComponent, h, ref, watchEffect, type Ref } from 'vue'
import type { Editor } from '@open-pencil/core'
import type { ViewportTransform } from '@open-pencil/core/geometry'
import { PlayIslands, useCanvasInput } from '@open-pencil/vue/canvas'
import { useCanvas } from '@open-pencil/vue/canvas/surface'
import { useTextEdit } from '@open-pencil/vue/canvas/text-edit'
import { toolCursor } from '@open-pencil/vue/editor/tool-cursor'

const props = defineProps<{
  editor: Editor
  showRulers: boolean
  previewOnly?: boolean
  previewing?: boolean
  zoomSpeed: Ref<number>
}>()

const emit = defineEmits<{
  ready: []
  failed: [error: unknown]
  frame: [view: ViewportTransform]
  contextmenu: [event: MouseEvent]
  pointermove: [event: PointerEvent]
  pointerleave: [event: PointerEvent]
  dragover: [event: DragEvent]
  drop: [event: DragEvent]
  touchstart: [event: TouchEvent]
  touchmove: [event: TouchEvent]
  touchend: [event: TouchEvent]
}>()

const sceneCanvasRef = ref<HTMLCanvasElement | null>(null)
const overlayEl = ref<HTMLCanvasElement | null>(null)
const drawnFrame = ref<ViewportTransform | null>(null)
const sceneReady = ref(false)
const overlayReady = ref(false)
let readyEmitted = false

function maybeEmitReady() {
  if (readyEmitted || !sceneReady.value || !overlayReady.value) return
  readyEmitted = true
  emit('ready')
}

useCanvas(sceneCanvasRef, props.editor, {
  layer: 'scene',
  showRulers: false,
  onFrame: (view) => {
    drawnFrame.value = view
    emit('frame', view)
  },
  onReady: () => {
    sceneReady.value = true
    maybeEmitReady()
  },
  onFailed: (e) => emit('failed', e),
})

const OverlayLayer = defineComponent({
  name: 'OverlayLayer',
  props: {
    showRulers: { type: Boolean, required: true },
  },
  setup(layerProps) {
    const overlayCanvasRef = ref<HTMLCanvasElement | null>(null)
    const { hitTestSectionTitle, hitTestComponentLabel, hitTestFrameTitle } = useCanvas(
      overlayCanvasRef,
      props.editor,
      {
        layer: 'overlays',
        showRulers: layerProps.showRulers,
        onReady: () => {
          overlayReady.value = true
          maybeEmitReady()
        },
        onFailed: (e) => emit('failed', e),
      },
    )

    if (!props.previewOnly) {
      const { cursorOverride } = useCanvasInput(
        overlayCanvasRef,
        props.editor,
        hitTestSectionTitle,
        hitTestComponentLabel,
        hitTestFrameTitle,
        undefined,
        undefined,
        undefined,
        () => props.zoomSpeed.value,
      )
      useTextEdit(overlayCanvasRef, props.editor)
      watchEffect(() => {
        overlayEl.value = overlayCanvasRef.value
        const el = overlayCanvasRef.value
        if (!el) return
        el.style.cursor = props.previewing ? 'grab' : (toolCursor(props.editor.state.activeTool, cursorOverride.value) ?? '')
      })
    }

    return () =>
      h('canvas', {
        ref: overlayCanvasRef,
        class: 'op-surface op-surface-overlay',
        onContextmenu: (e: MouseEvent) => {
          e.preventDefault()
          emit('contextmenu', e)
        },
        onPointermove: (e: PointerEvent) => emit('pointermove', e),
        onPointerleave: (e: PointerEvent) => emit('pointerleave', e),
        onDragover: (e: DragEvent) => {
          e.preventDefault()
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
          emit('dragover', e)
        },
        onDrop: (e: DragEvent) => {
          e.preventDefault()
          emit('drop', e)
        },
        onTouchstartPassive: (e: TouchEvent) => emit('touchstart', e),
        onTouchmove: (e: TouchEvent) => {
          e.preventDefault()
          emit('touchmove', e)
        },
        onTouchend: (e: TouchEvent) => emit('touchend', e),
      })
  },
})
</script>

<template>
  <div class="op-canvas-stack">
    <OverlayLayer :key="showRulers ? 'rulers' : 'no-rulers'" :show-rulers="showRulers" />
    <canvas ref="sceneCanvasRef" class="op-surface-scene" aria-hidden="true" />
    <PlayIslands v-if="previewing" :view="editor.state" :canvas="overlayEl" :drawn="drawnFrame" />
  </div>
</template>
