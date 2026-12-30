<script setup lang="ts">
// Fullscreen Presentation player for Spec 54/59 flows.
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { Editor } from '@open-pencil/core'
import { getCanvasKit } from '@open-pencil/core/canvaskit'
import { pngFormat } from '@open-pencil/core/io'
import {
  DEFAULT_OVERLAY_OPTIONS,
  FRAME_DEST_TYPES,
  isSafeLinkUrl,
  type PrototypeAction,
  type PrototypeInteraction,
} from '../interactions'
import {
  readNodeInteractions,
  readOverflowDirection,
  readPagePrototypeData,
} from '../persist'
import {
  frameLayerGraph,
  frameLayers,
  liftableSets,
  nodeShift,
  pinFor,
  pinnedChildren,
  pinShift,
  type PinnedNode,
} from './layers'
import { resolvePresentation } from './defaults'
import { findInvalidatedFrameIds } from './reload'
import { protoError } from '../mcp/validate'
import {
  closeTopOverlay,
  createPresentNavState,
  goBack,
  goForward,
  handlePresentEscape,
  navigateTo,
  openOverlay,
  navMoved,
  setFrameScroll,
  swapOverlay,
  type PresentNavState,
} from './history'
import {
  computeFramePlacement,
  computeScrollToOffset,
  createPresentSessionState,
  detectOnScrollTriggers,
  evaluateCondition,
  resolveEffectiveOverflow,
  setSessionVariableMode,
} from './runtime'
import { presentVariableValues, projectSessionGraph } from './session-graph'
import { EASING_CSS, effectiveAnimationType } from './transitions'
import {
  registerPresentController,
  unregisterPresentController,
  type PresentController,
  type PresentScreenshotOptions,
  type PresentScreenshotResult,
  type PresentTapResult,
} from './controller'

const props = defineProps<{
  editor: Editor
  mobile?: boolean
}>()

const emit = defineEmits<{
  close: []
}>()

const rootEl = ref<HTMLElement | null>(null)
const stageEl = ref<HTMLElement | null>(null)
const viewportEl = ref<HTMLElement | null>(null)
const stageSize = ref<{ w: number; h: number }>({ w: 0, h: 0 })
const pageId = props.editor.state.currentPageId
const graphRev = ref(0)

const pageData = computed(() => {
  void graphRev.value
  return readPagePrototypeData(props.editor.graph, pageId)
})
const flows = computed(() => pageData.value.flows)
const topFrames = computed(() => {
  void graphRev.value
  return props.editor.graph
    .getChildren(pageId)
    .filter((n) => FRAME_DEST_TYPES.has(n.type))
})
const firstStartId = computed(() => flows.value[0]?.startNodeId ?? topFrames.value[0]?.id ?? '')

const nav = ref<PresentNavState>(createPresentNavState(firstStartId.value))
const selectedFlowId = ref(flows.value[0]?.id ?? '')
const zoomMode = ref<'fit' | 'actual'>('fit')
const chromeVisible = ref(true)
const controlsAwake = ref(true)
const showHotspots = ref(false)
const pendingLink = ref<string | null>(null)
const confirmedLinks = new Set<string>()
const frameImages = ref<Record<string, string>>({})
// Extra images for frames with FIXED / STICKY_SCROLLS children, keyed by frame id.
/** A frame's images when it has pinned children: one base per set of lifted nodes, keyed by their ids. */
type FrameParts = { bases: Record<string, string>; pins: Record<string, string> }
const frameParts = ref<Record<string, FrameParts>>({})
const animating = ref(false)
const transitionStyle = ref<Record<string, string>>({})
// Per-player variable & mode session state (Spec 64 §3/§7); reset on restart, never mutates document.
let session = createPresentSessionState(props.editor.graph)
const sessionRev = ref(0)

const resolved = computed(() => {
  void graphRev.value
  return resolvePresentation(
    props.editor.graph,
    pageId,
    pageData.value,
    selectedFlowId.value || undefined,
  )
})
const backgroundColor = computed(() => resolved.value.backdropColor ?? undefined)

const noticeText = ref<string | null>(
  flows.value.length === 0 && firstStartId.value ? 'No flow defined; starting at the first frame.' : null,
)

let fadeTimer: number | null = null
let noticeTimer: number | null = null
let hotspotTimer: number | null = null
let delayTimers: number[] = []
let animTimer: number | null = null
let reloadTimer: number | null = null
let resizeObserver: ResizeObserver | null = null
const dirtyNodeIds = new Set<string>()
let unsubEvents: Array<() => void> = []

function showNotice(text: string) {
  noticeText.value = text
  if (noticeTimer !== null) window.clearTimeout(noticeTimer)
  noticeTimer = window.setTimeout(() => {
    noticeText.value = null
  }, 3000)
}

