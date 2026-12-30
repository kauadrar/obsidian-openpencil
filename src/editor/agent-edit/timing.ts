// Pure timing, state-machine, and MCP node-ID extraction helpers for Spec 56.
// Zero Vue or DOM dependencies so every rule is unit-testable in Node.

export const FADE_IN_MS = 180
export const DWELL_MS = 1300
export const FADE_OUT_MS = 320
export const REDUCED_FADE_MS = 80
export const MAX_VISIBLE_MARKERS = 50
export const MAX_IDS_PER_EVENT = 200

export type AgentEditPhase = 'fade-in' | 'active' | 'fade-out' | 'expired'

export interface AgentEditEntry {
  nodeId: string
  pageId: string | null
  firstEditAt: number
  lastEditAt: number
  /** Set when dwell expires or when the node is deleted. */
  fadeOutStartAt: number | null
  /** Opacity at the moment a fade-out was cancelled by a fresh edit (avoids flicker). */
  fadeInStartOpacity: number
  /** Fade-in duration in ms (0 when resuming seamlessly from an already-visible marker). */
  fadeInDurationMs: number
}

export interface AgentEditEvaluation {
  phase: AgentEditPhase
  opacity: number
  remainingDwellMs: number
}

function clamp01(value: number): number {
  if (value <= 0) return 0
  if (value >= 1) return 1
  return value
}

export function fadeInMs(reducedMotion: boolean): number {
  return reducedMotion ? REDUCED_FADE_MS : FADE_IN_MS
}

export function fadeOutMs(reducedMotion: boolean): number {
  return reducedMotion ? REDUCED_FADE_MS : FADE_OUT_MS
}

export function evaluateEntry(
  entry: AgentEditEntry,
  now: number,
  reducedMotion = false,
): AgentEditEvaluation {
  const outDuration = fadeOutMs(reducedMotion)

  // Explicit fade-out (e.g. deleted node) starts immediately from fadeOutStartAt.
  if (entry.fadeOutStartAt !== null) {
    const outElapsed = now - entry.fadeOutStartAt
    if (outElapsed >= outDuration) {
      return { phase: 'expired', opacity: 0, remainingDwellMs: 0 }
    }
    const opacity = 1 - clamp01(outElapsed / outDuration)
    return { phase: 'fade-out', opacity, remainingDwellMs: 0 }
  }

  const sinceLastEdit = now - entry.lastEditAt
  if (sinceLastEdit >= DWELL_MS) {
    const outElapsed = sinceLastEdit - DWELL_MS
    if (outElapsed >= outDuration) {
      return { phase: 'expired', opacity: 0, remainingDwellMs: 0 }
    }
    const opacity = 1 - clamp01(outElapsed / outDuration)
    return { phase: 'fade-out', opacity, remainingDwellMs: 0 }
  }

  const remainingDwellMs = Math.max(0, DWELL_MS - sinceLastEdit)
  const inDuration = Math.min(entry.fadeInDurationMs, fadeInMs(reducedMotion))
  const inElapsed = now - entry.firstEditAt
  if (inDuration > 0 && inElapsed < inDuration) {
    const t = clamp01(inElapsed / inDuration)
    const opacity = entry.fadeInStartOpacity + (1 - entry.fadeInStartOpacity) * t
    return { phase: 'fade-in', opacity, remainingDwellMs }
  }

  return { phase: 'active', opacity: 1, remainingDwellMs }
}

export function upsertEntry(
  existing: AgentEditEntry | undefined,
  nodeId: string,
  pageId: string | null,
  now: number,
  reducedMotion = false,
): AgentEditEntry {
  if (!existing) {
    return {
      nodeId,
      pageId,
      firstEditAt: now,
      lastEditAt: now,
      fadeOutStartAt: null,
      fadeInStartOpacity: 0,
      fadeInDurationMs: fadeInMs(reducedMotion),
    }
  }

  const current = evaluateEntry(existing, now, reducedMotion)
  if (current.phase === 'expired') {
    return {
      nodeId,
      pageId,
      firstEditAt: now,
      lastEditAt: now,
      fadeOutStartAt: null,
      fadeInStartOpacity: 0,
      fadeInDurationMs: fadeInMs(reducedMotion),
    }
  }

  // Cancel any fade-out and resume smoothly from the current opacity without flicker.
  if (current.phase === 'fade-out') {
    return {
      nodeId,
      pageId: pageId ?? existing.pageId,
      firstEditAt: now,
      lastEditAt: now,
      fadeOutStartAt: null,
      fadeInStartOpacity: current.opacity,
      fadeInDurationMs: Math.round(fadeInMs(reducedMotion) * (1 - current.opacity)),
    }
  }

  // Already fading in or active: extend dwell and keep animation continuous.
  return {
    ...existing,
    pageId: pageId ?? existing.pageId,
    lastEditAt: now,
    fadeOutStartAt: null,
  }
}

export function markEntryDeleted(
  entry: AgentEditEntry,
  now: number,
  reducedMotion = false,
): AgentEditEntry {
  if (entry.fadeOutStartAt !== null) return entry
  const current = evaluateEntry(entry, now, reducedMotion)
  if (current.phase === 'expired') return entry
  return {
    ...entry,
    fadeOutStartAt: now,
  }
}

