// Spec 62 & Spec 68 runtime patches for core tools that can be wrapped cleanly plugin-side
// without touching `node_modules/@open-pencil/core` (mirrors `src/font-tool.ts`).
// - `analyze_spacing`: rounds float32 noise and uses float-safe onGrid.
// - `query_nodes`: adds `limit`, `truncated: true`, selector diagnostic `warnings`, and error code.
// - `update_node`: recomputes text bounds (WIDTH_AND_HEIGHT / HEIGHT) when text, font_size, or
//   font_weight changes on a TEXT node, and returns post-recompute `width` and `height`.
import type { McpServer } from '@modelcontextprotocol/server'
import { graphOf } from '@open-pencil/core/figma-api'
import { ALL_TOOLS, toolStandardJSONSchema } from '@open-pencil/core/tools'
import * as v from 'valibot'
import { buildUpdateNodeStandardSchema, installSpec64NodeScrollPatches } from '../../editor/prototype/mcp/node-scroll.ts'
import { normalizeSpacingResult, type RawSpacingResult } from './args.ts'
import { checkGlyphs, missingGlyphsToLintIssues } from './glyphs.ts'
import { enhanceQueryError, enhanceQueryResult } from './query.ts'
import { safeRecomputeTextBounds } from './text-bounds.ts'
import {
  ANALYZE_SPACING_DESCRIPTION,
  ANALYZE_SPACING_SCHEMA,
  BATCH_UPDATE_DESCRIPTION,
  BATCH_UPDATE_INPUT_SCHEMA,
  FIND_NODES_DESCRIPTION,
  FIND_NODES_SCHEMA,
  GET_NODE_DESCRIPTION,
  GET_NODE_SCHEMA,
} from './tools.ts'

const PATCHED = Symbol.for('openpencil.spec62ToolPatches')
const TEXT_WRITE_TOOLS = new Set(['set_text', 'set_text_properties', 'set_font', 'set_text_range'])

function patchAnalyzeSpacing(): void {
  const tool = ALL_TOOLS.find((entry) => entry.name === 'analyze_spacing')
  if (!tool || (tool as unknown as Record<symbol, unknown>)[PATCHED]) return
  const execute = tool.execute.bind(tool)
  tool.execute = async (figma, args) => {
    const output = await execute(figma, args)
    if (output && typeof output === 'object' && 'gaps' in output && 'paddings' in output) {
      return normalizeSpacingResult(output as RawSpacingResult)
    }
    return output
  }
  ;(tool as unknown as Record<symbol, unknown>)[PATCHED] = true
}

function patchQueryNodes(): void {
  const tool = ALL_TOOLS.find((entry) => entry.name === 'query_nodes')
  if (!tool || (tool as unknown as Record<symbol, unknown>)[PATCHED]) return
  const execute = tool.execute.bind(tool)
  tool.execute = async (figma, args) => {
    const output = await execute(figma, args)
    if (!output || typeof output !== 'object') return output
    if ('error' in output && typeof (output as { error?: unknown }).error === 'string') {
      const selector = typeof args.selector === 'string' ? args.selector : undefined
      return enhanceQueryError(output as { error: string }, selector)
    }
    if ('count' in output && 'nodes' in output) {
      const selector = typeof args.selector === 'string' ? args.selector : ''
      const limit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? args.limit : 1000
      return enhanceQueryResult(
        selector,
        output as { count: number; nodes: Array<{ id: string; name: string; type: string; text?: string }> },
        limit,
      )
    }
    return output
  }
  ;(tool as unknown as Record<symbol, unknown>)[PATCHED] = true
}

function patchLint(): void {
  const tool = ALL_TOOLS.find((entry) => entry.name === 'lint')
  if (!tool || (tool as unknown as Record<symbol, unknown>)[PATCHED]) return
  const execute = tool.execute.bind(tool)
  tool.execute = async (figma, args) => {
    const output = (await execute(figma, args)) as Record<string, unknown>
    if (!output || typeof output !== 'object' || !Array.isArray(output.issues)) return output
    let graph
    try {
      graph = graphOf(figma as never)
    } catch {
      return output
    }
    const scopeIds =
      Array.isArray(args.ids) && args.ids.length > 0
        ? args.ids.map(String)
        : [figma.currentPage.id]
    const glyphResult = await checkGlyphs(graph, scopeIds)
    const glyphIssues = missingGlyphsToLintIssues(glyphResult)
    if (glyphIssues.length === 0) return output
    const prevErrors = typeof output.errors === 'number' ? output.errors : 0
    return {
      ...output,
      errors: prevErrors + glyphIssues.length,
      issues: [...glyphIssues, ...(output.issues as unknown[])],
    }
  }
  ;(tool as unknown as Record<symbol, unknown>)[PATCHED] = true
}