// A string, so that scrolling (which also replaces `nav`) does not rebuild the view graph.
const shownFrameIds = computed(() =>
  [nav.value.currentFrameId, ...nav.value.overlays.map((o) => o.frameId)].join(' '),
)

/** The document as the session shows it: the document itself until a variable, mode or variant changes. */
const viewGraph = computed(() => {
  void graphRev.value
  void sessionRev.value
  return projectSessionGraph(props.editor.graph, shownFrameIds.value.split(' '), session)
})

const currentFrame = computed(() => {
  void graphRev.value
  return viewGraph.value.getNode(nav.value.currentFrameId) ?? null
})

const viewport = computed(() => {
  const d = resolved.value.device
  if (typeof d.width === 'number' && d.width > 0 && typeof d.height === 'number' && d.height > 0) {
    return { width: d.width, height: d.height }
  }
  return {
    width: currentFrame.value?.width ?? 0,
    height: currentFrame.value?.height ?? 0,
  }
})

const hasDeviceViewport = computed(() => {
  const d = resolved.value.device
  return typeof d.width === 'number' && d.width > 0 && typeof d.height === 'number' && d.height > 0
})

const scale = computed(() => {
  if (zoomMode.value === 'actual') return 1
  const vp = viewport.value
  if (vp.width <= 0 || vp.height <= 0) return 1
  const availW = stageSize.value.w
  const availH = stageSize.value.h
  if (availW <= 0 || availH <= 0) return 1
  return Math.min(1, availW / vp.width, availH / vp.height)
})

/**
 * The part of the device screen that is on screen. At 100% a pane smaller than the device shows less than all of
 * it, and the screen then scrolls inside that part, so its top stays reachable and pinned layers stay in sight.
 */
const screenViewport = computed(() => {
  const { width, height } = viewport.value
  const { w, h } = stageSize.value
  if (zoomMode.value !== 'actual' || w <= 0 || h <= 0) return { width, height }
  return { width: Math.min(width, w), height: Math.min(height, h) }
})

interface Hotspot {
  nodeId: string
  name: string
  x: number
  y: number
  w: number
  h: number
  interactions: PrototypeInteraction[]
}

