// Per-document, per-node dwell store for MCP agent edit markers (spec 56).
// Keyed by an internal document key (or Editor instance via WeakMap) so renaming
// or moving a file never drops active markers.

import {
  MAX_VISIBLE_MARKERS,
  markEntryDeleted,
  pruneExpiredEntries,
  selectVisibleEntries,
  upsertEntry,
  type AgentEditEntry,
} from './timing.ts'

export interface AgentEditEvent {
  documentId: string | object
  pageId?: string | null
  nodeIds: readonly string[]
  now?: number
  reducedMotion?: boolean
}

type Listener = () => void

interface DocumentBucket {
  entries: Map<string, AgentEditEntry>
  listeners: Set<Listener>
  version: number
}

const stringBuckets = new Map<string, DocumentBucket>()
const objectIds = new WeakMap<object, string>()
let nextObjectId = 1
let animationEnabled = true

export function isAgentEditAnimationEnabled(): boolean {
  return animationEnabled
}

export function setAgentEditAnimationEnabled(enabled: boolean): void {
  const next = Boolean(enabled)
  if (animationEnabled === next) return
  animationEnabled = next
  if (!animationEnabled) {
    for (const [key, bucket] of [...stringBuckets.entries()]) {
      if (bucket.entries.size === 0) continue
      bucket.entries.clear()
      emit(bucket)
      if (bucket.listeners.size === 0) stringBuckets.delete(key)
    }
  }
}

export const AGENT_EDIT_CSS_VARS = [
  '--op-agent-accent',
  '--op-agent-accent-2',
  '--op-agent-accent-3',
  '--op-agent-accent-4',
  '--op-agent-accent-light',
  '--op-agent-halo',
  '--op-agent-ring-core',
  '--op-agent-shimmer-b',
] as const

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)))
}

function mixChannel(a: number, b: number, t: number): number {
  return clampByte(a + (b - a) * t)
}

/**
 * Derives the `--op-agent-*` CSS custom property overrides for a custom `#rrggbb` highlight color.
 * Returns `{}` for empty or invalid input so theme defaults apply.
 */