function patchUpdateNode(): void {
  const tool = ALL_TOOLS.find((entry) => entry.name === 'update_node')
  if (!tool || (tool as unknown as Record<symbol, unknown>)[PATCHED]) return
  const execute = tool.execute.bind(tool)
  const loadFonts = tool.loadFonts.bind(tool)

  tool.loadFonts = async (figma, args) => {
    await loadFonts(figma, args)
    if (
      (args.text !== undefined || args.font_size !== undefined || args.font_weight !== undefined) &&
      typeof args.id === 'string'
    ) {
      const node = figma.getNodeById(args.id) as { type?: string; fontName?: { family: string; style: string } | symbol } | null
      if (node?.type === 'TEXT' && node.fontName && typeof node.fontName === 'object' && 'family' in node.fontName) {
        try {
          await figma.loadFontAsync({ family: node.fontName.family, style: node.fontName.style })
        } catch {
          // Best effort here; measurement falls back to core's default font handling if unavailable.
        }
      }
    }
  }

  tool.execute = async (figma, args) => {
    const output = await execute(figma, args)
    if (!output || typeof output !== 'object' || 'error' in output) return output
    const touchedText =
      args.text !== undefined || args.font_size !== undefined || args.font_weight !== undefined
    if (touchedText && typeof args.id === 'string') {
      const bounds = safeRecomputeTextBounds(figma, args.id)
      if (bounds) {
        return {
          ...(output as Record<string, unknown>),
          width: bounds.width,
          height: bounds.height,
        }
      }
    }
    return output
  }

  ;(tool as unknown as Record<symbol, unknown>)[PATCHED] = true
}

/** Core writes text and font without applying measured bounds, notably a zero width for '' (Spec 68 R1). */
function patchTextWrites(): void {
  for (const tool of ALL_TOOLS) {
    if (!TEXT_WRITE_TOOLS.has(tool.name) || (tool as unknown as Record<symbol, unknown>)[PATCHED]) continue
    const execute = tool.execute.bind(tool)
    tool.execute = async (figma, args) => {
      const output = await execute(figma, args)
      if (!output || typeof output !== 'object' || 'error' in output || typeof args.id !== 'string') return output
      const bounds = safeRecomputeTextBounds(figma, args.id)
      return bounds ? { ...(output as Record<string, unknown>), ...bounds } : output
    }
    ;(tool as unknown as Record<symbol, unknown>)[PATCHED] = true
  }
}

/** export_svg and get_jsx replace an existing file only when asked, as export_image does (Spec 69 R2). */
function patchTextOutputOverwrite(): void {
  for (const tool of ALL_TOOLS) {
    if (tool.name !== 'export_svg' && tool.name !== 'get_jsx') continue
    const { entries } = tool.input as v.StrictObjectSchema<v.ObjectEntries, undefined>
    tool.input = v.strictObject({ ...entries, overwrite: v.optional(v.boolean()) }) as typeof tool.input
    tool.inputExposure = { ...tool.inputExposure, overwrite: { ai: false, webmcp: false } }
  }
}

/**
 * Installs all Spec 62 / Spec 68 plugin-side patches on `@open-pencil/core` tool executors.
 * Idempotent: safe to call from the editor bundle, live MCP server, and stdio bridge.
 */
export function installSpec62ToolPatches(): void {
  patchAnalyzeSpacing()
  patchQueryNodes()
  patchLint()
  patchUpdateNode()
  patchTextWrites()
  patchTextOutputOverwrite()
  installSpec64NodeScrollPatches()
}

export const SWITCH_PAGE_SCHEMA = v.strictObject({
  document_id: v.optional(v.string()),
  page_id: v.optional(v.string()),
  agent_name: v.optional(v.string()),
  page: v.optional(v.string()),
})

export const GET_PAGE_TREE_SCHEMA = v.strictObject({
  document_id: v.optional(v.string()),
  page_id: v.optional(v.string()),
  agent_name: v.optional(v.string()),
  depth: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
  max_depth: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
  root_id: v.optional(v.string()),
  node_types: v.optional(v.array(v.string())),
})

export const LIST_RECENT_DOCUMENTS_SCHEMA = v.strictObject({
  document_id: v.optional(v.string()),
  path: v.optional(v.string()),
  agent_name: v.optional(v.string()),
})

export const SAVE_DOCUMENT_SCHEMA = v.strictObject({
  document_id: v.optional(v.string()),
  path: v.optional(v.string()),
  page_id: v.optional(v.string()),
  agent_name: v.optional(v.string()),
})

/**
 * Wraps an `McpServer` during `registerTools` so primary tools (`find_nodes`, `get_node`,
 * `batch_update`, `analyze_spacing`) advertise the exact same shared schema object reference and
 * route to the exact same unified handler as their `spec62_*` aliases, while also preserving
 * Spec 64 `update_node` scroll fields and Spec 65 `get_page_tree`/`switch_page`/`list_recent_documents`.
 */