function collectHotspots(frameId: string): Hotspot[] {
  const graph = viewGraph.value
  const frame = graph.getNode(frameId)
  if (!frame) return []
  const origin = graph.getAbsolutePosition(frameId)
  const out: Hotspot[] = []
  const walk = (id: string) => {
    const node = graph.getNode(id)
    if (!node || !node.visible) return
    const list = readNodeInteractions(graph, id)
    if (list.length > 0) {
      const pos = graph.getAbsolutePosition(id)
      out.push({
        nodeId: id,
        name: node.name,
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

const pins = computed(() => {
  void graphRev.value
  return currentFrame.value ? pinnedChildren(viewGraph.value, currentFrame.value.id, screenViewport.value) : []
})

const frameScrolls = computed(() => currentOverflowDirection.value !== 'NONE')
const layering = computed(() => frameLayers(pins.value, currentScrollOffset.value, frameScrolls.value))

// Falls back to the whole-frame image until every layer of the split has been drawn.
const layerImages = computed(() => {
  const id = currentFrame.value?.id
  if (!id || !frameImages.value[id]) return []
  const flat = [{ key: id, url: frameImages.value[id], x: 0, y: 0 }]
  const parts = frameParts.value[id]
  if (!layering.value.split || !parts) return flat
  const images = layering.value.layers.map(({ nodeId, x, y }) => ({
    key: nodeId ?? id,
    url: nodeId ? parts.pins[nodeId] : parts.bases[layering.value.lifted.join(' ')],
    x,
    y,
  }))
  return images.every((image) => image.url) ? images : flat
})

// A hotspot on or inside a pinned node follows it; `pinned` marks one painted above the scrolling layers.
const hotspots = computed(() => {
  void graphRev.value
  void sessionRev.value
  if (!currentFrame.value) return []
  return collectHotspots(currentFrame.value.id).map((spot) => {
    const shift = nodeShift(viewGraph.value, pins.value, spot.nodeId, currentScrollOffset.value)
    const pin = pinFor(viewGraph.value, pins.value, spot.nodeId)
    const pinned = pin !== undefined && layering.value.lifted.includes(pin.nodeId)
    return { ...spot, x: spot.x + shift.x, y: spot.y + shift.y, pinned }
  })
})

// A lifted node covers the layers under it, so their hotspots must not take its clicks.
const pinBlockers = computed(() =>
  pins.value.flatMap((pin) => {
    const shift = pinShift(pin, currentScrollOffset.value)
    const node = viewGraph.value.getNode(pin.nodeId)
    // Only a painted node covers anything; a bare container lets clicks through.
    const painted = node?.fills.some((fill) => fill.visible)
    if (!node || !painted || !layering.value.lifted.includes(pin.nodeId)) return []
    return [{ key: pin.nodeId, x: pin.x + shift.x, y: pin.y + shift.y, w: node.width, h: node.height }]
  }),
)

const currentOverflowDirection = computed(() => {
  void graphRev.value
  if (!currentFrame.value) return 'NONE'
  return resolveEffectiveOverflow(
    readOverflowDirection(viewGraph.value, currentFrame.value.id),
    currentFrame.value.width,
    currentFrame.value.height,
    screenViewport.value.width,
    screenViewport.value.height,
  )
})

const framePlacement = computed(() => {
  if (!currentFrame.value) {
    return { x: 0, y: 0, anchorX: 'center' as const, anchorY: 'center' as const, overflowX: false, overflowY: false }
  }
  return computeFramePlacement(
    currentFrame.value.width,
    currentFrame.value.height,
    screenViewport.value.width,
    screenViewport.value.height,
  )
})

const viewportOverflowsX = computed(
  () => currentOverflowDirection.value === 'HORIZONTAL' || currentOverflowDirection.value === 'BOTH',
)
const viewportOverflowsY = computed(
  () => currentOverflowDirection.value === 'VERTICAL' || currentOverflowDirection.value === 'BOTH',
)

const currentScrollOffset = computed(() =>
  currentFrame.value ? (nav.value.scroll[currentFrame.value.id] ?? { x: 0, y: 0 }) : { x: 0, y: 0 },
)

const topOverlayId = computed(() =>
  nav.value.overlays.length > 0 ? nav.value.overlays[nav.value.overlays.length - 1].frameId : null,
)

const topOverlayHotspots = computed(() => {
  void graphRev.value
  return topOverlayId.value ? collectHotspots(topOverlayId.value) : []
})

async function exportFrameBytes(
  frameId: string,
  exportScale: number,
  graph = props.editor.graph,
): Promise<Uint8Array | null> {
  const node = graph.getNode(frameId)
  if (!node || node.width <= 0 || node.height <= 0) return null
  const ck = await getCanvasKit()
  const res = await pngFormat.exportContent!(
    { graph, target: { scope: 'node', nodeId: frameId } },
    { scale: exportScale },
    { canvasKit: ck, renderer: props.editor.renderer ?? undefined },
  )
  const bytes = typeof res.data === 'string' ? new TextEncoder().encode(res.data) : res.data
  return bytes ?? null
}

function exportLayerBytes(
  graph: typeof props.editor.graph,
  frameId: string,
  exportScale: number,
  lifted: string[],
  only: string | null,
) {
  return exportFrameBytes(frameId, exportScale, frameLayerGraph(graph, frameId, lifted, only))
}

function pngUrl(bytes: Uint8Array): string {
  return URL.createObjectURL(
    new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
      type: 'image/png',
    }),
  )
}

function revokeParts(parts: FrameParts | undefined) {
  if (!parts) return
  for (const url of [...Object.values(parts.bases), ...Object.values(parts.pins)]) URL.revokeObjectURL(url)
}

function setFrameParts(frameId: string, parts: FrameParts | undefined) {
  revokeParts(frameParts.value[frameId])
  const next = { ...frameParts.value }
  if (parts) next[frameId] = parts
  else delete next[frameId]
  frameParts.value = next
}

async function renderFrameParts(graph: typeof props.editor.graph, frameId: string, exportScale: number) {
  const pinned = pinnedChildren(graph, frameId, screenViewport.value)
  if (pinned.length === 0) return undefined
  const bases: Record<string, string> = {}
  for (const lifted of liftableSets(pinned)) {
    const bytes = await exportLayerBytes(graph, frameId, exportScale, lifted, null)
    if (bytes) bases[lifted.join(' ')] = pngUrl(bytes)
  }
  const pins: Record<string, string> = {}
  for (const { nodeId } of pinned) {
    const bytes = await exportLayerBytes(graph, frameId, exportScale, [], nodeId)
    if (bytes) pins[nodeId] = pngUrl(bytes)
  }
  return { bases, pins }
}

// The newest render of each frame wins: an older one may show a session state that is gone.
const renderSeq = new Map<string, number>()

async function ensureFrameImage(frameId: string, force = false) {
  if (!force && frameImages.value[frameId]) return
  if (!props.editor.graph.getNode(frameId)) return
  const seq = (renderSeq.get(frameId) ?? 0) + 1
  renderSeq.set(frameId, seq)
  const rev = sessionRev.value
  try {
    const graph = projectSessionGraph(props.editor.graph, [frameId], session)
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1))
    const bytes = await exportFrameBytes(frameId, dpr, graph)
    if (bytes) {
      const parts = await renderFrameParts(graph, frameId, dpr)
      if (renderSeq.get(frameId) !== seq || sessionRev.value !== rev) {
        revokeParts(parts)
        // Nothing newer is drawing this frame, so draw it again as the session is now.
        if (renderSeq.get(frameId) === seq) void ensureFrameImage(frameId, true)
        return
      }
      const nextUrl = pngUrl(bytes)
      const prevUrl = frameImages.value[frameId]
      setFrameParts(frameId, parts)
      frameImages.value = { ...frameImages.value, [frameId]: nextUrl }
      if (prevUrl && prevUrl !== nextUrl) {
        URL.revokeObjectURL(prevUrl)
      }
    }
  } catch (e) {
    console.error('[openpencil] present render failed', e)
  }
}

// A session change can repaint any frame: redraw the ones on screen and forget the rest.
watch(sessionRev, () => {
  const shown = new Set(shownFrameIds.value.split(' '))
  const next = { ...frameImages.value }
  for (const frameId of Object.keys(next)) {
    if (shown.has(frameId)) continue
    URL.revokeObjectURL(next[frameId])
    delete next[frameId]
    setFrameParts(frameId, undefined)
  }
  frameImages.value = next
  for (const frameId of shown) void ensureFrameImage(frameId, true)
})

function flushLiveReload() {
  const touched = Array.from(dirtyNodeIds)
  dirtyNodeIds.clear()
  graphRev.value++

  // Structural check: selected flow removed
  const currentFlows = flows.value
  if (selectedFlowId.value && !currentFlows.some((f) => f.id === selectedFlowId.value)) {
    const nextFlow = currentFlows[0]
    selectedFlowId.value = nextFlow?.id ?? ''
    nav.value = createPresentNavState(nextFlow?.startNodeId ?? firstStartId.value)
    showNotice('Flow removed; switched to the first flow.')
  } else if (nav.value.currentFrameId && !props.editor.graph.getNode(nav.value.currentFrameId)) {
    // Structural check: current frame removed
    const startId = currentFlows.find((f) => f.id === selectedFlowId.value)?.startNodeId ?? firstStartId.value
    nav.value = createPresentNavState(startId)
    showNotice('Frame removed; flow restarted.')
  }

  // Structural check: overlay frame removed -> pop it and everything above it
  const firstMissingOv = nav.value.overlays.findIndex((o) => !props.editor.graph.getNode(o.frameId))
  if (firstMissingOv !== -1) {
    nav.value = { ...nav.value, overlays: nav.value.overlays.slice(0, firstMissingOv) }
  }

  // Invalidate cached frame images for touched frames/subtrees
  const activeIds = new Set<string>()
  if (nav.value.currentFrameId) activeIds.add(nav.value.currentFrameId)
  for (const ov of nav.value.overlays) activeIds.add(ov.frameId)

  const cachedIds = Object.keys(frameImages.value)
  const nextCache = { ...frameImages.value }
  let cacheChanged = false
  const invalidated = new Set(findInvalidatedFrameIds(props.editor.graph, cachedIds, touched))
  for (const frameId of cachedIds) {
    if (!props.editor.graph.getNode(frameId)) {
      URL.revokeObjectURL(nextCache[frameId])
      delete nextCache[frameId]
      setFrameParts(frameId, undefined)
      cacheChanged = true
      continue
    }
    if (!invalidated.has(frameId)) continue
    if (activeIds.has(frameId)) {
      // Keep old image on screen until replacement export finishes (no flicker)
      void ensureFrameImage(frameId, true)
    } else {
      URL.revokeObjectURL(nextCache[frameId])
      delete nextCache[frameId]
      setFrameParts(frameId, undefined)
      cacheChanged = true
    }
  }
  if (cacheChanged) frameImages.value = nextCache

  if (nav.value.currentFrameId && !frameImages.value[nav.value.currentFrameId]) {
    void ensureFrameImage(nav.value.currentFrameId)
  }
  for (const ov of nav.value.overlays) {
    if (!frameImages.value[ov.frameId]) void ensureFrameImage(ov.frameId)
  }
}

function scheduleLiveReload(...nodeIds: Array<string | null | undefined>) {
  for (const id of nodeIds) {
    if (id) dirtyNodeIds.add(id)
  }
  if (reloadTimer !== null) window.clearTimeout(reloadTimer)
  reloadTimer = window.setTimeout(() => {
    reloadTimer = null
    flushLiveReload()
  }, 150)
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
        delayTimers.push(window.setTimeout(() => runInteraction(ix, spot.nodeId), ms))
      }
    }
  }
}

