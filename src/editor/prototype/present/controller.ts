// Per-editor Present player controller registry for Spec 55/59 MCP control.
// No Vue imports so tests run directly in Node.
import type { Editor } from '@open-pencil/core'

export interface PresentHotspotSnapshot {
  nodeId: string
  name: string
  x: number
  y: number
  w: number
  h: number
  triggers: string[]
}

export interface PresentStateSnapshot {
  running: boolean
  flowId?: string
  flowName?: string
  currentFrameId?: string
  currentFrameName?: string
  overlayStack: string[]
  canGoBack: boolean
  canGoForward: boolean
  controlsVisible?: boolean
  device?: { name: string; width: number | null; height: number | null }
  viewport?: { width: number; height: number }
  scale?: number
  zoomMode?: 'fit' | 'actual'
  backdropColor?: string | null
  pendingLink?: string | null
  scroll?: { x: number; y: number }
  overflowDirection?: string
  framePlacement?: {
    x: number
    y: number
    anchorX: 'start' | 'center'
    anchorY: 'start' | 'center'
    overflowX: boolean
    overflowY: boolean
  }
  presentVariables?: Record<string, string | number | boolean>
  presentModes?: Record<string, string>
  instanceOverrides?: Record<string, string>
  hotspots?: PresentHotspotSnapshot[]
}

export interface PresentTapResult {
  fired: boolean
  reason?: 'ANIMATING' | 'LINK_NOT_ALLOWED'
  interactionId?: string
  actionType?: string
  currentFrameId: string
  moved?: boolean
  pendingLink: string | null
}

export interface PresentScreenshotOptions {
  scale?: number
  includeOverlays?: boolean
}

export interface PresentScreenshotResult {
  __mcpImage: true
  data: string
  mimeType: 'image/png'
  meta: {
    frameId: string
    width: number
    height: number
    scale: number
    bytes: number
    source: 'live'
    currentFrameId: string
    overlayStack: string[]
  }
}

export interface PresentController {
  open(flowId?: string): { running: true; flowId: string | null; currentFrameId: string }
  close(): void
  back(): { moved: boolean; currentFrameId: string }
  forward(): { moved: boolean; currentFrameId: string }
  restart(): { currentFrameId: string }
  switchFlow(flowId: string): { flowId: string; currentFrameId: string }
  setControlsVisible(visible: boolean): { visible: boolean }
  state(): PresentStateSnapshot
  tap?(nodeId: string, trigger?: string): PresentTapResult
  screenshot?(options?: PresentScreenshotOptions): Promise<PresentScreenshotResult>
}

const controllers = new WeakMap<Editor, PresentController>()
const openers = new WeakMap<Editor, () => void>()
const waiters = new WeakMap<Editor, Set<(controller: PresentController) => void>>()

export function registerPresentController(editor: Editor, controller: PresentController): void {
  controllers.set(editor, controller)
  const pending = waiters.get(editor)
  if (pending) {
    waiters.delete(editor)
    for (const resolve of pending) resolve(controller)
  }
}

export function unregisterPresentController(editor: Editor, controller?: PresentController): void {
  if (!controller || controllers.get(editor) === controller) {
    controllers.delete(editor)
  }
}

export function getPresentController(editor: Editor): PresentController | null {
  return controllers.get(editor) ?? null
}

export function registerPresentOpener(editor: Editor, opener: () => void): void {
  openers.set(editor, opener)
}

export function unregisterPresentOpener(editor: Editor): void {
  openers.delete(editor)
}

export function getPresentOpener(editor: Editor): (() => void) | null {
  return openers.get(editor) ?? null
}

export function waitForPresentController(editor: Editor, timeoutMs = 1500): Promise<PresentController | null> {
  const existing = controllers.get(editor)
  if (existing) return Promise.resolve(existing)
  return new Promise((resolve) => {
    let settled = false
    const done = (ctrl: PresentController | null) => {
      if (settled) return
      settled = true
      const set = waiters.get(editor)
      set?.delete(onReady)
      resolve(ctrl)
    }
    const onReady = (ctrl: PresentController) => {
      clearTimeout(timer)
      done(ctrl)
    }
    const timer = setTimeout(() => done(controllers.get(editor) ?? null), timeoutMs)
    let set = waiters.get(editor)
    if (!set) {
      set = new Set()
      waiters.set(editor, set)
    }
    set.add(onReady)
  })
}

export function getPresentSnapshot(editor: Editor): PresentStateSnapshot {
  const ctrl = controllers.get(editor)
  if (!ctrl) {
    return {
      running: false,
      overlayStack: [],
      canGoBack: false,
      canGoForward: false,
    }
  }
  return ctrl.state()
}
