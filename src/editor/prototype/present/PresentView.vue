<script setup lang="ts">
// Fullscreen Presentation player for Spec 54 flows.
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { Editor } from '@open-pencil/core'
import { getCanvasKit } from '@open-pencil/core/canvaskit'
import { pngFormat } from '@open-pencil/core/io'
import {
  DEFAULT_OVERLAY_OPTIONS,
  FRAME_DEST_TYPES,
  isSafeLinkUrl,
  type PrototypeInteraction,
} from '../interactions'
import { readNodeInteractions, readPagePrototypeData } from '../persist'
import {
  closeTopOverlay,
  createPresentNavState,
  goBack,
  goForward,
  handlePresentEscape,
  navigateTo,
  openOverlay,
  swapOverlay,
  type PresentNavState,
} from './history'
import { EASING_CSS, effectiveAnimationType } from './transitions'
import {
  registerPresentController,
  unregisterPresentController,
  type PresentController,
} from './controller'

const props = defineProps<{
  editor: Editor
  mobile?: boolean
}>()

const emit = defineEmits<{
  close: []
}>()

const rootEl = ref<HTMLElement | null>(null)
const pageId = props.editor.state.currentPageId
const pageData = readPagePrototypeData(props.editor.graph, pageId)
const flows = pageData.flows
const rawBg = pageData.settings.backgroundColor
const backgroundColor = rawBg && rawBg.toUpperCase() !== '#FFFFFF' ? rawBg : undefined

const topFrames = props.editor.graph
  .getChildren(pageId)
  .filter((n) => FRAME_DEST_TYPES.has(n.type))
const firstStartId = flows[0]?.startNodeId ?? topFrames[0]?.id ?? ''
const noticeText = ref<string | null>(
  flows.length === 0 && firstStartId ? 'No flow defined; starting at the first frame.' : null,
)

const nav = ref<PresentNavState>(createPresentNavState(firstStartId))
const selectedFlowId = ref(flows[0]?.id ?? '')
const zoomMode = ref<'fit' | 'actual'>('fit')
const chromeVisible = ref(true)
const controlsAwake = ref(true)
const showHotspots = ref(false)
const pendingLink = ref<string | null>(null)
const confirmedLinks = new Set<string>()
const frameImages = ref<Record<string, string>>({})
const animating = ref(false)
const transitionStyle = ref<Record<string, string>>({})
// Per-player variable mode overlay (Spec 58 G); reset on restart, never mutates document variables.
const playerVariableModes = new Map<string, string>()

let fadeTimer: number | null = null
let noticeTimer: number | null = null
let hotspotTimer: number | null = null
let delayTimers: number[] = []
let animTimer: number | null = null

const currentFrame = computed(() => props.editor.graph.getNode(nav.value.currentFrameId) ?? null)

interface Hotspot {
  nodeId: string
  x: number
  y: number
  w: number
  h: number
  interactions: PrototypeInteraction[]
}

function collectHotspots(frameId: string): Hotspot[] {
  const frame = props.editor.graph.getNode(frameId)
  if (!frame) return []
  const origin = props.editor.graph.getAbsolutePosition(frameId)
  const out: Hotspot[] = []
  const walk = (id: string) => {
    const node = props.editor.graph.getNode(id)
    if (!node || !node.visible) return
    const list = readNodeInteractions(props.editor.graph, id)
    if (list.length > 0) {
      const pos = props.editor.graph.getAbsolutePosition(id)
      out.push({
        nodeId: id,
        x: pos.x - origin.x,
        y: pos.y - origin.y,
        w: node.width,
        h: node.height,
        interactions: list,
      })
    }
    for (const childId of node.childIds) walk(childId)
  }
  walk(frameId)
  return out.reverse() // top-most z-order first
}

const hotspots = computed(() => (currentFrame.value ? collectHotspots(currentFrame.value.id) : []))

async function ensureFrameImage(frameId: string) {
  if (frameImages.value[frameId]) return
  const node = props.editor.graph.getNode(frameId)
  if (!node) return
  try {
    const ck = await getCanvasKit()
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1))
    const res = await pngFormat.exportContent!({ graph: props.editor.graph, target: { scope: 'node', nodeId: frameId } }, { scale: dpr }, { canvasKit: ck, renderer: props.editor.renderer ?? undefined })
    const bytes = typeof res.data === 'string' ? new TextEncoder().encode(res.data) : res.data
    if (bytes) {
      const url = URL.createObjectURL(new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], { type: 'image/png' }))
      frameImages.value = { ...frameImages.value, [frameId]: url }
    }
  } catch (e) {
    console.error('[openpencil] present render failed', e)
  }
}