function executeAction(
  act: PrototypeAction,
  sourceNodeId: string,
  ix: PrototypeInteraction,
  options?: { suppressWindowOpen?: boolean },
): boolean {
  const animType = effectiveAnimationType(ix.animation.type, ix.animation.durationMs)
  if (animating.value && act.type !== 'CLOSE_OVERLAY') return false

  if (act.type === 'BACK') {
    nav.value = goBack(nav.value)
    return true
  }
  if (act.type === 'CLOSE_OVERLAY') {
    if (animTimer !== null) window.clearTimeout(animTimer)
    animating.value = false
    nav.value = closeTopOverlay(nav.value)
    return true
  }
  if (act.type === 'OPEN_LINK') {
    if (props.mobile) return false
    if (!isSafeLinkUrl(act.url)) return false
    if (!options?.suppressWindowOpen && confirmedLinks.has(act.url!)) {
      window.open(act.url!, '_blank', 'noopener,noreferrer')
    } else {
      pendingLink.value = act.url!
    }
    return true
  }
  if (act.type === 'SET_VARIABLE_MODE') {
    if (act.collectionId && act.modeId) {
      const scopeFrameId = act.scopeFrameId ?? nav.value.currentFrameId
      setSessionVariableMode(session, act.collectionId, act.modeId, scopeFrameId)
      sessionRev.value++
    }
    return true
  }
  if (act.type === 'SET_VARIABLE') {
    if (act.variable) {
      session.variables[act.variable.variableId] = act.variable.value
      session.assignedVariables.add(act.variable.variableId)
      sessionRev.value++
    }
    return true
  }
  if (act.type === 'CHANGE_TO') {
    if (act.componentId && sourceNodeId) {
      session.instanceOverrides.set(sourceNodeId, act.componentId)
      sessionRev.value++
    }
    return true
  }
  if (act.type === 'CONDITIONAL') {
    if (!act.condition) return false
    // Compare what the current frame shows: its active modes, as get_state reports them.
    const variables = presentVariableValues(props.editor.graph, nav.value.currentFrameId, session)
    const branch = evaluateCondition({ variables }, act.condition)
      ? (act.ifActions ?? [])
      : (act.elseActions ?? [])
    let any = false
    for (const sub of branch) {
      if (executeAction(sub, sourceNodeId, ix, options)) any = true
    }
    return any
  }
  if (!act.destinationId || !props.editor.graph.getNode(act.destinationId)) return false

  if (act.type === 'SCROLL_TO') {
    // Spec 64 §1: SCROLL_TO updates scroll offset only; never changes currentFrameId or nav stack.
    const frameId = nav.value.currentFrameId
    const frameNode = viewGraph.value.getNode(frameId)
    const overflow = frameNode
      ? resolveEffectiveOverflow(
          readOverflowDirection(viewGraph.value, frameId),
          frameNode.width,
          frameNode.height,
          screenViewport.value.width,
          screenViewport.value.height,
        )
      : readOverflowDirection(viewGraph.value, frameId)
    const nextOffset = computeScrollToOffset(
      viewGraph.value,
      frameId,
      act.destinationId,
      screenViewport.value.width,
      screenViewport.value.height,
      overflow,
      nav.value.scroll[frameId] ?? { x: 0, y: 0 },
    )
    nav.value = setFrameScroll(nav.value, frameId, nextOffset)
    if (viewportEl.value) {
      viewportEl.value.scrollLeft = nextOffset.x
      viewportEl.value.scrollTop = nextOffset.y
    }
    handleScrollTriggers(frameId, nextOffset)
    return true
  }

  void ensureFrameImage(act.destinationId)
  if (act.type === 'OPEN_OVERLAY') {
    const ov = act.overlay ?? DEFAULT_OVERLAY_OPTIONS
    nav.value = openOverlay(nav.value, { frameId: act.destinationId, ...ov })
    return true
  }
  if (act.type === 'SWAP_OVERLAY') {
    const ov = act.overlay ?? DEFAULT_OVERLAY_OPTIONS
    nav.value = swapOverlay(nav.value, { frameId: act.destinationId, ...ov })
    return true
  }
  if (act.type === 'NAVIGATE') {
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
    return true
  }
  return false
}

