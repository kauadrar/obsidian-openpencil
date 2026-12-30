// Spec 62 & Spec 68: Unified MCP tool definitions, shared schemas, and command dispatcher.
// Each `spec62_<name>` alias shares the exact same schema object reference and handler as its
// canonical primary name (`batch_update`, `find_nodes`, `get_node`, `analyze_spacing`).
import type { McpServer } from '@modelcontextprotocol/server'
import { toolStandardJSONSchema } from '@open-pencil/core/tools'
import * as v from 'valibot'
import { analyzeSpacingScoped } from './args.ts'
import { applyExtendedBatch, type BatchFigmaLike } from './batch.ts'
import { compactNodeResult } from './compact.ts'
import { findNodesEnhanced, type FindNodesEnhancedArgs } from './find.ts'
import { resizeNodeWithReflow, type ResizeReflowArgs } from './reflow.ts'
import { graphOf } from '@open-pencil/core/figma-api'
import { FRAME_DEST_TYPES } from '../../editor/prototype/interactions.ts'
import { readOverflowDirection, readScrollBehavior } from '../../editor/prototype/persist.ts'
import type { SceneGraph } from '@open-pencil/scene-graph'
import { checkGlyphs, missingGlyphsToSpec62Response } from './glyphs.ts'

const commonDocArgs = {
  document_id: v.optional(v.string()),
  page_id: v.optional(v.string()),
  agent_name: v.optional(v.string()),
}

/** Lists `schema` to clients but validates with `accepts`, so the handler can answer with its own error code. */
export function advertisedSchema(schema: v.GenericSchema, accepts: v.GenericSchema) {
  const base = toolStandardJSONSchema(schema)
  return { '~standard': { ...base['~standard'], validate: accepts['~standard'].validate } }
}

export const BATCH_UPDATE_SCHEMA = v.strictObject({
  ...commonDocArgs,
  operations: v.string(),
})

/** `operations` of any shape reaches the handler, which refuses a non-string with a JSON error (Spec 68 R7). */
export const BATCH_UPDATE_INPUT_SCHEMA = advertisedSchema(
  BATCH_UPDATE_SCHEMA,
  v.strictObject({ ...commonDocArgs, operations: v.optional(v.unknown()) }),
)

export const FIND_NODES_SCHEMA = v.strictObject({
  ...commonDocArgs,
  name: v.optional(v.string()),
  name_match: v.optional(v.picklist(['auto', 'substring', 'glob', 'exact'])),
  type: v.optional(v.string()),
  root_id: v.optional(v.string()),
  rootFrameId: v.optional(v.string()),
  parent_id: v.optional(v.string()),
  parentId: v.optional(v.string()),
  limit: v.optional(v.number()),
  offset: v.optional(v.number()),
})

export const GET_NODE_SCHEMA = v.strictObject({
  ...commonDocArgs,
  id: v.string(),
  depth: v.optional(v.number()),
  compact: v.optional(v.boolean()),
  fields: v.optional(v.array(v.string())),
})

export const ANALYZE_SPACING_SCHEMA = v.strictObject({
  ...commonDocArgs,
  id: v.optional(v.string()),
  root_id: v.optional(v.string()),
  grid: v.optional(v.number()),
  gridSize: v.optional(v.number()),
})

export const BATCH_UPDATE_DESCRIPTION =
  'Extended atomic batch_update supporting fills (Paint objects or hex strings), strokes, stroke_weight, clips_content/clipsContent, effects, font ({family?, style?, size?, weight?}), text (with auto-resize bounds recompute), and corner_radii in addition to layout props.'

export const FIND_NODES_DESCRIPTION =
  'Find nodes with glob matching (*Top bar*), subtree/direct-child scoping (root_id/rootFrameId, parent_id/parentId), parent_id/parentId/rootFrameId on each match, and pagination (total, returned, offset, truncated, nextOffset).'

export const GET_NODE_DESCRIPTION =
  'Get node properties by id with optional compact mode (strips null/empty values, derived geometry, and defaults) and fields whitelist (including strokeWeight/stroke_weight).'

export const ANALYZE_SPACING_DESCRIPTION =
  'Analyze spacing values (gaps, paddings), radii, and numeric variable binding coverage across the active page, a single node (id), or a subtree (root_id). Supports grid/gridSize aliases and 2-decimal rounding.'

export interface Spec62ToolDef {
  name: string
  description: string
  mutates: boolean
  schema: ReturnType<typeof v.strictObject>
}

