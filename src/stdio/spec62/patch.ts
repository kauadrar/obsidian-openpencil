// Spec 62 runtime patches for core tools that can be wrapped cleanly plugin-side without
// touching `node_modules/@open-pencil/core` (mirrors `src/font-tool.ts`'s idempotent pattern).
// - `analyze_spacing`: rounds float32 noise (e.g. 3.5999999046325684 -> 3.6) and uses float-safe onGrid.
// - `query_nodes`: adds `limit`, `truncated: true` when capped, selector diagnostic `warnings`, and
//   `code: 'XPATH_SYNTAX_ERROR'` on parse failures.
import { ALL_TOOLS } from '@open-pencil/core/tools'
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
      return enhanceQueryError(output as { error: string })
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
}
