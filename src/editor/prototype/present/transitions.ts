// Animation easing curves, direction transforms, and Smart Animate matching (spec 54).
import type { AnimationType, Direction, EasingType } from '../interactions.ts'

/** CSS timing functions recorded for QA verification (spec 54 section C). */
export const EASING_CSS: Readonly<Record<EasingType, string>> = {
  LINEAR: 'linear',
  EASE_IN: 'cubic-bezier(0.42, 0, 1, 1)',
  EASE_OUT: 'cubic-bezier(0, 0, 0.58, 1)',
  EASE_IN_OUT: 'cubic-bezier(0.42, 0, 0.58, 1)',
  GENTLE: 'cubic-bezier(0.25, 0.1, 0.25, 1)',
  BOUNCY: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
}

export function directionVector(direction: Direction = 'LEFT'): { x: number; y: number } {
  switch (direction) {
    case 'LEFT':
      return { x: 1, y: 0 } // incoming enters from right, moves left
    case 'RIGHT':
      return { x: -1, y: 0 } // incoming enters from left, moves right
    case 'TOP':
      return { x: 0, y: 1 } // incoming enters from bottom, moves up
    case 'BOTTOM':
      return { x: 0, y: -1 } // incoming enters from top, moves down
  }
}

export interface LayerMatchCandidate {
  id: string
  name: string
  parentPath: string
}

/**
 * Smart Animate Phase 1 matcher (spec 54 section C):
 * Two layers match when trimmed name and parentPath match; duplicate names match in document order.
 */
export function matchSmartAnimateLayers(
  fromLayers: readonly LayerMatchCandidate[],
  toLayers: readonly LayerMatchCandidate[],
): { matched: Array<{ fromId: string; toId: string }>; exiting: string[]; entering: string[] } {
  const fromQueues = new Map<string, string[]>()
  for (const layer of fromLayers) {
    const key = `${layer.parentPath}::${layer.name.trim()}`
    const list = fromQueues.get(key) ?? []
    list.push(layer.id)
    fromQueues.set(key, list)
  }

  const matched: Array<{ fromId: string; toId: string }> = []
  const matchedFrom = new Set<string>()
  const entering: string[] = []

  for (const layer of toLayers) {
    const key = `${layer.parentPath}::${layer.name.trim()}`
    const queue = fromQueues.get(key)
    const fromId = queue && queue.length > 0 ? queue.shift()! : undefined
    if (fromId) {
      matched.push({ fromId, toId: layer.id })
      matchedFrom.add(fromId)
    } else {
      entering.push(layer.id)
    }
  }

  const exiting = fromLayers.filter((l) => !matchedFrom.has(l.id)).map((l) => l.id)
  return { matched, exiting, entering }
}

export function effectiveAnimationType(type: AnimationType, durationMs: number): AnimationType {
  return durationMs <= 0 ? 'INSTANT' : type
}