export function pruneExpiredEntries(
  entries: Iterable<AgentEditEntry>,
  now: number,
  reducedMotion = false,
): AgentEditEntry[] {
  const live: AgentEditEntry[] = []
  for (const entry of entries) {
    if (evaluateEntry(entry, now, reducedMotion).phase !== 'expired') {
      live.push(entry)
    }
  }
  return live
}

/**
 * Selects entries for the current page, capped at `maxVisible` (default 50).
 * Active markers are never dropped in favour of finished-dwell (fading-out) markers;
 * oldest finished-dwell markers are dropped first.
 */
export function selectVisibleEntries(
  entries: Iterable<AgentEditEntry>,
  currentPageId: string | null,
  now: number,
  reducedMotion = false,
  maxVisible = MAX_VISIBLE_MARKERS,
): AgentEditEntry[] {
  const active: AgentEditEntry[] = []
  const fading: AgentEditEntry[] = []

  for (const entry of entries) {
    if (currentPageId !== null && entry.pageId !== null && entry.pageId !== currentPageId) {
      continue
    }
    const evalResult = evaluateEntry(entry, now, reducedMotion)
    if (evalResult.phase === 'expired') continue
    if (evalResult.phase === 'fade-out') fading.push(entry)
    else active.push(entry)
  }

  if (active.length + fading.length <= maxVisible) {
    return [...active, ...fading]
  }

  // Keep newest active markers first if active alone exceeds maxVisible;
  // otherwise keep all active markers and drop oldest fading-out markers first.
  if (active.length >= maxVisible) {
    active.sort((a, b) => b.lastEditAt - a.lastEditAt)
    return active.slice(0, maxVisible)
  }

  const remainingSlots = maxVisible - active.length
  fading.sort((a, b) => b.lastEditAt - a.lastEditAt)
  return [...active, ...fading.slice(0, remainingSlots)]
}

/**
 * Returns the delay in ms until the next phase transition across `entries`,
 * or `null` when idle. Avoids polling via rAF while nothing is changing.
 */
export function nextTransitionDelayMs(
  entries: Iterable<AgentEditEntry>,
  now: number,
  reducedMotion = false,
): number | null {
  const outDuration = fadeOutMs(reducedMotion)
  let minDelay: number | null = null

  const consider = (ms: number) => {
    const clamped = Math.max(1, Math.ceil(ms))
    if (minDelay === null || clamped < minDelay) minDelay = clamped
  }

  for (const entry of entries) {
    const ev = evaluateEntry(entry, now, reducedMotion)
    if (ev.phase === 'expired') continue
    if (ev.phase === 'fade-in') {
      const inDuration = Math.min(entry.fadeInDurationMs, fadeInMs(reducedMotion))
      consider(entry.firstEditAt + inDuration - now)
    } else if (ev.phase === 'active') {
      consider(entry.lastEditAt + DWELL_MS - now)
    } else if (ev.phase === 'fade-out') {
      const outStart = entry.fadeOutStartAt ?? entry.lastEditAt + DWELL_MS
      consider(outStart + outDuration - now)
    }
  }

  return minDelay
}

const ID_KEYS = new Set([
  'id',
  'node_id',
  'nodeId',
  'parent_id',
  'parentId',
  'source_id',
  'sourceId',
  'sourceNodeId',
  'source_node_id',
  'destination_id',
  'destinationId',
  'destination_node_id',
  'destinationNodeId',
  'startNodeId',
  'start_node_id',
  'target_id',
  'targetId',
  'component_id',
  'componentId',
  'instance_id',
  'instanceId',
])

const ID_ARRAY_KEYS = new Set([
  'ids',
  'node_ids',
  'nodeIds',
  'createdIds',
  'created_ids',
  'updatedIds',
  'updated_ids',
  'changedIds',
  'changed_ids',
])

function pushId(out: string[], seen: Set<string>, value: unknown, max: number): void {
  if (out.length >= max) return
  if (typeof value !== 'string') return
  const trimmed = value.trim()
  if (!trimmed || seen.has(trimmed)) return
  seen.add(trimmed)
  out.push(trimmed)
}

function collectFromValue(
  value: unknown,
  out: string[],
  seen: Set<string>,
  max: number,
  depth: number,
): void {
  if (out.length >= max || depth > 4 || value === null || typeof value !== 'object') return

  if (Array.isArray(value)) {
    for (const item of value) {
      if (out.length >= max) return
      collectFromValue(item, out, seen, max, depth + 1)
    }
    return
  }

  const record = value as Record<string, unknown>
  for (const [key, field] of Object.entries(record)) {
    if (out.length >= max) return
    if (ID_KEYS.has(key) && typeof field === 'string') {
      pushId(out, seen, field, max)
    } else if (ID_ARRAY_KEYS.has(key) && Array.isArray(field)) {
      for (const item of field) {
        if (out.length >= max) return
        pushId(out, seen, item, max)
      }
    } else if (key === 'nodes' || key === 'created' || key === 'results' || key === 'children' || key === 'items') {
      collectFromValue(field, out, seen, max, depth + 1)
    }
  }
}

/**
 * Extracts unique node IDs touched by an MCP tool call from its args and return value.
 * Caps at `MAX_IDS_PER_EVENT` (200) without throwing.
 */
export function collectMcpNodeIds(
  args: Record<string, unknown> | undefined | null,
  result: unknown,
  max = MAX_IDS_PER_EVENT,
): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  if (args) collectFromValue(args, out, seen, max, 0)
  if (result !== undefined && result !== null) collectFromValue(result, out, seen, max, 0)
  return out
}
