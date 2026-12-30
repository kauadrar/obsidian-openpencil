// Spec 64 §5: Plugin-side patch exposing `overflowDirection` and `scrollBehavior`
// on `update_node` and `get_node` without touching `node_modules/@open-pencil/core`.
import { ALL_TOOLS, toolStandardJSONSchema } from '@open-pencil/core/tools'
import { graphOf } from '@open-pencil/core/figma-api'
import type { SceneGraph } from '@open-pencil/scene-graph'
import * as v from 'valibot'
import {
  FRAME_DEST_TYPES,
  normalizeEnumInput,
  normalizeScrollBehaviorInput,
  OVERFLOW_DIRECTION_OPTIONS,
  SCROLL_BEHAVIOR_OPTIONS,
  type OverflowDirection,
  type ScrollBehavior,
} from '../interactions.ts'
import {
  readOverflowDirection,
  readScrollBehavior,
  writeNodeScrollSettings,
} from '../persist.ts'
import { protoError } from './validate.ts'

const PATCHED = Symbol.for('openpencil.spec64NodeScrollPatch')

export function validateNodeScrollPatch(
  graph: SceneGraph,
  nodeId: string,
  rawOverflow?: unknown,
  rawBehavior?: unknown,
): { overflowDirection?: OverflowDirection; scrollBehavior?: ScrollBehavior } {
  const node = graph.getNode(nodeId)
  if (!node) return {}
  const result: { overflowDirection?: OverflowDirection; scrollBehavior?: ScrollBehavior } = {}

  if (rawOverflow !== undefined) {
    const norm = normalizeEnumInput(rawOverflow)
    if (
      norm !== 'NONE' &&
      norm !== 'VERTICAL' &&
      norm !== 'HORIZONTAL' &&
      norm !== 'BOTH'
    ) {
      protoError(
        'INVALID_INPUT',
        `Invalid overflowDirection: expected one of ${OVERFLOW_DIRECTION_OPTIONS.join(', ')}`,
      )
    }
    if (!FRAME_DEST_TYPES.has(node.type)) {
      protoError('NOT_A_FRAME', `overflowDirection applies to frames only (node "${node.id}" is ${node.type})`)
    }
    if (norm === 'NONE') {
      // Check if any direct child relies on FIXED or STICKY_SCROLLS
      for (const child of graph.getChildren(node.id)) {
        const b = readScrollBehavior(graph, child.id)
        if (b === 'FIXED' || b === 'STICKY_SCROLLS') {
          protoError(
            'SCROLL_REQUIRES_SCROLLING_FRAME',
            `Cannot set overflowDirection to NONE on frame "${node.id}" while child "${child.id}" uses ${b}`,
          )
        }
      }
    }
    result.overflowDirection = norm as OverflowDirection
  }

  if (rawBehavior !== undefined) {
    const norm = normalizeScrollBehaviorInput(rawBehavior)
    if (norm !== 'SCROLLS' && norm !== 'FIXED' && norm !== 'STICKY_SCROLLS') {
      protoError(
        'INVALID_INPUT',
        `Invalid scrollBehavior: expected one of ${SCROLL_BEHAVIOR_OPTIONS.join(', ')}`,
      )
    }
    if (norm === 'FIXED' || norm === 'STICKY_SCROLLS') {
      const effectiveParentOverflow =
        result.overflowDirection ??
        (node.parentId ? readOverflowDirection(graph, node.parentId) : 'NONE')
      if (effectiveParentOverflow === 'NONE') {
        protoError(
          'SCROLL_REQUIRES_SCROLLING_FRAME',
          `Cannot set scrollBehavior to ${norm} on node "${node.id}" when parent frame has overflowDirection NONE`,
        )
      }
    }
    result.scrollBehavior = norm as ScrollBehavior
  }

  return result
}