function handleScrollTriggers(frameId: string, offset: { x: number; y: number }) {
  for (const spot of collectHotspots(frameId)) {
    const toFire = detectOnScrollTriggers(spot.interactions, session, offset)
    for (const ix of toFire) {
      executeAction(ix.action, spot.nodeId, ix)
    }
  }
}

function runInteraction(ix: PrototypeInteraction, sourceNodeId = '', options?: { suppressWindowOpen?: boolean }): boolean {
  return executeAction(ix.action, sourceNodeId, ix, options)
}

// Runs every matching interaction in array order (Spec 58 J).
function triggerEvent(spot: Hotspot, trigger: PrototypeInteraction['trigger']['type']) {
  for (const ix of spot.interactions) {
    if (ix.trigger.type === trigger) {
      runInteraction(ix, spot.nodeId)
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
  const f = flows.value.find((x) => x.id === flowId)
  if (!f) return
  selectedFlowId.value = flowId
  session = createPresentSessionState(props.editor.graph)
  sessionRev.value++
  nav.value = createPresentNavState(f.startNodeId)
}

function restartFlow() {
  const startId = flows.value.find((f) => f.id === selectedFlowId.value)?.startNodeId ?? firstStartId.value
  session = createPresentSessionState(props.editor.graph)
  sessionRev.value++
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
        runInteraction(ix, spot.nodeId)
        return
      }
    }
  }
}