function clearDelayTimers() {
  for (const t of delayTimers) window.clearTimeout(t)
  delayTimers = []
}

function scheduleDelays(frameId: string) {
  clearDelayTimers()
  for (const spot of collectHotspots(frameId)) {
    for (const ix of spot.interactions) {
      if (ix.trigger.type === 'AFTER_DELAY') {
        const ms = Math.max(0, ix.trigger.delayMs ?? 1000)
        delayTimers.push(window.setTimeout(() => runInteraction(ix), ms))
      }
    }
  }
}

function runInteraction(ix: PrototypeInteraction) {
  const act = ix.action
  const animType = effectiveAnimationType(ix.animation.type, ix.animation.durationMs)
  if (animating.value && act.type !== 'CLOSE_OVERLAY') return

  if (act.type === 'BACK') {
    nav.value = goBack(nav.value)
    return
  }
  if (act.type === 'CLOSE_OVERLAY') {
    if (animTimer !== null) window.clearTimeout(animTimer)
    animating.value = false
    nav.value = closeTopOverlay(nav.value)
    return
  }
  if (act.type === 'OPEN_LINK') {
    if (props.mobile) return
    if (!isSafeLinkUrl(act.url)) return
    if (confirmedLinks.has(act.url!)) {
      window.open(act.url!, '_blank', 'noopener,noreferrer')
    } else {
      pendingLink.value = act.url!
    }
    return
  }
  if (act.type === 'SET_VARIABLE_MODE') {
    if (act.collectionId && act.modeId) {
      playerVariableModes.set(act.collectionId, act.modeId)
    }
    return
  }
  if (!act.destinationId || !props.editor.graph.getNode(act.destinationId)) return

  void ensureFrameImage(act.destinationId)
  if (act.type === 'OPEN_OVERLAY') {
    const ov = act.overlay ?? DEFAULT_OVERLAY_OPTIONS
    nav.value = openOverlay(nav.value, { frameId: act.destinationId, ...ov })
    return
  }
  if (act.type === 'SWAP_OVERLAY') {
    const ov = act.overlay ?? DEFAULT_OVERLAY_OPTIONS
    nav.value = swapOverlay(nav.value, { frameId: act.destinationId, ...ov })
    return
  }
  if (act.type === 'NAVIGATE' || act.type === 'SCROLL_TO') {
    if (animType !== 'INSTANT') {
      animating.value = true
      const easing = EASING_CSS[ix.animation.easing] ?? 'ease-out'
      transitionStyle.value = {
        transition: `opacity ${ix.animation.durationMs}ms ${easing}, transform ${ix.animation.durationMs}ms ${easing}`,
        opacity: animType === 'DISSOLVE' || animType === 'SMART_ANIMATE' ? '0.6' : '1',
      }
      if (animTimer !== null) window.clearTimeout(animTimer)
      animTimer = window.setTimeout(() => {
        transitionStyle.value = {}
        animating.value = false
      }, ix.animation.durationMs)
    }
    nav.value = navigateTo(nav.value, act.destinationId)
  }
}

// Runs every matching interaction in array order (Spec 58 J).
// Note: ON_DRAG, WHILE_HOVERING, WHILE_PRESSING have no Present handlers yet; SCROLL_TO navigates until P1 scroll viewports ship.
function triggerEvent(spot: Hotspot, trigger: PrototypeInteraction['trigger']['type']) {
  for (const ix of spot.interactions) {
    if (ix.trigger.type === trigger) {
      runInteraction(ix)
    }
  }
}

function confirmLink(open: boolean) {
  const url = pendingLink.value
  pendingLink.value = null
  if (open && url && isSafeLinkUrl(url)) {
    confirmedLinks.add(url)
    window.open(url, '_blank', 'noopener,noreferrer')
  }
}

function flashHotspots() {
  showHotspots.value = true
  if (hotspotTimer !== null) window.clearTimeout(hotspotTimer)
  hotspotTimer = window.setTimeout(() => {
    showHotspots.value = false
  }, 1000)
}

function isCompactViewport(): boolean {
  return Boolean(props.mobile) || window.innerWidth <= 640
}

