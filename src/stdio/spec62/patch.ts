// Spec 62 runtime patches for core tools that can be wrapped cleanly plugin-side without
// touching `node_modules/@open-pencil/core` (mirrors `src/font-tool.ts`'s idempotent pattern).
// - `analyze_spacing`: rounds float32 noise (e.g. 3.5999999046325684 -> 3.6) and uses float-safe onGrid.
// - `query_nodes`: adds `limit`, `truncated: true` when capped, selector diagnostic `warnings`, and
//   `code: 'XPATH_SYNTAX_ERROR'` on parse failures.
import type { McpServer } from '@modelcontextprotocol/server'
import { ALL_TOOLS, toolStandardJSONSchema } from '@open-pencil/core/tools'
import * as v from 'valibot'
import { buildUpdateNodeStandardSchema, installSpec64NodeScrollPatches } from '../../editor/prototype/mcp/node-scroll.ts'
import { normalizeSpacingResult, type RawSpacingResult } from './args.ts'
import { enhanceQueryError, enhanceQueryResult } from './query.ts'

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

/**
 * Installs all Spec 62 plugin-side patches on `@open-pencil/core` tool executors.
 * Idempotent: safe to call from the editor bundle, live MCP server, and stdio bridge.
 */
export function installSpec62ToolPatches(): void {
  patchAnalyzeSpacing()
  patchQueryNodes()
  installSpec64NodeScrollPatches()
}

const FIND_NODES_ENHANCED_SCHEMA = v.strictObject({
  document_id: v.optional(v.string()),
  page_id: v.optional(v.string()),
  agent_name: v.optional(v.string()),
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

const GET_NODE_ENHANCED_SCHEMA = v.strictObject({
  document_id: v.optional(v.string()),
  page_id: v.optional(v.string()),
  agent_name: v.optional(v.string()),
  id: v.string(),
  depth: v.optional(v.number()),
  compact: v.optional(v.boolean()),
  fields: v.optional(v.array(v.string())),
})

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

const SPEC62_FIND_KEYS = ['name_match', 'root_id', 'rootFrameId', 'parent_id', 'parentId', 'offset'] as const
const SPEC62_GET_KEYS = ['compact', 'fields'] as const

/**
 * Wraps the `McpServer` during `registerTools` (both live HTTP and stdio) so tool schemas
 * stay in sync across transports:
 * - `find_nodes` / `get_node` advertise Spec 62 parameters without top-level `path`
 * - `get_page_tree` accepts `depth` and `max_depth` aliases plus `page_id`
 * - `switch_page` accepts `page` and/or `page_id`
 * - `list_recent_documents` accepts `document_id`, `path`, `agent_name`
 */
export function wrapSpec62ToolRegistration(
  mcpServer: McpServer,
  sendRPC: (body: Record<string, unknown>) => Promise<unknown>,
): McpServer {
  const originalRegisterTool = mcpServer.registerTool.bind(mcpServer)
  const wrapped = Object.create(mcpServer) as McpServer

  const forwardSpec62 = async (command: string, args: Record<string, unknown>) => {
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
        { ...config, inputSchema: toolStandardJSONSchema(FIND_NODES_ENHANCED_SCHEMA) },
        async (args: Record<string, unknown>, extra: unknown) => {
          if (SPEC62_FIND_KEYS.some((k) => args?.[k] !== undefined)) {
            const { agent_name: _an, ...specArgs } = args
            return forwardSpec62('spec62_find_nodes', specArgs)
          }
          return cb(args, extra)
        },
      )
    }
    if (name === 'get_node') {
      return (originalRegisterTool as Function)(
        name,
        { ...config, inputSchema: toolStandardJSONSchema(GET_NODE_ENHANCED_SCHEMA) },
        async (args: Record<string, unknown>, extra: unknown) => {
          if (SPEC62_GET_KEYS.some((k) => args?.[k] !== undefined)) {
            const { agent_name: _an, ...specArgs } = args
            return forwardSpec62('spec62_get_node', specArgs)
          }
          return cb(args, extra)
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
          return forwardSpec62('switch_page', rpcArgs)
        },
      )
    }
    if (name === 'list_recent_documents') {
      return (originalRegisterTool as Function)(
        name,
        { ...config, inputSchema: toolStandardJSONSchema(LIST_RECENT_DOCUMENTS_SCHEMA) },
        async (args: Record<string, unknown>) => {
          const { agent_name: _an, ...rpcArgs } = args ?? {}
          return forwardSpec62('list_recent_documents', rpcArgs)
        },
      )
    }
    if (name === 'batch_update') {
      const desc = typeof config.description === 'string' ? config.description : ''
      return (originalRegisterTool as Function)(
        name,
        {
          ...config,
          description: `${desc} (For extended props like fills, strokes, stroke_weight, clips_content, effects, font, text, corner_radii use spec62_batch_update.)`.trim(),
        },
        cb,
      )
    }
    return (originalRegisterTool as Function)(name, config, cb)
  }) as McpServer['registerTool']

  return wrapped
}