watch(() => nav.value.currentFrameId, (id) => {
  void ensureFrameImage(id)
  scheduleDelays(id)
}, { immediate: true })

// The screen shows the stored offset after a restart, Back or a zoom change, and the stored offset is one the
// screen can hold at its size.
watch(
  [() => nav.value.currentFrameId, currentScrollOffset, screenViewport],
  () => {
    const el = viewportEl.value
    if (!el || !currentFrame.value) return
    const { x, y } = currentScrollOffset.value
    el.scrollLeft = x
    el.scrollTop = y
    if (el.scrollLeft !== x || el.scrollTop !== y) {
      nav.value = setFrameScroll(nav.value, currentFrame.value.id, { x: el.scrollLeft, y: el.scrollTop })
    }
  },
  { flush: 'post' },
)

function updateStageSize() {
  const el = stageEl.value
  if (!el) return
  const cs = window.getComputedStyle(el)
  const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
  const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
  stageSize.value = {
    w: Math.max(0, el.clientWidth - padX),
    h: Math.max(0, el.clientHeight - padY),
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

async function loadImageFromBytes(bytes: Uint8Array): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(
    new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
      type: 'image/png',
    }),
  )
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('failed to decode frame PNG'))
      img.src = url
    })
  } finally {
    URL.revokeObjectURL(url)
  }
}