function wakeControls() {
  controlsAwake.value = true
  if (fadeTimer !== null) window.clearTimeout(fadeTimer)
  if (isCompactViewport()) return
  fadeTimer = window.setTimeout(() => {
    controlsAwake.value = false
  }, 2000)
}

function switchFlow(flowId: string) {
  const f = flows.find((x) => x.id === flowId)
  if (!f) return
  selectedFlowId.value = flowId
  playerVariableModes.clear()
  nav.value = createPresentNavState(f.startNodeId)
}

function restartFlow() {
  const startId = flows.find((f) => f.id === selectedFlowId.value)?.startNodeId ?? firstStartId
  playerVariableModes.clear()
  nav.value = createPresentNavState(startId)
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    if (pendingLink.value) {
      pendingLink.value = null
      return
    }
    const res = handlePresentEscape(nav.value)
    nav.value = res.state
    if (res.exit) emit('close')
    return
  }
  const hasMod = event.metaKey || event.ctrlKey || event.altKey
  const target = event.target as HTMLElement | null
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return
  if (!hasMod && event.key === '\\') {
    event.preventDefault()
    event.stopPropagation()
    chromeVisible.value = !chromeVisible.value
    return
  }
  if (!hasMod && (event.key === 'r' || event.key === 'R')) {
    event.preventDefault()
    event.stopPropagation()
    restartFlow()
    return
  }
  if (!hasMod && event.shiftKey && (event.key === ')' || event.code === 'Digit0')) {
    event.preventDefault()
    event.stopPropagation()
    zoomMode.value = 'fit'
    return
  }
  if (!hasMod && event.shiftKey && (event.key === '!' || event.code === 'Digit1')) {
    event.preventDefault()
    event.stopPropagation()
    zoomMode.value = 'actual'
    return
  }
  if (hasMod) return
  for (const spot of hotspots.value) {
    for (const ix of spot.interactions) {
      if (ix.trigger.type === 'KEY' && ix.trigger.key && ix.trigger.key.toLowerCase() === event.key.toLowerCase()) {
        event.preventDefault()
        event.stopPropagation()
        runInteraction(ix)
        return
      }
    }
  }
}

watch(() => nav.value.currentFrameId, (id) => {
  void ensureFrameImage(id)
  scheduleDelays(id)
}, { immediate: true })

const controller: PresentController = {
  open(flowId?: string) {
    if (flowId) {
      const f = flows.find((x) => x.id === flowId)
      if (f) {
        selectedFlowId.value = flowId
        nav.value = createPresentNavState(f.startNodeId)
      }
    } else {
      restartFlow()
    }
    return {
      running: true,
      flowId: selectedFlowId.value || null,
      currentFrameId: nav.value.currentFrameId,
    }
  },
  close() {
    emit('close')
  },
  back() {
    const prev = nav.value.currentFrameId
    nav.value = goBack(nav.value)
    return { moved: nav.value.currentFrameId !== prev, currentFrameId: nav.value.currentFrameId }
  },
  forward() {
    const prev = nav.value.currentFrameId
    nav.value = goForward(nav.value)
    return { moved: nav.value.currentFrameId !== prev, currentFrameId: nav.value.currentFrameId }
  },
  restart() {
    restartFlow()
    return { currentFrameId: nav.value.currentFrameId }
  },
  switchFlow(flowId: string) {
    switchFlow(flowId)
    return { flowId: selectedFlowId.value, currentFrameId: nav.value.currentFrameId }
  },
  setControlsVisible(visible: boolean) {
    chromeVisible.value = visible
    return { visible: chromeVisible.value }
  },
  state() {
    return {
      running: true,
      flowId: selectedFlowId.value || undefined,
      currentFrameId: nav.value.currentFrameId || undefined,
      overlayStack: nav.value.overlays.map((o) => o.frameId),
      canGoBack: nav.value.backStack.length > 0,
      canGoForward: nav.value.forwardStack.length > 0,
    }
  },
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown, { capture: true })
  registerPresentController(props.editor, controller)
  wakeControls()
  rootEl.value?.focus({ preventScroll: true })
  if (noticeText.value) {
    noticeTimer = window.setTimeout(() => {
      noticeText.value = null
    }, 3000)
  }
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown, { capture: true })
  unregisterPresentController(props.editor, controller)
  clearDelayTimers()
  if (fadeTimer !== null) window.clearTimeout(fadeTimer)
  if (noticeTimer !== null) window.clearTimeout(noticeTimer)
  if (hotspotTimer !== null) window.clearTimeout(hotspotTimer)
  if (animTimer !== null) window.clearTimeout(animTimer)
  for (const url of Object.values(frameImages.value)) URL.revokeObjectURL(url)
})
</script>

