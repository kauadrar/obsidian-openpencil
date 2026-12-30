<script setup lang="ts">
// On-canvas Prototype wires, connection handles, and flow pills (spec 54).
import { computed, inject, onMounted, onUnmounted, ref } from 'vue'
import type { Editor } from '@open-pencil/core'
import { NOTIFY } from '../context'
import {
  createDefaultInteraction,
  FRAME_DEST_TYPES,
  makeId,
  nextFlowName,
  type PrototypeInteraction,
} from './interactions'
import {
  collectPageInteractions,
  readNodeInteractions,
  readPagePrototypeData,
  writeNodeInteractions,
  writePagePrototypeData,
} from './persist'
import { computeWireCurve, wireSvgPath } from './wires'

const props = defineProps<{
  editor: Editor
}>()

const notify = inject(NOTIFY, null)
const selectedWire = ref<{ nodeId: string; interactionId: string } | null>(null)
const dragState = ref<{ sourceId: string; x: number; y: number; startX: number; startY: number } | null>(null)

function nodeScreenRect(nodeId: string) {
  const node = props.editor.graph.getNode(nodeId)
  if (!node) return null
  const pos = props.editor.graph.getAbsolutePosition(nodeId)
  const { panX, panY, zoom } = props.editor.state
  return {
    x: pos.x * zoom + panX,
    y: pos.y * zoom + panY,
    w: node.width * zoom,
    h: node.height * zoom,
  }
}

const pageData = computed(() => {
  props.editor.state.sceneVersion
  return readPagePrototypeData(props.editor.graph, props.editor.state.currentPageId)
})

const topLevelFrames = computed(() => {
  props.editor.state.sceneVersion
  return props.editor.graph
    .getChildren(props.editor.state.currentPageId)
    .filter((n) => n.visible && FRAME_DEST_TYPES.has(n.type))
    .map((n) => ({ id: n.id, name: n.name, rect: nodeScreenRect(n.id) }))
    .filter((f): f is { id: string; name: string; rect: NonNullable<ReturnType<typeof nodeScreenRect>> } => f.rect !== null)
})

const wires = computed(() => {
  props.editor.state.sceneVersion
  props.editor.state.panX
  props.editor.state.panY
  props.editor.state.zoom
  const list = collectPageInteractions(props.editor.graph, props.editor.state.currentPageId)
  const result: Array<{
    key: string
    nodeId: string
    interactionId: string
    path: string
    missing: boolean
    selected: boolean
  }> = []
  for (const { nodeId, interactions } of list) {
    const src = nodeScreenRect(nodeId)
    if (!src) continue
    const from = { x: src.x + src.w, y: src.y + src.h / 2 }
    for (const ix of interactions) {
      const destId = ix.action.destinationId
      if (!destId) continue
      const dst = nodeScreenRect(destId)
      const missing = !dst
      const to = dst ? { x: dst.x, y: dst.y + dst.h / 2 } : { x: from.x + 80, y: from.y + 40 }
      const curve = computeWireCurve(from, to)
      result.push({
        key: `${nodeId}:${ix.id}`,
        nodeId,
        interactionId: ix.id,
        path: wireSvgPath(curve),
        missing,
        selected: selectedWire.value?.nodeId === nodeId && selectedWire.value?.interactionId === ix.id,
      })
    }
  }
  return result
})

const handles = computed(() => {
  props.editor.state.sceneVersion
  props.editor.state.panX
  props.editor.state.panY
  props.editor.state.zoom
  return [...props.editor.state.selectedIds]
    .map((id) => {
      const rect = nodeScreenRect(id)
      return rect ? { id, x: rect.x + rect.w, y: rect.y + rect.h / 2 } : null
    })
    .filter((h): h is { id: string; x: number; y: number } => h !== null)
})

const dragPath = computed(() => {
  if (!dragState.value) return null
  return wireSvgPath(
    computeWireCurve(
      { x: dragState.value.startX, y: dragState.value.startY },
      { x: dragState.value.x, y: dragState.value.y },
    ),
  )
})

function startDrag(handle: { id: string; x: number; y: number }, event: PointerEvent) {
  event.stopPropagation()
  event.preventDefault()
  dragState.value = { sourceId: handle.id, startX: handle.x, startY: handle.y, x: handle.x, y: handle.y }
  window.addEventListener('pointermove', onDragMove)
  window.addEventListener('pointerup', onDragEnd, { once: true })
}

