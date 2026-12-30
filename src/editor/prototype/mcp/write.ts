// Transactional write helper & per-document serial queue for Spec 55 prototype MCP tools.
// No Vue imports so tests run directly in Node.
import type { Editor } from '@open-pencil/core'
import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import { PROTO_KEY } from '../persist.ts'
import { isValidStoredInteractions, isValidStoredPageData, protoError } from './validate.ts'

interface PluginDataEntry {
  pluginId?: string
  key: string
  value: string
}

function readRawPluginData(graph: SceneGraph, nodeId: string): string | null {
  const node = graph.getNode(nodeId) as (SceneNode & { pluginData?: PluginDataEntry[] }) | undefined
  const raw = node?.pluginData
  if (!Array.isArray(raw)) return null
  const entry = raw.find((e) => e.key === PROTO_KEY)
  return entry ? entry.value : null
}

function restoreRawPluginData(graph: SceneGraph, nodeId: string, value: string | null): void {
  const node = graph.getNode(nodeId) as (SceneNode & { pluginData?: PluginDataEntry[] }) | undefined
  if (!node) return
  const kept = Array.isArray(node.pluginData) ? node.pluginData.filter((e) => e.key !== PROTO_KEY) : []
  const next = value === null ? kept : [...kept, { pluginId: 'open-pencil', key: PROTO_KEY, value }]
  graph.updateNode(nodeId, { pluginData: next } as Partial<SceneNode>)
}

export interface ProtoWriteOptions {
  label: string
  nodeIds?: string[]
  checkPageId?: string
}

/**
 * Executes a mutating prototype operation in a single undo step (`editor.recordEdit`),
 * verifying persisted pluginData JSON and schema afterward and rolling back on corruption.
 */
export function runProtoWrite<T>(editor: Editor, options: ProtoWriteOptions, fn: () => T): T {
  const watchedIds = new Set<string>(options.nodeIds ?? [])
  const snapshots = new Map<string, string | null>()
  for (const id of watchedIds) {
    snapshots.set(id, readRawPluginData(editor.graph, id))
  }
  const rootSnapshot = options.checkPageId ? readRawPluginData(editor.graph, editor.graph.rootId) : null

  let result!: T
  let failed: unknown = null
  editor.recordEdit({ label: options.label, selection: 'keep' }, () => {
    result = fn()
    try {
      for (const id of watchedIds) {
        const raw = readRawPluginData(editor.graph, id)
        if (raw === null) continue
        const parsed: unknown = JSON.parse(raw)
        if (!isValidStoredInteractions(parsed)) {
          throw new Error(`Invalid stored interactions on node ${id}`)
        }
      }
      if (options.checkPageId) {
        const rawRoot = readRawPluginData(editor.graph, editor.graph.rootId)
        if (rawRoot !== null) {
          const parsedRoot: unknown = JSON.parse(rawRoot)
          if (!parsedRoot || typeof parsedRoot !== 'object' || Array.isArray(parsedRoot)) {
            throw new Error('Invalid root prototype pluginData object')
          }
          const pageEntry = (parsedRoot as Record<string, unknown>)[options.checkPageId]
          if (pageEntry !== undefined && !isValidStoredPageData(pageEntry)) {
            throw new Error(`Invalid stored page prototype data for page ${options.checkPageId}`)
          }
        }
      }
    } catch (err) {
      failed = err
      for (const [id, prev] of snapshots) {
        restoreRawPluginData(editor.graph, id, prev)
      }
      if (options.checkPageId) {
        restoreRawPluginData(editor.graph, editor.graph.rootId, rootSnapshot)
      }
    }
  })

  if (failed !== null) {
    console.error('[openpencil] prototype MCP write rolled back', failed)
    protoError('INTERNAL', 'write rolled back')
  }

  editor.requestRender()
  return result
}

const queues = new WeakMap<Editor, Promise<unknown>>()

/** Serializes MCP prototype calls per editor instance so concurrent clients never interleave. */
export function enqueueEditorOp<T>(editor: Editor, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(editor) ?? Promise.resolve()
  const next = prev.then(fn, fn)
  queues.set(
    editor,
    next.catch(() => undefined),
  )
  return next
}
