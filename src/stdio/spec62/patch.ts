// Spec 62 & Spec 68 runtime patches for core tools that can be wrapped cleanly plugin-side
// without touching `node_modules/@open-pencil/core` (mirrors `src/font-tool.ts`).
// - `analyze_spacing`: rounds float32 noise and uses float-safe onGrid.
// - `query_nodes`: adds `limit`, `truncated: true`, selector diagnostic `warnings`, and error code.
// - `update_node`: recomputes text bounds (WIDTH_AND_HEIGHT / HEIGHT) when text, font_size, or
//   font_weight changes on a TEXT node, and returns post-recompute `width` and `height`.
import type { McpServer } from '@modelcontextprotocol/server'
import { ALL_TOOLS, toolStandardJSONSchema } from '@open-pencil/core/tools'
import { normalizeSpacingResult, type RawSpacingResult } from './args.ts'
import { enhanceQueryError, enhanceQueryResult } from './query.ts'
import { safeRecomputeTextBounds } from './text-bounds.ts'
import {
  ANALYZE_SPACING_DESCRIPTION,
  ANALYZE_SPACING_SCHEMA,
  BATCH_UPDATE_DESCRIPTION,
  BATCH_UPDATE_SCHEMA,
  FIND_NODES_DESCRIPTION,
  FIND_NODES_SCHEMA,
  GET_NODE_DESCRIPTION,
  GET_NODE_SCHEMA,
} from './tools.ts'

const PATCHED = Symbol.for('openpencil.spec62ToolPatches')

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

/**
 * Installs all Spec 62 / Spec 68 plugin-side patches on `@open-pencil/core` tool executors.
 * Idempotent: safe to call from the editor bundle, live MCP server, and stdio bridge.
 */
export function installSpec62ToolPatches(): void {
  patchAnalyzeSpacing()
  patchQueryNodes()
  patchUpdateNode()
}

/**
 * Wraps an `McpServer` during `registerTools` so primary tools (`find_nodes`, `get_node`,
 * `batch_update`, `analyze_spacing`) advertise the exact same shared schema object reference and
 * route to the exact same unified handler as their `spec62_*` aliases.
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
    if (name === 'batch_update') {
      return (originalRegisterTool as Function)(
        name,
        { ...config, description: BATCH_UPDATE_DESCRIPTION, inputSchema: toolStandardJSONSchema(BATCH_UPDATE_SCHEMA) },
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
