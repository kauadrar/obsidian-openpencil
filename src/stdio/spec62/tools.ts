// Spec 62 additive MCP tools and command dispatcher for plugin-side wrappers that cannot
// alter `@open-pencil/mcp`'s `strictObject` schemas without an upstream bump.
import type { McpServer } from '@modelcontextprotocol/server'
import { toolStandardJSONSchema } from '@open-pencil/core/tools'
import * as v from 'valibot'
import { analyzeSpacingScoped } from './args.ts'
import { applyExtendedBatch, type BatchFigmaLike } from './batch.ts'
import { compactNodeResult } from './compact.ts'
import { findNodesEnhanced, type FindNodesEnhancedArgs } from './find.ts'
import { resizeNodeWithReflow, type ResizeReflowArgs } from './reflow.ts'
import { checkMissingGlyphs, lintMissingGlyphIssues, type ShapedTextNodeInput } from './glyphs.ts'
import type { SceneGraph } from '@open-pencil/scene-graph'
import { computeSpacingCoverage } from '../../editor/tokens/mcp/coverage.ts'

const commonDocArgs = {
  document_id: v.optional(v.string()),
  path: v.optional(v.string()),
  page_id: v.optional(v.string()),
}

export interface Spec62ToolDef {
  name: string
  description: string
  mutates: boolean
  schema: ReturnType<typeof v.strictObject>
}

export const SPEC62_MCP_TOOLS: readonly Spec62ToolDef[] = [
  {
    name: 'spec62_batch_update',
    description:
      'Extended atomic batch_update supporting fills, strokes, stroke_weight, clips_content/clipsContent, effects, font, text, and per-corner radii (corner_radii) in addition to existing layout props.',
    mutates: true,
    schema: v.strictObject({
      ...commonDocArgs,
      operations: v.string(),
    }),
  },
  {
    name: 'spec62_find_nodes',
    description:
      'Enhanced find_nodes with glob matching (*Top bar*), subtree/direct-child scoping (root_id/rootFrameId, parent_id/parentId), parent_id/parentId/rootFrameId on each match, and pagination (total, returned, offset, truncated, nextOffset).',
    mutates: false,
    schema: v.strictObject({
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
    }),
  },
  {
    name: 'spec62_get_node',
    description:
      'get_node with optional compact mode (strips null/empty values, derived geometry, and defaults) and fields whitelist.',
    mutates: false,
    schema: v.strictObject({
      ...commonDocArgs,
      id: v.string(),
      depth: v.optional(v.number()),
      compact: v.optional(v.boolean()),
      fields: v.optional(v.array(v.string())),
    }),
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
    description:
      'Subtree-scoped analyze_spacing supporting root_id/id and grid/gridSize aliases, with 2-decimal rounding for float32 noise.',
    mutates: false,
    schema: v.strictObject({
      ...commonDocArgs,
      root_id: v.optional(v.string()),
      id: v.optional(v.string()),
      grid: v.optional(v.number()),
      gridSize: v.optional(v.number()),
    }),
  },
  {
    name: 'spec62_check_glyphs',
    description:
      'Check shaped text node entries for missing glyphs using @open-pencil/core missingGlyphOccurrences. Returns matching warnings and missing-glyph lint issues.',
    mutates: false,
    schema: v.strictObject({
      ...commonDocArgs,
      ids: v.optional(v.array(v.string())),
      nodes: v.array(v.any()),
    }),
  },
]

const SPEC62_TOOL_MAP = new Map<string, Spec62ToolDef>(SPEC62_MCP_TOOLS.map((t) => [t.name, t]))

export function isSpec62McpCommand(command: string): boolean {
  return SPEC62_TOOL_MAP.has(command)
}

export function isSpec62MutatingCommand(command: string): boolean {
  return SPEC62_TOOL_MAP.get(command)?.mutates ?? false
}

export async function executeSpec62Command(
  figma: unknown,
  command: string,
  args: Record<string, unknown>,
  options?: { readOnlyPlatform?: boolean; graph?: SceneGraph; pageId?: string },
): Promise<unknown> {
  const api = figma as {
    currentPage: any
    getNodeById: (id: string) => any
    getNodeByIdAsync?: (id: string) => Promise<any>
    loadFontAsync?: (fontName: { family: string; style: string }) => Promise<void>
  }

  switch (command) {
    case 'spec62_batch_update':
      return applyExtendedBatch(
        api as BatchFigmaLike,
        typeof args.operations === 'string' ? args.operations : '[]',
        options,
      )

    case 'spec62_find_nodes':
      return findNodesEnhanced(api, args as FindNodesEnhancedArgs)

    case 'spec62_get_node': {
      const id = String(args.id ?? '')
      const node = api.getNodeByIdAsync ? await api.getNodeByIdAsync(id) : api.getNodeById(id)
      if (!node) return { code: 'NODE_NOT_FOUND', error: `Node not found: ${id}` }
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
        parent: parent && parent.type !== 'DOCUMENT' ? { id: parent.id, name: parent.name, type: parent.type } : null,
      }
      return compactNodeResult(full, {
        compact: args.compact === true,
        fields: Array.isArray(args.fields) ? (args.fields as string[]) : undefined,
      })
    }

    case 'spec62_resize_reflow':
      return resizeNodeWithReflow(api, args as unknown as ResizeReflowArgs)

    case 'spec62_analyze_spacing': {
      if (options?.graph) {
        const rawGrid = args.grid ?? args.gridSize
        const gridSize = typeof rawGrid === 'number' && rawGrid > 0 ? rawGrid : 8
        const pageId =
          (typeof args.page_id === 'string' && args.page_id) ||
          options.pageId ||
          options.graph.getPages()[0]?.id ||
          ''
        const id = typeof args.id === 'string' && args.id.length > 0 ? args.id : undefined
        const rootId = typeof args.root_id === 'string' && args.root_id.length > 0 ? args.root_id : undefined
        return computeSpacingCoverage(options.graph, pageId, gridSize, { id, root_id: rootId })
      }
      return analyzeSpacingScoped(api, args)
    }

    case 'spec62_check_glyphs': {
      const nodes = Array.isArray(args.nodes) ? (args.nodes as ShapedTextNodeInput[]) : []
      const ids = Array.isArray(args.ids) ? (args.ids as string[]) : undefined
      const warnings = checkMissingGlyphs(nodes, ids)
      const lint_issues = lintMissingGlyphIssues(warnings)
      return { warnings, lint_issues }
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
        inputSchema: toolStandardJSONSchema(tool.schema),
      },
      (args) => callDocTool(tool.name, args as Record<string, unknown>),
    )
  }
}
