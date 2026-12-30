// Back-history and LIFO overlay-stack state for Present mode (spec 54).

export interface OverlayFrame {
  frameId: string
  closeOnOutside: boolean
  dimColor: string
  dimOpacity: number
  position: 'CENTER' | 'TRIGGER' | 'OFFSET'
  offsetX?: number
  offsetY?: number
}

export interface ScrollOffset {
  x: number
  y: number
}

export interface PresentNavState {
  currentFrameId: string
  backStack: string[]
  forwardStack: string[]
  overlays: OverlayFrame[]
  scroll: Record<string, ScrollOffset>
}

export function createPresentNavState(startFrameId: string): PresentNavState {
  return {
    currentFrameId: startFrameId,
    backStack: [],
    forwardStack: [],
    overlays: [],
    scroll: {},
  }
}

export function navigateTo(state: PresentNavState, destinationId: string): PresentNavState {
  if (!destinationId || destinationId === state.currentFrameId) return state
  // Spec 64 §1: Leaving and returning to a frame resets its stored scroll offset to {0, 0}.
  const nextScroll = { ...state.scroll }
  delete nextScroll[state.currentFrameId]
  delete nextScroll[destinationId]
  return {
    currentFrameId: destinationId,
    backStack: [...state.backStack, state.currentFrameId],
    forwardStack: [],
    overlays: [],
    scroll: nextScroll,
  }
}

export function setFrameScroll(state: PresentNavState, frameId: string, offset: ScrollOffset): PresentNavState {
  return {
    ...state,
    scroll: {
      ...state.scroll,
      [frameId]: { x: offset.x, y: offset.y },
    },
  }
}

/** Whether the view changed: another frame, other overlays, or a new scroll offset on the frame shown before. */
export function navMoved(prev: PresentNavState, next: PresentNavState): boolean {
  const frameId = prev.currentFrameId
  const overlays = (state: PresentNavState) => state.overlays.map((o) => o.frameId).join(',')
  return (
    next.currentFrameId !== frameId ||
    overlays(next) !== overlays(prev) ||
    (next.scroll[frameId]?.x ?? 0) !== (prev.scroll[frameId]?.x ?? 0) ||
    (next.scroll[frameId]?.y ?? 0) !== (prev.scroll[frameId]?.y ?? 0)
  )
}

/** Back pops screens only; it does not pop overlays (spec 54 edge rule). */
export function goBack(state: PresentNavState): PresentNavState {
  if (state.backStack.length === 0) return state
  const prev = state.backStack[state.backStack.length - 1]
  return {
    ...state,
    currentFrameId: prev,
    backStack: state.backStack.slice(0, -1),
    forwardStack: [state.currentFrameId, ...state.forwardStack],
  }
}

export function goForward(state: PresentNavState): PresentNavState {
  if (state.forwardStack.length === 0) return state
  const next = state.forwardStack[0]
  return {
    ...state,
    currentFrameId: next,
    backStack: [...state.backStack, state.currentFrameId],
    forwardStack: state.forwardStack.slice(1),
  }
}

export function openOverlay(state: PresentNavState, overlay: OverlayFrame): PresentNavState {
  return { ...state, overlays: [...state.overlays, overlay] }
}

export function swapOverlay(state: PresentNavState, overlay: OverlayFrame): PresentNavState {
  if (state.overlays.length === 0) return openOverlay(state, overlay)
  return { ...state, overlays: [...state.overlays.slice(0, -1), overlay] }
}

export function closeTopOverlay(state: PresentNavState): PresentNavState {
  if (state.overlays.length === 0) return state
  return { ...state, overlays: state.overlays.slice(0, -1) }
}

/** Escape closes the top overlay first; returns exit=true when no overlay is open. */
export function handlePresentEscape(state: PresentNavState): { state: PresentNavState; exit: boolean } {
  if (state.overlays.length > 0) {
    return { state: closeTopOverlay(state), exit: false }
  }
  return { state, exit: true }
}