const controller: PresentController = {
  open(flowId?: string) {
    if (flowId) {
      const f = flows.value.find((x) => x.id === flowId)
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
    const activeFlow = flows.value.find((f) => f.id === selectedFlowId.value)
    return {
      running: true,
      flowId: selectedFlowId.value || undefined,
      flowName: activeFlow?.name,
      currentFrameId: nav.value.currentFrameId || undefined,
      currentFrameName: currentFrame.value?.name,
      overlayStack: nav.value.overlays.map((o) => o.frameId),
      canGoBack: nav.value.backStack.length > 0,
      canGoForward: nav.value.forwardStack.length > 0,
      controlsVisible: chromeVisible.value,
      device: resolved.value.device,
      viewport: viewport.value,
      scale: Number(scale.value.toFixed(4)),
      zoomMode: zoomMode.value,
      backdropColor: resolved.value.backdropColor,
      pendingLink: pendingLink.value,
      scroll: currentScrollOffset.value,
      overflowDirection: currentOverflowDirection.value,
      framePlacement: framePlacement.value,
      presentVariables: presentVariableValues(props.editor.graph, nav.value.currentFrameId, session),
      presentModes: Object.fromEntries(session.scopedModes),
      instanceOverrides: Object.fromEntries(session.instanceOverrides),
      hotspots: hotspots.value.map((spot) => ({
        nodeId: spot.nodeId,
        name: spot.name,
        x: spot.x,
        y: spot.y,
        w: spot.w,
        h: spot.h,
        triggers: Array.from(new Set(spot.interactions.map((ix) => ix.trigger.type))),
      })),
    }
  },
  tap(nodeId: string, trigger = 'ON_CLICK'): PresentTapResult {
    const spot =
      hotspots.value.find((s) => s.nodeId === nodeId) ??
      topOverlayHotspots.value.find((s) => s.nodeId === nodeId)
    if (!spot) {
      protoError('NOT_IN_VIEW', `node "${nodeId}" is not a hotspot in the current frame or top overlay`)
    }
    const ix = spot.interactions.find((candidate) => candidate.trigger.type === trigger)
    if (!ix) {
      protoError('NO_INTERACTION', `node "${nodeId}" has no interaction for trigger "${trigger}"`)
    }
    flashHotspots()
    if (animating.value && ix.action.type !== 'CLOSE_OVERLAY') {
      return {
        fired: false,
        reason: 'ANIMATING',
        interactionId: ix.id,
        actionType: ix.action.type,
        currentFrameId: nav.value.currentFrameId,
        moved: false,
        pendingLink: pendingLink.value,
      }
    }
    if (props.mobile && ix.action.type === 'OPEN_LINK') {
      return {
        fired: false,
        reason: 'LINK_NOT_ALLOWED',
        interactionId: ix.id,
        actionType: ix.action.type,
        currentFrameId: nav.value.currentFrameId,
        moved: false,
        pendingLink: null,
      }
    }
    const prev = nav.value
    const fired = runInteraction(ix, spot.nodeId, { suppressWindowOpen: true })
    return {
      fired,
      interactionId: ix.id,
      actionType: ix.action.type,
      currentFrameId: nav.value.currentFrameId,
      moved: navMoved(prev, nav.value),
      pendingLink: pendingLink.value,
    }
  },
  async screenshot(options?: PresentScreenshotOptions): Promise<PresentScreenshotResult> {
    const frame = currentFrame.value
    if (!frame || frame.width <= 0 || frame.height <= 0) {
      protoError('CAPTURE_FAILED', 'frame has no size')
    }
    const vp = screenViewport.value
    const longest = Math.max(vp.width, vp.height)
    let appliedScale = options?.scale ?? 1
    while (appliedScale > 1 && longest * appliedScale > 4096) {
      appliedScale--
    }
    const outW = Math.max(1, Math.round(vp.width * appliedScale))
    const outH = Math.max(1, Math.round(vp.height * appliedScale))

    try {
      const graph = viewGraph.value
      const frameBytes = await exportFrameBytes(frame.id, appliedScale, graph)
      if (!frameBytes || frameBytes.byteLength === 0) {
        protoError('CAPTURE_FAILED', 'frame export produced no bytes')
      }
      const frameImg = await loadImageFromBytes(frameBytes)
      const canvas = document.createElement('canvas')
      canvas.width = outW
      canvas.height = outH
      const ctx = canvas.getContext('2d')
      if (!ctx) protoError('CAPTURE_FAILED', 'could not acquire 2D canvas context')

      const bg =
        resolved.value.backdropColor ??
        (document.body.classList.contains('theme-light') ? '#f5f5f5' : '#1e1e1e')
      ctx.fillStyle = bg
      ctx.fillRect(0, 0, outW, outH)

      const drawW = frame.width * appliedScale
      const drawH = frame.height * appliedScale
      const placement = computeFramePlacement(frame.width, frame.height, vp.width, vp.height)
      const scrollOff = nav.value.scroll[frame.id] ?? { x: 0, y: 0 }
      const drawX = Math.round((placement.x - scrollOff.x) * appliedScale)
      const drawY = Math.round((placement.y - scrollOff.y) * appliedScale)
      const pinned = pinnedChildren(graph, frame.id, vp)
      const { split, lifted, layers } = frameLayers(pinned, scrollOff, frameScrolls.value)
      if (!split) {
        ctx.drawImage(frameImg, drawX, drawY, drawW, drawH)
      } else {
        ctx.save()
        ctx.beginPath()
        ctx.rect(drawX, drawY, drawW, drawH)
        ctx.clip()
        for (const layer of layers) {
          const bytes = await exportLayerBytes(graph, frame.id, appliedScale, lifted, layer.nodeId)
          if (!bytes) protoError('CAPTURE_FAILED', 'layer export produced no bytes')
          const img = await loadImageFromBytes(bytes)
          const x = drawX + Math.round(layer.x * appliedScale)
          const y = drawY + Math.round(layer.y * appliedScale)
          ctx.drawImage(img, x, y, drawW, drawH)
        }
        ctx.restore()
      }

      const includeOverlays = options?.includeOverlays ?? true
      if (includeOverlays && nav.value.overlays.length > 0) {
        for (const ov of nav.value.overlays) {
          ctx.save()
          ctx.globalAlpha = Math.max(0, Math.min(1, ov.dimOpacity))
          ctx.fillStyle = ov.dimColor || '#000000'
          ctx.fillRect(0, 0, outW, outH)
          ctx.restore()
        }
        const topOv = nav.value.overlays[nav.value.overlays.length - 1]
        const ovNode = graph.getNode(topOv.frameId)
        if (ovNode && ovNode.width > 0 && ovNode.height > 0) {
          const ovBytes = await exportFrameBytes(ovNode.id, appliedScale, graph)
          if (ovBytes && ovBytes.byteLength > 0) {
            const ovImg = await loadImageFromBytes(ovBytes)
            const ow = ovNode.width * appliedScale
            const oh = ovNode.height * appliedScale
            ctx.drawImage(ovImg, Math.round((outW - ow) / 2), Math.round((outH - oh) / 2), ow, oh)
          }
        }
      }

      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
      if (!blob) protoError('CAPTURE_FAILED', 'PNG encoding produced no bytes')
      const pngBytes = new Uint8Array(await blob.arrayBuffer())
      return {
        __mcpImage: true,
        data: bytesToBase64(pngBytes),
        mimeType: 'image/png',
        meta: {
          frameId: frame.id,
          width: outW,
          height: outH,
          scale: appliedScale,
          bytes: pngBytes.byteLength,
          source: 'live',
          currentFrameId: frame.id,
          overlayStack: nav.value.overlays.map((o) => o.frameId),
        },
      }
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err) throw err
      protoError('CAPTURE_FAILED', err instanceof Error ? err.message : String(err))
    }
  },
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown, { capture: true })
  registerPresentController(props.editor, controller)
  wakeControls()
  rootEl.value?.focus({ preventScroll: true })
  updateStageSize()
  if (stageEl.value && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(updateStageSize)
    resizeObserver.observe(stageEl.value)
  }
  const emitter = props.editor.graph.emitter
  unsubEvents = [
    emitter.on('node:created', (node) => scheduleLiveReload(node.id, node.parentId)),
    emitter.on('node:updated', (id) => scheduleLiveReload(id)),
    emitter.on('node:deleted', (id, parentId) => scheduleLiveReload(id, parentId)),
    emitter.on('node:reparented', (id, oldParentId, newParentId) => scheduleLiveReload(id, oldParentId, newParentId)),
    emitter.on('node:reordered', (id, parentId, _index, previousParentId) => scheduleLiveReload(id, parentId, previousParentId)),
  ]
  if (noticeText.value) {
    noticeTimer = window.setTimeout(() => {
      noticeText.value = null
    }, 3000)
  }
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown, { capture: true })
  unregisterPresentController(props.editor, controller)
  for (const unsub of unsubEvents) unsub()
  unsubEvents = []
  resizeObserver?.disconnect()
  resizeObserver = null
  clearDelayTimers()
  if (fadeTimer !== null) window.clearTimeout(fadeTimer)
  if (noticeTimer !== null) window.clearTimeout(noticeTimer)
  if (hotspotTimer !== null) window.clearTimeout(hotspotTimer)
  if (animTimer !== null) window.clearTimeout(animTimer)
  if (reloadTimer !== null) window.clearTimeout(reloadTimer)
  for (const url of Object.values(frameImages.value)) URL.revokeObjectURL(url)
  for (const parts of Object.values(frameParts.value)) revokeParts(parts)
})
</script>

