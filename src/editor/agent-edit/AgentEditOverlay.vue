<script setup lang="ts">
// Visual feedback overlay for nodes edited by an MCP agent (spec 56 v2).
// GPU-only animations (transform, opacity, @property angle), zero cost when idle (v-if unmounted),
// pointer-events: none, pink orbiting border ring, dual shimmer waves, and floating sparkle pill.
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { Editor } from '@open-pencil/core'
import type { ViewportTransform } from '@open-pencil/core/geometry'
import { computeNodeScreenBox, type ScreenMarkerBox } from './geometry'
import {
  clearDocumentAgentEdits,
  getDocumentAgentEdits,
  getVisibleAgentEdits,
  markNodeDeleted,
  pruneDocumentAgentEdits,
  subscribeAgentEdits,
} from './store'
import { evaluateEntry, fadeInMs, fadeOutMs, nextTransitionDelayMs, type AgentEditPhase } from './timing'

const props = defineProps<{
  editor: Editor
  drawn?: ViewportTransform | null
}>()

const storeTick = ref(0)
const nowTick = ref(Date.now())
const reducedMotion = ref(false)
let timerId: number | null = null
let unsubscribe: (() => void) | null = null
let motionQuery: MediaQueryList | null = null

function updateReducedMotion(e?: MediaQueryListEvent) {
  reducedMotion.value = e ? e.matches : (motionQuery?.matches ?? false)
}

function clearTimer() {
  if (timerId !== null) {
    window.clearTimeout(timerId)
    timerId = null
  }
}

function scheduleNextTick() {
  clearTimer()
  const now = Date.now()
  const entries = getDocumentAgentEdits(props.editor)
  if (entries.length === 0) return

  const delay = nextTransitionDelayMs(entries, now, reducedMotion.value)
  if (delay === null) {
    pruneDocumentAgentEdits(props.editor, now, reducedMotion.value)
    return
  }

  timerId = window.setTimeout(() => {
    timerId = null
    const tickNow = Date.now()
    nowTick.value = tickNow
    pruneDocumentAgentEdits(props.editor, tickNow, reducedMotion.value)
    scheduleNextTick()
  }, delay)
}

function syncDeletedNodes() {
  const entries = getDocumentAgentEdits(props.editor)
  if (entries.length === 0) return
  const now = Date.now()
  for (const entry of entries) {
    if (entry.fadeOutStartAt !== null) continue
    if (!props.editor.graph.getNode(entry.nodeId)) {
      markNodeDeleted(props.editor, entry.nodeId, now, reducedMotion.value)
    }
  }
}

onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
    updateReducedMotion()
    motionQuery.addEventListener?.('change', updateReducedMotion)
  }

  unsubscribe = subscribeAgentEdits(props.editor, () => {
    storeTick.value += 1
    nowTick.value = Date.now()
    scheduleNextTick()
  })

  scheduleNextTick()
})

onUnmounted(() => {
  clearTimer()
  unsubscribe?.()
  unsubscribe = null
  motionQuery?.removeEventListener?.('change', updateReducedMotion)
  motionQuery = null
  clearDocumentAgentEdits(props.editor)
})

// React to deletions made by user, agent, or undo.
watch(
  () => props.editor.state.sceneVersion,
  () => {
    if (storeTick.value >= 0) syncDeletedNodes()
  },
)

interface RenderedMarker extends ScreenMarkerBox {
  phase: AgentEditPhase
  opacity: number
  transitionMs: number
}

const placement = computed<ViewportTransform>(() => {
  if (props.drawn) return props.drawn
  return {
    panX: props.editor.state.panX,
    panY: props.editor.state.panY,
    zoom: props.editor.state.zoom,
  }
})

const markers = computed<RenderedMarker[]>(() => {
  // Reactive dependencies
  storeTick.value
  nowTick.value
  props.editor.state.sceneVersion
  const currentPageId = props.editor.state.currentPageId
  const viewport = placement.value
  const viewportSize = props.editor.getViewportSize()
  const now = nowTick.value
  const reduced = reducedMotion.value

  const visible = getVisibleAgentEdits(props.editor, currentPageId, now, reduced)
  if (visible.length === 0) return []

  const result: RenderedMarker[] = []
  for (const entry of visible) {
    const evalResult = evaluateEntry(entry, now, reduced)
    if (evalResult.phase === 'expired') continue
    const box = computeNodeScreenBox(props.editor.graph, entry.nodeId, viewport, viewportSize)
    if (!box) continue
    result.push({
      ...box,
      phase: evalResult.phase,
      opacity: evalResult.opacity,
      transitionMs: evalResult.phase === 'fade-out' ? fadeOutMs(reduced) : fadeInMs(reduced),
    })
  }
  return result
})

function markerStyle(m: RenderedMarker) {
  const rotate = m.rotationDeg !== 0 ? ` rotate(${m.rotationDeg}deg)` : ''
  return {
    width: `${m.width}px`,
    height: `${m.height}px`,
    transform: `translate3d(${m.x}px, ${m.y}px, 0)${rotate}`,
    borderRadius: m.borderRadius > 0 ? `${m.borderRadius}px` : undefined,
    opacity: m.opacity,
    '--op-agent-stroke': `${m.strokeWidth}px`,
  } as Record<string, string | number | undefined>
}
</script>

<template>
  <div v-if="markers.length > 0" class="op-agent-edit-layer" aria-hidden="true">
    <div
      v-for="m in markers"
      :key="m.nodeId"
      class="op-agent-marker"
      :class="{
        'is-active': m.phase === 'active' || m.phase === 'fade-in',
        'is-fading-out': m.phase === 'fade-out',
        'is-badge-below': m.y < 32,
      }"
      :style="markerStyle(m)"
    >
      <div class="op-agent-outline" />
      <div class="op-agent-clip">
        <div class="op-agent-glow" />
        <div class="op-agent-shimmer op-agent-shimmer-a" />
        <div class="op-agent-shimmer op-agent-shimmer-b" />
      </div>
      <span class="op-agent-sparkle" aria-hidden="true">
        <svg class="op-agent-sparkle-main" width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
          <path d="M8 0.5C8.5 4.8 11.2 7.5 15.5 8C11.2 8.5 8.5 11.2 8 15.5C7.5 11.2 4.8 8.5 0.5 8C4.8 7.5 7.5 4.8 8 0.5Z" />
        </svg>
        <svg class="op-agent-sparkle-sub" width="7" height="7" viewBox="0 0 16 16" fill="currentColor">
          <path d="M8 1C8.6 5.2 10.8 7.4 15 8C10.8 8.6 8.6 10.8 8 15C7.4 10.8 5.2 8.6 1 8C5.2 7.4 7.4 5.2 8 1Z" />
        </svg>
      </span>
    </div>
  </div>
</template>