export const SPEC62_MCP_TOOLS: readonly Spec62ToolDef[] = [
  {
    name: 'spec62_batch_update',
    description: `Deprecated alias of batch_update. Identical behavior. ${BATCH_UPDATE_DESCRIPTION}`,
    mutates: true,
    schema: BATCH_UPDATE_SCHEMA,
  },
  {
    name: 'spec62_find_nodes',
    description: `Deprecated alias of find_nodes. Identical behavior. ${FIND_NODES_DESCRIPTION}`,
    mutates: false,
    schema: FIND_NODES_SCHEMA,
  },
  {
    name: 'spec62_get_node',
    description: `Deprecated alias of get_node. Identical behavior. ${GET_NODE_DESCRIPTION}`,
    mutates: false,
    schema: GET_NODE_SCHEMA,
  },
  {
    name: 'spec62_resize_reflow',
    description:
      'Resize a node and optionally push sibling nodes below its old bottom edge vertically (reflow: "push_below"). Supports dry_run: true.',
    mutates: true,
    schema: v.strictObject({
      ...commonDocArgs,
      id: v.string(),
      width: v.optional(v.number()),
      height: v.optional(v.number()),
      reflow: v.optional(v.picklist(['none', 'push_below'])),
      dry_run: v.optional(v.boolean()),
    }),
  },
  {
    name: 'spec62_analyze_spacing',
    description: `Deprecated alias of analyze_spacing. Identical behavior. ${ANALYZE_SPACING_DESCRIPTION}`,
    mutates: false,
    schema: ANALYZE_SPACING_SCHEMA,
  },
  {
    name: 'spec62_check_glyphs',
    description:
      'Check visible text nodes for missing glyphs using the shared renderer fallback chain. Pass exactly one of ids: string[] or nodes: [{id: string}].',
    mutates: false,
    schema: v.strictObject({
      ...commonDocArgs,
      ids: v.optional(v.array(v.string())),
      nodes: v.optional(v.array(v.strictObject({ id: v.string() }))),
    }),
  },
]

const SPEC62_TOOL_MAP = new Map<string, Spec62ToolDef>(SPEC62_MCP_TOOLS.map((t) => [t.name, t]))

export const UNIFIED_PRIMARY_TO_SPEC62: Readonly<Record<string, string>> = {
  batch_update: 'spec62_batch_update',
  find_nodes: 'spec62_find_nodes',
  get_node: 'spec62_get_node',
  analyze_spacing: 'spec62_analyze_spacing',
}

export function isUnifiedPrimaryCommand(command: string): boolean {
  return command in UNIFIED_PRIMARY_TO_SPEC62
}

export function isSpec62McpCommand(command: string): boolean {
  return SPEC62_TOOL_MAP.has(command)
}

export function isSpec62MutatingCommand(command: string): boolean {
  const canonical = UNIFIED_PRIMARY_TO_SPEC62[command] ?? command
  return SPEC62_TOOL_MAP.get(canonical)?.mutates ?? false
}

/** `scrollBehavior`, and `overflowDirection` on frames, as `update_node` writes them. */
function scrollSettings(graph: SceneGraph, node: { id: string; type: string }) {
  return {
    scrollBehavior: readScrollBehavior(graph, node.id),
    ...(FRAME_DEST_TYPES.has(node.type) ? { overflowDirection: readOverflowDirection(graph, node.id) } : {}),
  }
}