<template>
  <div
    ref="rootEl"
    tabindex="-1"
    class="op-present-root"
    :class="{ 'is-mobile': Boolean(mobile) }"
    role="dialog"
    aria-modal="true"
    :style="backgroundColor ? { backgroundColor } : undefined"
    @pointermove="wakeControls"
    @click="flashHotspots"
  >
    <div v-if="noticeText" class="op-present-toast" role="status" aria-live="polite" @click.stop="noticeText = null">
      {{ noticeText }}
    </div>
    <div ref="stageEl" v-if="currentFrame" class="op-present-stage">
      <div
        ref="viewportEl"
        class="op-present-viewport"
        :class="{
          'has-device': hasDeviceViewport,
          'overflows-x': viewportOverflowsX,
          'overflows-y': viewportOverflowsY,
        }"
        :style="{
          width: `${screenViewport.width}px`,
          height: `${screenViewport.height}px`,
          transform: zoomMode === 'fit' && scale < 1 ? `scale(${scale})` : undefined,
        }"
        @scroll="(e) => {
          const el = e.currentTarget as HTMLElement
          const nextOffset = { x: el.scrollLeft, y: el.scrollTop }
          if (currentFrame) {
            nav = setFrameScroll(nav, currentFrame.id, nextOffset)
            handleScrollTriggers(currentFrame.id, nextOffset)
          }
        }"
      >
        <div
          class="op-present-frame"
          :style="{
            width: `${currentFrame.width}px`,
            height: `${currentFrame.height}px`,
            ...transitionStyle,
          }"
        >
          <img
            v-for="(image, i) in layerImages"
            :key="image.key"
            :src="image.url"
            :alt="i === 0 ? currentFrame.name : ''"
            class="op-present-img"
            :style="{ left: `${image.x}px`, top: `${image.y}px` }"
          />
          <div
            v-for="blocker in pinBlockers"
            :key="blocker.key"
            class="op-present-pin-blocker"
            :style="{
              left: `${blocker.x}px`,
              top: `${blocker.y}px`,
              width: `${blocker.w}px`,
              height: `${blocker.h}px`,
            }"
          />
          <!-- The list is top-most first and the DOM paints later buttons on top, so render it backwards. -->
          <button
            v-for="spot in [...hotspots].reverse()"
            :key="spot.nodeId"
            type="button"
            class="op-present-hotspot"
            :class="{ 'is-flashing': showHotspots, 'is-pinned': spot.pinned }"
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
