// Batch rename (spec 47): the rename patterns for several layers, the preview, and one undo step to apply them.
// The SDK's renameSelected only takes its own `$n` tokens, so the spec's tokens are expanded here.
import type { Editor } from '@open-pencil/core'

export const INVALID_PATTERN_TEXT = 'Invalid pattern'
export const NO_MATCH_TEXT = 'No layers match'
export const EMPTY_NAME_TEXT = 'Enter a new name'
export const SELECTION_CHANGED_TEXT = 'Selection changed. Reopen the dialog to rename these layers.'

export interface BatchRenameNode {
  id: string
  name: string
  locked: boolean
}

export interface BatchRenameOptions {
  /** Text to find in each name, as a regular expression; empty replaces the whole name. */
  match: string
  /** The new name. `{name}` is the current name, `{n}` counts up and `{N}` counts down from the start number. */
  template: string
  startNumber: number
}

export interface BatchRenameRow {
  id: string
  from: string
  to: string
  /** Another row gets the same new name. Duplicates are allowed; the preview marks them. */
  duplicate: boolean
}

export interface BatchRenamePreview {
  rows: BatchRenameRow[]
  /** Locked layers left out. */
  skipped: number
  /** Whether any layer's name matches the pattern (always true with an empty pattern). */
  matched: boolean
  error: 'invalid-pattern' | null
}

/** The start number as a safe integer; anything else falls back to 1. */
export function clampStartNumber(value: number): number {
  if (!Number.isFinite(value)) return 1
  const whole = Math.trunc(value)
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(-Number.MAX_SAFE_INTEGER, whole))
}

function safe(value: number): number {
  return Math.min(Number.MAX_SAFE_INTEGER, value)
}

/** Expands the tokens of a rename template for the layer at `index` of `count`. */
export function expandTemplate(template: string, name: string, index: number, count: number, startNumber: number): string {
  const start = clampStartNumber(startNumber)
  return template.replace(/\{(name|n|N)\}/g, (_token, key: string) => {
    if (key === 'name') return name
    if (key === 'n') return String(safe(start + index))
    return String(safe(start + count - index - 1))
  })
}

/** The new names for the layers, with the skipped locked ones counted and no layer changed. */
export function previewBatchRename(nodes: readonly BatchRenameNode[], options: BatchRenameOptions): BatchRenamePreview {
  let pattern: RegExp | null = null
  if (options.match !== '') {
    try {
      pattern = new RegExp(options.match)
    } catch {
      return { rows: [], skipped: 0, matched: false, error: 'invalid-pattern' }
    }
  }
  const editable = nodes.filter((node) => !node.locked)
  const skipped = nodes.length - editable.length
  const rows: BatchRenameRow[] = editable.map((node, index) => {
    const expanded = expandTemplate(options.template, node.name, index, editable.length, options.startNumber)
    const next = pattern ? node.name.replace(pattern, () => expanded) : expanded
    // An empty result keeps the layer's name: a layer is never left unnamed.
    const to = next.trim() || node.name
    return { id: node.id, from: node.name, to, duplicate: false }
  })
  const counts = new Map<string, number>()
  for (const row of rows) counts.set(row.to, (counts.get(row.to) ?? 0) + 1)
  for (const row of rows) row.duplicate = (counts.get(row.to) ?? 0) > 1
  const matched = pattern === null || editable.some((node) => pattern.test(node.name))
  return { rows, skipped, matched, error: null }
}

/** Whether the two id lists hold the same layers, in any order. */
export function sameSelection(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const set = new Set(a)
  return b.every((id) => set.has(id))
}

/** Renames the changed rows in one undo step; resolves to how many layers changed. */
export function applyBatchRename(editor: Editor, rows: readonly BatchRenameRow[]): number {
  const changed = rows.filter((row) => row.from !== row.to && editor.graph.getNode(row.id))
  if (changed.length === 0) return 0
  const setNames = (pick: (row: BatchRenameRow) => string) => {
    for (const row of changed) editor.graph.updateNode(row.id, { name: pick(row) })
  }
  setNames((row) => row.to)
  editor.undo.push({
    label: 'Rename layers',
    forward: () => setNames((row) => row.to),
    inverse: () => setNames((row) => row.from),
  })
  return changed.length
}