/** Installs Spec 64 `overflowDirection` and `scrollBehavior` support on `update_node` and `get_node`. Idempotent. */
export function installSpec64NodeScrollPatches(): void {
  const updateTool = ALL_TOOLS.find((t) => t.name === 'update_node')
  if (updateTool && !(updateTool as unknown as Record<symbol, unknown>)[PATCHED]) {
    const origExecute = updateTool.execute.bind(updateTool)
    const origInput = updateTool.input
    updateTool.input = v.strictObject({
      ...origInput.entries,
      overflowDirection: v.optional(
        v.pipe(
          v.picklist([...OVERFLOW_DIRECTION_OPTIONS] as [string, ...string[]]),
          v.description('Frame scroll overflow direction (case-insensitive; frames only)'),
        ),
      ),
      scrollBehavior: v.optional(
        v.pipe(
          v.picklist([...SCROLL_BEHAVIOR_OPTIONS] as [string, ...string[]]),
          v.description('Child scroll behavior inside a scrolling frame (case-insensitive; alias STICKY -> STICKY_SCROLLS)'),
        ),
      ),
    })
    updateTool.execute = async (figma, args) => {
      const { overflowDirection, scrollBehavior, ...coreArgs } = args
      const hasScroll = overflowDirection !== undefined || scrollBehavior !== undefined
      const nodeId = typeof args.id === 'string' ? args.id : ''
      const graph = graphOf(figma)
      if (hasScroll && nodeId) {
        const patch = validateNodeScrollPatch(graph, nodeId, overflowDirection, scrollBehavior)
        const coreKeys = Object.keys(coreArgs).filter((k) => k !== 'id')
        const out = coreKeys.length > 0 ? await origExecute(figma, coreArgs) : { id: nodeId }
        if (out && typeof out === 'object' && 'error' in out) return out
        writeNodeScrollSettings(graph, nodeId, patch)
        const node = graph.getNode(nodeId)
        return {
          ...(out && typeof out === 'object' ? (out as Record<string, unknown>) : {}),
          overflowDirection: node && FRAME_DEST_TYPES.has(node.type) ? readOverflowDirection(graph, nodeId) : undefined,
          scrollBehavior: readScrollBehavior(graph, nodeId),
        }
      }
      return origExecute(figma, args)
    }
    ;(updateTool as unknown as Record<symbol, unknown>)[PATCHED] = true
  }

  const getTool = ALL_TOOLS.find((t) => t.name === 'get_node')
  if (getTool && !(getTool as unknown as Record<symbol, unknown>)[PATCHED]) {
    const origExecute = getTool.execute.bind(getTool)
    getTool.execute = async (figma, args) => {
      const out = await origExecute(figma, args)
      if (out && typeof out === 'object' && !('error' in out)) {
        const graph = graphOf(figma)
        const nodeId = typeof (out as { id?: unknown }).id === 'string' ? (out as { id: string }).id : (typeof args.id === 'string' ? args.id : '')
        const node = nodeId ? graph.getNode(nodeId) : undefined
        if (node) {
          return {
            ...(out as Record<string, unknown>),
            ...(FRAME_DEST_TYPES.has(node.type) ? { overflowDirection: readOverflowDirection(graph, nodeId) } : {}),
            scrollBehavior: readScrollBehavior(graph, nodeId),
          }
        }
      }
      return out
    }
    ;(getTool as unknown as Record<symbol, unknown>)[PATCHED] = true
  }
}

/** Wraps `update_node` registration schema so `overflowDirection` and `scrollBehavior` normalize case-insensitively while keeping uppercase JSON Schema enums and accepting routing args. */
export function buildUpdateNodeStandardSchema(baseSchema: v.StrictObjectSchema<v.ObjectEntries, undefined>) {
  const extended = v.strictObject({
    document_id: v.optional(v.string()),
    path: v.optional(v.string()),
    page_id: v.optional(v.string()),
    agent_name: v.optional(v.string()),
    ...baseSchema.entries,
  })
  const base = toolStandardJSONSchema(extended)
  return {
    '~standard': {
      ...base['~standard'],
      validate(input: unknown) {
        if (input && typeof input === 'object' && !Array.isArray(input)) {
          const obj = { ...(input as Record<string, unknown>) }
          if ('overflowDirection' in obj) obj.overflowDirection = normalizeEnumInput(obj.overflowDirection)
          if ('scrollBehavior' in obj) obj.scrollBehavior = normalizeScrollBehaviorInput(obj.scrollBehavior)
          return base['~standard'].validate(obj)
        }
        return base['~standard'].validate(input)
      },
    },
  }
}