function onDragMove(event: PointerEvent) {
  if (!dragState.value) return
  const host = document.querySelector('.op-proto-layer')
  const rect = host?.getBoundingClientRect()
  if (!rect) return
  dragState.value.x = event.clientX - rect.left
  dragState.value.y = event.clientY - rect.top
}

function onDragEnd(event: PointerEvent) {
  window.removeEventListener('pointermove', onDragMove)
  const drag = dragState.value
  dragState.value = null
  if (!drag) return
  const host = document.querySelector('.op-proto-layer')
  const rect = host?.getBoundingClientRect()
  if (!rect) return
  const pos = props.editor.screenToCanvas(event.clientX - rect.left, event.clientY - rect.top)
  const hit = props.editor.hitTestAtPoint(pos.x, pos.y, true)
  if (!hit || hit.id === drag.sourceId) return
  if (!FRAME_DEST_TYPES.has(hit.type)) {
    notify?.('Prototype destination must be a frame.')
    return
  }
  const existing = readNodeInteractions(props.editor.graph, drag.sourceId)
  const next: PrototypeInteraction[] = [...existing, createDefaultInteraction(hit.id)]
  props.editor.recordEdit({ label: 'Add prototype wire', selection: 'keep' }, () => {
    writeNodeInteractions(props.editor.graph, drag.sourceId, next)
  })
  props.editor.requestRender()
}

function addFlow(frameId: string) {
  const pageId = props.editor.state.currentPageId
  const current = readPagePrototypeData(props.editor.graph, pageId)
  if (current.flows.some((f) => f.startNodeId === frameId)) return
  const next = {
    ...current,
    flows: [...current.flows, { id: makeId('flow'), name: nextFlowName(current.flows), startNodeId: frameId }],
  }
  props.editor.recordEdit({ label: 'Add prototype flow', selection: 'keep' }, () => {
    writePagePrototypeData(props.editor.graph, pageId, next)
  })
  props.editor.requestRender()
}

function onKeydown(event: KeyboardEvent) {
  if (!selectedWire.value) return
  if (event.key !== 'Delete' && event.key !== 'Backspace') return
  const target = event.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
  event.preventDefault()
  event.stopPropagation()
  const { nodeId, interactionId } = selectedWire.value
  const existing = readNodeInteractions(props.editor.graph, nodeId)
  const next = existing.filter((ix) => ix.id !== interactionId)
  props.editor.recordEdit({ label: 'Delete prototype wire', selection: 'keep' }, () => {
    writeNodeInteractions(props.editor.graph, nodeId, next)
  })
  selectedWire.value = null
  props.editor.requestRender()
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('pointermove', onDragMove)
})
</script>

<template>
  <div class="op-proto-layer" aria-label="Prototype connections">
    <svg class="op-proto-svg" width="100%" height="100%">
      <path
        v-for="w in wires"
        :key="w.key"
        :d="w.path"
        class="op-proto-wire"
        :class="{ 'is-missing': w.missing, 'is-selected': w.selected }"
        @click.stop="selectedWire = { nodeId: w.nodeId, interactionId: w.interactionId }"
      />
      <path v-if="dragPath" :d="dragPath" class="op-proto-wire is-dragging" />
    </svg>

    <button
      v-for="h in handles"
      :key="h.id"
      type="button"
      class="op-proto-handle"
      :style="{ left: `${h.x}px`, top: `${h.y}px` }"
      title="Drag to connect prototype wire"
      aria-label="Connect prototype wire"
      @pointerdown="startDrag(h, $event)"
    />

    <template v-for="f in topLevelFrames" :key="f.id">
      <div
        v-if="pageData.flows.find((fl) => fl.startNodeId === f.id)"
        class="op-proto-flow-pill"
        :style="{ left: `${f.rect.x}px`, top: `${f.rect.y - 24}px` }"
      >
        ▷ {{ pageData.flows.find((fl) => fl.startNodeId === f.id)?.name }}
      </div>
      <button
        v-else
        type="button"
        class="op-proto-flow-add"
        :style="{ left: `${f.rect.x}px`, top: `${f.rect.y - 22}px` }"
        title="Add flow starting here"
        @click.stop="addFlow(f.id)"
      >
        + Flow
      </button>
    </template>
  </div>
</template>