export function wrapSpec62ToolRegistration(
  mcpServer: McpServer,
  sendRPC: (body: Record<string, unknown>) => Promise<unknown>,
): McpServer {
  const originalRegisterTool = mcpServer.registerTool.bind(mcpServer)
  const wrapped = Object.create(mcpServer) as McpServer

  const forwardUnified = async (command: string, args: Record<string, unknown>) => {
    const res = (await sendRPC({ command, args })) as { ok?: boolean; result?: unknown; error?: string }
    if (res.ok === false) {
      return { content: [{ type: 'text' as const, text: res.error ?? 'Unknown error' }], isError: true }
    }
    return { content: [{ type: 'text' as const, text: JSON.stringify(res.result ?? {}) }] }
  }

  wrapped.registerTool = ((
    name: string,
    config: Record<string, unknown>,
    cb: (args: Record<string, unknown>, extra: unknown) => Promise<unknown>,
  ) => {
    if (name === 'find_nodes') {
      return (originalRegisterTool as Function)(
        name,
        { ...config, description: FIND_NODES_DESCRIPTION, inputSchema: toolStandardJSONSchema(FIND_NODES_SCHEMA) },
        async (args: Record<string, unknown>) => {
          const { agent_name: _an, ...specArgs } = args
          return forwardUnified('spec62_find_nodes', specArgs)
        },
      )
    }
    if (name === 'get_node') {
      return (originalRegisterTool as Function)(
        name,
        { ...config, description: GET_NODE_DESCRIPTION, inputSchema: toolStandardJSONSchema(GET_NODE_SCHEMA) },
        async (args: Record<string, unknown>) => {
          const { agent_name: _an, ...specArgs } = args
          return forwardUnified('spec62_get_node', specArgs)
        },
      )
    }
    if (name === 'update_node') {
      const updateTool = ALL_TOOLS.find((entry) => entry.name === 'update_node')
      if (updateTool) {
        return (originalRegisterTool as Function)(
          name,
          { ...config, inputSchema: buildUpdateNodeStandardSchema(updateTool.input) },
          cb,
        )
      }
    }
    if (name === 'get_page_tree') {
      return (originalRegisterTool as Function)(
        name,
        { ...config, inputSchema: toolStandardJSONSchema(GET_PAGE_TREE_SCHEMA) },
        async (args: Record<string, unknown>, extra: unknown) => {
          if (args?.depth !== undefined && args?.max_depth !== undefined && args.depth !== args.max_depth) {
            return {
              content: [
                {
                  type: 'text' as const,
                  text: `ARGUMENT_CONFLICT: "depth" and "max_depth" disagree: depth=${String(args.depth)}, max_depth=${String(args.max_depth)}`,
                },
              ],
              isError: true,
            }
          }
          const normalized: Record<string, unknown> = { ...args }
          if (normalized.max_depth !== undefined) {
            normalized.depth = normalized.max_depth
            delete normalized.max_depth
          }
          return cb(normalized, extra)
        },
      )
    }
    if (name === 'switch_page') {
      return (originalRegisterTool as Function)(
        name,
        { ...config, inputSchema: toolStandardJSONSchema(SWITCH_PAGE_SCHEMA) },
        async (args: Record<string, unknown>) => {
          const { agent_name: _an, ...rpcArgs } = args ?? {}
          return forwardUnified('switch_page', rpcArgs)
        },
      )
    }
    if (name === 'list_recent_documents') {
      return (originalRegisterTool as Function)(
        name,
        { ...config, inputSchema: toolStandardJSONSchema(LIST_RECENT_DOCUMENTS_SCHEMA) },
        async (args: Record<string, unknown>) => {
          const { agent_name: _an, ...rpcArgs } = args ?? {}
          return forwardUnified('list_recent_documents', rpcArgs)
        },
      )
    }
    if (name === 'batch_update') {
      return (originalRegisterTool as Function)(
        name,
        { ...config, description: BATCH_UPDATE_DESCRIPTION, inputSchema: BATCH_UPDATE_INPUT_SCHEMA },
        async (args: Record<string, unknown>) => {
          const { agent_name: _an, ...specArgs } = args
          return forwardUnified('spec62_batch_update', specArgs)
        },
      )
    }
    if (name === 'analyze_spacing') {
      return (originalRegisterTool as Function)(
        name,
        { ...config, description: ANALYZE_SPACING_DESCRIPTION, inputSchema: toolStandardJSONSchema(ANALYZE_SPACING_SCHEMA) },
        async (args: Record<string, unknown>) => {
          const { agent_name: _an, ...specArgs } = args
          return forwardUnified('spec62_analyze_spacing', specArgs)
        },
      )
    }
    return (originalRegisterTool as Function)(name, config, cb)
  }) as McpServer['registerTool']

  return wrapped
}
