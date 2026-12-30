<script setup lang="ts">
// Visual feedback overlay for nodes edited by an MCP agent (spec 56 v4).
// GPU-only animations (transform, opacity, @property angle), zero cost when idle (v-if unmounted),
// pointer-events: none, subtle Claude terracotta orbiting border, soft dual sheen, and bare 2-star sparkle.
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

const sparkleMetrics = computed(() => {
  const zoom = placement.value.zoom
  const size = Math.max(4, Math.min(28, 17 * zoom))
  const gap = Math.max(1, Math.min(4, 2 * zoom))
  const offset = size + gap
  return { size, gap, offset }
})

function markerStyle(m: RenderedMarker) {
  const rotate = m.rotationDeg !== 0 ? ` rotate(${m.rotationDeg}deg)` : ''
  const { size, offset } = sparkleMetrics.value
  return {
    width: `${m.width}px`,
    height: `${m.height}px`,
    transform: `translate3d(${m.x}px, ${m.y}px, 0)${rotate}`,
    borderRadius: m.borderRadius > 0 ? `${m.borderRadius}px` : undefined,
    opacity: m.opacity,
    '--op-agent-stroke': `${m.strokeWidth}px`,
    '--op-agent-sparkle-size': `${size}px`,
    '--op-agent-sparkle-offset': `${offset}px`,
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
        'is-badge-below': m.y < sparkleMetrics.offset + 4,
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
        <svg class="op-agent-sparkle-main" width="17" height="17" viewBox="0 0 24 24" fill="currentColor">
          <path d="M9.2 6.8C9.7 6.8 10.1 7.1 10.2 7.6C10.9 10.9 13.1 13.1 16.4 13.8C16.9 13.9 17.2 14.3 17.2 14.8C17.2 15.3 16.9 15.7 16.4 15.8C13.1 16.5 10.9 18.7 10.2 22C10.1 22.5 9.7 22.8 9.2 22.8C8.7 22.8 8.3 22.5 8.2 22C7.5 18.7 5.3 16.5 2 15.8C1.5 15.7 1.2 15.3 1.2 14.8C1.2 14.3 1.5 13.9 2 13.8C5.3 13.1 7.5 10.9 8.2 7.6C8.3 7.1 8.7 6.8 9.2 6.8Z" />
          <path d="M18.6 1.5C18.9 1.5 19.2 1.7 19.3 2.1C19.7 3.8 20.8 4.9 22.5 5.3C22.9 5.4 23.1 5.7 23.1 6C23.1 6.3 22.9 6.6 22.5 6.7C20.8 7.1 19.7 8.2 19.3 9.9C19.2 10.3 18.9 10.5 18.6 10.5C18.3 10.5 18 10.3 17.9 9.9C17.5 8.2 16.4 7.1 14.7 6.7C14.3 6.6 14.1 6.3 14.1 6C14.1 5.7 14.3 5.4 14.7 5.3C16.4 4.9 17.5 3.8 17.9 2.1C18 1.7 18.3 1.5 18.6 1.5Z" />
        </svg>
      </span>
    </div>
  </div>
</template>