export function buildAgentEditColorVars(hex: string): Record<string, string> {
  const trimmed = hex.trim().toLowerCase()
  if (!/^#[0-9a-f]{6}$/.test(trimmed)) return {}
  const r = Number.parseInt(trimmed.slice(1, 3), 16)
  const g = Number.parseInt(trimmed.slice(3, 5), 16)
  const b = Number.parseInt(trimmed.slice(5, 7), 16)
  return {
    '--op-agent-accent': trimmed,
    '--op-agent-accent-2': `rgb(${mixChannel(r, 0, 0.22)}, ${mixChannel(g, 0, 0.22)}, ${mixChannel(b, 0, 0.22)})`,
    '--op-agent-accent-3': `rgb(${mixChannel(r, 255, 0.14)}, ${mixChannel(g, 255, 0.14)}, ${mixChannel(b, 255, 0.14)})`,
    '--op-agent-accent-4': `rgb(${mixChannel(r, 255, 0.24)}, ${mixChannel(g, 255, 0.24)}, ${mixChannel(b, 255, 0.24)})`,
    '--op-agent-accent-light': `rgba(${r}, ${g}, ${b}, 0.22)`,
    '--op-agent-halo': `rgba(${r}, ${g}, ${b}, 0.30)`,
    '--op-agent-ring-core': `rgba(${mixChannel(r, 255, 0.86)}, ${mixChannel(g, 255, 0.86)}, ${mixChannel(b, 255, 0.86)}, 0.92)`,
    '--op-agent-shimmer-b': `rgba(${r}, ${g}, ${b}, 0.24)`,
  }
}

function resolveKey(documentId: string | object): string {
  if (typeof documentId === 'string') return documentId
  let id = objectIds.get(documentId)
  if (!id) {
    id = `__doc_${nextObjectId++}`
    objectIds.set(documentId, id)
  }
  return id
}

function getBucket(documentId: string | object, create = false): DocumentBucket | undefined {
  const key = resolveKey(documentId)
  let bucket = stringBuckets.get(key)
  if (!bucket && create) {
    bucket = { entries: new Map(), listeners: new Set(), version: 0 }
    stringBuckets.set(key, bucket)
  }
  return bucket
}

function emit(bucket: DocumentBucket): void {
  bucket.version += 1
  for (const listener of bucket.listeners) listener()
}

export function notifyAgentEdit(event: AgentEditEvent): void {
  if (!animationEnabled) return
  const ids = event.nodeIds.filter((id) => typeof id === 'string' && id.trim().length > 0)
  if (ids.length === 0) return

  const now = event.now ?? Date.now()
  const reducedMotion = event.reducedMotion ?? false
  const bucket = getBucket(event.documentId, true)!
  const pageId = event.pageId ?? null

  for (const rawId of ids) {
    const nodeId = rawId.trim()
    const next = upsertEntry(bucket.entries.get(nodeId), nodeId, pageId, now, reducedMotion)
    bucket.entries.set(nodeId, next)
  }

  emit(bucket)
}

/**
 * Convenience pulse hook for both design-tree MCP edits and Spec 55 prototype_* edits.
 */
export function notifyMcpEdit(
  documentId: string | object,
  nodeIds: readonly string[],
  pageId?: string | null,
  now?: number,
): void {
  notifyAgentEdit({ documentId, nodeIds, pageId, now })
}

export function markNodeDeleted(
  documentId: string | object,
  nodeId: string,
  now = Date.now(),
  reducedMotion = false,
): void {
  const bucket = getBucket(documentId)
  if (!bucket) return
  const existing = bucket.entries.get(nodeId)
  if (!existing) return
  const next = markEntryDeleted(existing, now, reducedMotion)
  if (next === existing) return
  bucket.entries.set(nodeId, next)
  emit(bucket)
}

export function pruneDocumentAgentEdits(
  documentId: string | object,
  now = Date.now(),
  reducedMotion = false,
): number {
  const bucket = getBucket(documentId)
  if (!bucket || bucket.entries.size === 0) return 0
  const live = pruneExpiredEntries(bucket.entries.values(), now, reducedMotion)
  if (live.length === bucket.entries.size) return live.length
  bucket.entries = new Map(live.map((entry) => [entry.nodeId, entry]))
  emit(bucket)
  if (bucket.entries.size === 0 && bucket.listeners.size === 0) {
    stringBuckets.delete(resolveKey(documentId))
  }
  return live.length
}

export function clearDocumentAgentEdits(documentId: string | object): void {
  const key = resolveKey(documentId)
  const bucket = stringBuckets.get(key)
  if (!bucket) return
  bucket.entries.clear()
  emit(bucket)
  if (bucket.listeners.size === 0) {
    stringBuckets.delete(key)
  }
}

export function getDocumentAgentEdits(documentId: string | object): AgentEditEntry[] {
  const bucket = getBucket(documentId)
  return bucket ? [...bucket.entries.values()] : []
}

export function getVisibleAgentEdits(
  documentId: string | object,
  currentPageId: string | null,
  now = Date.now(),
  reducedMotion = false,
  maxVisible = MAX_VISIBLE_MARKERS,
): AgentEditEntry[] {
  const bucket = getBucket(documentId)
  if (!bucket || bucket.entries.size === 0) return []
  return selectVisibleEntries(bucket.entries.values(), currentPageId, now, reducedMotion, maxVisible)
}

export function getDocumentAgentEditVersion(documentId: string | object): number {
  return getBucket(documentId)?.version ?? 0
}

export function subscribeAgentEdits(documentId: string | object, listener: Listener): () => void {
  const bucket = getBucket(documentId, true)!
  bucket.listeners.add(listener)
  return () => {
    bucket.listeners.delete(listener)
    if (bucket.listeners.size === 0 && bucket.entries.size === 0) {
      stringBuckets.delete(resolveKey(documentId))
    }
  }
}