export async function executeSpec62Command(
  figma: unknown,
  command: string,
  args: Record<string, unknown>,
  options?: { readOnlyPlatform?: boolean; graph?: SceneGraph; pageId?: string },
): Promise<unknown> {
  const canonical = UNIFIED_PRIMARY_TO_SPEC62[command] ?? command
  const api = figma as {
    currentPage: any
    getNodeById: (id: string) => any
    getNodeByIdAsync?: (id: string) => Promise<any>
    loadFontAsync?: (fontName: { family: string; style: string }) => Promise<void>
  }

  switch (canonical) {
    case 'spec62_batch_update': {
      if (typeof args.operations !== 'string') {
        return {
          ok: false,
          code: 'INVALID_ARGUMENT',
          error: 'operations must be a JSON array string.',
          applied: 0,
          field: 'operations',
          errors: [
            {
              index: 0,
              node_id: null,
              field: 'operations',
              code: 'INVALID_ARGUMENT',
              error: 'operations must be a JSON array string.',
            },
          ],
        }
      }
      return applyExtendedBatch(api as BatchFigmaLike, args.operations, options)
    }

    case 'spec62_find_nodes':
      return findNodesEnhanced(api, args as FindNodesEnhancedArgs)

    case 'spec62_get_node': {
      const id = String(args.id ?? '')
      const node = api.getNodeByIdAsync ? await api.getNodeByIdAsync(id) : api.getNodeById(id)
      if (!node) return { ok: false, code: 'NODE_NOT_FOUND', error: `Node not found: ${id}` }
      const depth = typeof args.depth === 'number' ? args.depth : undefined
      const serialized =
        typeof node.toJSON === 'function'
          ? (node.toJSON(depth) as Record<string, unknown>)
          : ({ ...node } as Record<string, unknown>)
      const parent = node.parent
      const full: Record<string, unknown> = {
        ...serialized,
        id: node.id,
        name: node.name,
        type: node.type,
        // The core serializer leaves these out; set_constraints writes them.
        constraints: node.constraints,
        // Spec 64 settings live in plugin data, which the serializer does not read either.
        ...(options?.graph ? scrollSettings(options.graph, node) : {}),
        parent: parent && parent.type !== 'DOCUMENT' ? { id: parent.id, name: parent.name, type: parent.type } : null,
      }
      const fields = Array.isArray(args.fields) ? (args.fields as string[]) : undefined
      // The serializer leaves the stroke weight out too; only a `fields` request reads it.
      if (fields?.length) full.strokeWeight = (node as { strokeWeight?: unknown }).strokeWeight
      return compactNodeResult(full, { compact: args.compact === true, fields })
    }

    case 'spec62_resize_reflow':
      return resizeNodeWithReflow(api, args as unknown as ResizeReflowArgs)

    case 'spec62_analyze_spacing':
      return analyzeSpacingScoped(api, args)

    case 'spec62_check_glyphs': {
      const hasIds = args.ids !== undefined
      const hasNodes = args.nodes !== undefined
      if (hasIds && hasNodes) {
        return {
          ok: false,
          code: 'INVALID_PARAMS',
          error: 'Pass exactly one of "ids" or "nodes", not both.',
        }
      }
      if (!hasIds && !hasNodes) {
        return {
          ok: false,
          code: 'INVALID_PARAMS',
          error: 'Pass exactly one of "ids" or "nodes".',
        }
      }
      let targetIds: string[]
      if (hasIds) {
        if (!Array.isArray(args.ids) || args.ids.length === 0 || !args.ids.every((id) => typeof id === 'string' && id.length > 0)) {
          return {
            ok: false,
            code: 'INVALID_PARAMS',
            error: '"ids" must be a non-empty array of node id strings.',
          }
        }
        targetIds = args.ids
      } else {
        if (
          !Array.isArray(args.nodes) ||
          args.nodes.length === 0 ||
          !args.nodes.every((n) => n && typeof n === 'object' && typeof (n as { id?: unknown }).id === 'string' && (n as { id: string }).id.length > 0)
        ) {
          return {
            ok: false,
            code: 'INVALID_PARAMS',
            error: '"nodes" must be a non-empty array of { id: string } objects.',
          }
        }
        targetIds = (args.nodes as Array<{ id: string }>).map((n) => n.id)
      }

      const missingId = targetIds.find((id) => !api.getNodeById(id))
      if (missingId) {
        return {
          ok: false,
          code: 'NODE_NOT_FOUND',
          error: `Node "${missingId}" not found.`,
        }
      }

      let graph: unknown = options?.graph
      if (!graph) {
        try {
          graph = graphOf(api as never)
        } catch {
          graph = (api as { graph?: unknown }).graph
        }
      }
      if (!graph) {
        return { ok: true, checked_nodes: 0, missing_count: 0, missing: [] }
      }
      const result = await checkGlyphs(graph as never, targetIds)
      return missingGlyphsToSpec62Response(result)
    }

    default:
      throw new Error(`Unknown Spec 62 tool: ${command}`)
  }
}

export function registerSpec62McpTools(
  mcpServer: McpServer,
  callDocTool: (command: string, args: Record<string, unknown>) => Promise<{ content: { type: 'text'; text: string }[]; isError?: boolean }>,
): void {
  for (const tool of SPEC62_MCP_TOOLS) {
    mcpServer.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.schema === BATCH_UPDATE_SCHEMA ? BATCH_UPDATE_INPUT_SCHEMA : toolStandardJSONSchema(tool.schema),
      },
      (args: unknown) => callDocTool(tool.name, args as Record<string, unknown>),
    )
  }
}