<template>
  <div
    ref="rootEl"
    tabindex="-1"
    class="op-present-root"
    :class="{ 'is-actual': zoomMode === 'actual', 'is-mobile': Boolean(mobile) }"
    role="dialog"
    aria-modal="true"
    :style="backgroundColor ? { backgroundColor } : undefined"
    @pointermove="wakeControls"
    @click="flashHotspots"
  >
    <div v-if="noticeText" class="op-present-toast" role="status" aria-live="polite" @click.stop="noticeText = null">
      {{ noticeText }}
    </div>
    <div v-if="currentFrame" class="op-present-stage" :class="{ 'is-actual': zoomMode === 'actual' }">
      <div
        class="op-present-frame"
        :style="{
          width: `${currentFrame.width}px`,
          height: `${currentFrame.height}px`,
          ...transitionStyle,
        }"
      >
        <img v-if="frameImages[currentFrame.id]" :src="frameImages[currentFrame.id]" :alt="currentFrame.name" class="op-present-img" />
        <button
          v-for="spot in hotspots"
          :key="spot.nodeId"
          type="button"
          class="op-present-hotspot"
          :class="{ 'is-flashing': showHotspots }"
          :style="{
            left: `${spot.x}px`,
            top: `${spot.y}px`,
            width: `${spot.w}px`,
            height: `${spot.h}px`,
          }"
          @click.stop="triggerEvent(spot, 'ON_CLICK')"
          @pointerenter="triggerEvent(spot, 'MOUSE_ENTER')"
          @pointerleave="triggerEvent(spot, 'MOUSE_LEAVE')"
          @pointerdown="triggerEvent(spot, 'MOUSE_DOWN')"
          @pointerup="triggerEvent(spot, 'MOUSE_UP')"
        />
      </div>
    </div>

    <div v-if="nav.overlays.length > 0" class="op-present-overlays">
      <div
        v-for="(ov, i) in nav.overlays"
        :key="`${ov.frameId}:${i}`"
        class="op-present-overlay-backdrop"
        :style="{ backgroundColor: ov.dimColor, opacity: ov.dimOpacity }"
        @click.stop="ov.closeOnOutside && (nav = closeTopOverlay(nav))"
      />
      <div class="op-present-overlay-card" @click.stop>
        <img v-if="frameImages[nav.overlays[nav.overlays.length - 1].frameId]" :src="frameImages[nav.overlays[nav.overlays.length - 1].frameId]" alt="Overlay" />
      </div>
    </div>

    <div v-if="pendingLink" class="op-present-confirm" @click.stop>
      <div class="op-present-confirm-box">
        <p>Open this link in your browser?</p>
        <code>{{ pendingLink }}</code>
        <div class="op-present-confirm-actions">
          <button type="button" @click="confirmLink(false)">Cancel</button>
          <button type="button" class="is-primary" @click="confirmLink(true)">Open link</button>
        </div>
      </div>
    </div>

    <div v-if="chromeVisible" class="op-present-controls" :class="{ 'is-hidden': !controlsAwake }" @click.stop>
      <select v-if="flows.length > 1" aria-label="Flow" data-tooltip-position="top" :value="selectedFlowId" @change="(e) => switchFlow((e.target as HTMLSelectElement).value)">
        <option v-for="f in flows" :key="f.id" :value="f.id">{{ f.name }}</option>
      </select>
      <button type="button" :disabled="nav.backStack.length === 0" aria-label="Back" data-tooltip-position="top" @click="nav = goBack(nav)">←</button>
      <button type="button" :disabled="nav.forwardStack.length === 0" aria-label="Forward" data-tooltip-position="top" @click="nav = goForward(nav)">→</button>
      <button type="button" aria-label="Restart (R)" data-tooltip-position="top" @click="restartFlow">Restart</button>
      <button type="button" aria-label="Toggle Fit or 100%" data-tooltip-position="top" @click="zoomMode = zoomMode === 'fit' ? 'actual' : 'fit'">{{ zoomMode === 'fit' ? 'Fit' : '100%' }}</button>
      <button type="button" aria-label="Exit Present (Esc)" data-tooltip-position="top" @click="emit('close')">×</button>
    </div>
  </div>
</template>
