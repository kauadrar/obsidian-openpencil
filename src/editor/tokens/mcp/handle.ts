// Command dispatcher for Spec 60 token, variable, coverage, style, and import MCP tools.
// No Vue imports so unit and integration tests run directly in Node.
import type { FigmaAPI } from '@open-pencil/core/figma-api'
import { ALL_TOOLS, type ToolDef } from '@open-pencil/core/tools'
import type { SceneGraph } from '@open-pencil/scene-graph'
import { execBatchBindVariables, execBindVariable, execBindVariablesByValue } from './bind.ts'
import { computeColorsCoverage, execListCollections } from './coverage.ts'
import { analyzeSpacingScoped } from '../../../stdio/spec62/args.ts'
import { isMobileReadOnly, readOnlyRefusal, tokenError } from './errors.ts'
import {
  execCreateCollection,
  execCreateMode,
  execCreateVariable,
  execDeleteMode,
  execRenameCollection,
  execRenameMode,
  execRenameVariable,
  execSetDefaultMode,
  execSetVariable,
} from './modes.ts'
import {
  execApplyStyle,
  execCreateStyle,
  execDeleteStyle,
  execListStyles,
  execRenameStyle,
} from './styles.ts'
import { TOKENS_MCP_TOOLS } from './tools.ts'
import { execGetVariable, execListVariables } from './variables.ts'

export interface TokensMcpContext {
  readOnly?: boolean
  mobile?: boolean
  selectedIds?: string[]
  pageId?: string
  headless?: boolean
}

const TOOLS_BY_NAME = new Map(TOKENS_MCP_TOOLS.map((t) => [t.name, t]))
const CORE_BY_NAME = new Map<string, ToolDef>(ALL_TOOLS.map((t) => [t.name, t]))

export function isTokensMcpCommand(command: string): boolean {
  return TOOLS_BY_NAME.has(command)
}

export function isTokensMutatingCommand(command: string): boolean {
  return TOOLS_BY_NAME.get(command)?.mutates ?? false
}

/** True when a mutating tool left the document as it was, so there is nothing to save. */
export function isTokensNoOp(command: string, output: unknown): boolean {
  return command === 'apply_style' && (output as { applied?: unknown } | null)?.applied === false
}

/** True when this call is a dry run and must leave no undo step, sceneVersion bump, or dirty flag. */
export function isTokensDryRun(command: string, args: Record<string, unknown>): boolean {
  if (command === 'bind_variables_by_value' || command === 'tokenize_selection') {
    return args.dry_run !== false
  }
  if (command === 'batch_bind_variables' || command === 'delete_mode' || command === 'delete_style' || command === 'import_design_tokens') {
    return args.dry_run === true
  }
  return false
}

function normalizeImportFiles(rawFiles: unknown): { files: { path: string; text: string }[] } | { error: string; code: 'INVALID_VALUE' } {
  if (!Array.isArray(rawFiles) || rawFiles.length === 0) {
    return { error: 'files must be a non-empty array', code: 'INVALID_VALUE' }
  }
  const files: { path: string; text: string }[] = []
  for (let i = 0; i < rawFiles.length; i++) {
    const entry = rawFiles[i] as { path?: unknown; text?: unknown; json?: unknown } | null
    const hasText = entry?.text !== undefined
    const hasJson = entry?.json !== undefined
    if (hasText === hasJson) {
      return {
        error: `files[${i}] must specify exactly one of "text" or "json"`,
        code: 'INVALID_VALUE',
      }
    }
    const path =
      typeof entry?.path === 'string' && entry.path.trim().length > 0
        ? entry.path
        : rawFiles.length === 1
          ? 'tokens.json'
          : ''
    if (!path) {
      return {
        error: `files[${i}].path is required when importing multiple files`,
        code: 'INVALID_VALUE',
      }
    }
    const text = hasText ? String(entry?.text) : JSON.stringify(entry?.json)
    files.push({ path, text })
  }
  return { files }
}

export async function executeTokensTool(
  graph: SceneGraph,
  figma: FigmaAPI,
  command: string,
  args: Record<string, unknown>,
  ctx?: TokensMcpContext,
): Promise<unknown> {
  const def = TOOLS_BY_NAME.get(command)
  if (!def) return tokenError('NOT_FOUND', `Unknown token MCP tool: ${command}`)

  if (command === 'tokenize_selection' && ctx?.headless) {
    return tokenError('NOT_LIVE', 'tokenize_selection requires Obsidian to be running with the design open')
  }

  if (def.mutates && !isTokensDryRun(command, args) && isMobileReadOnly(ctx)) {
    return readOnlyRefusal()
  }

  const pageId =
    (typeof args.page_id === 'string' && args.page_id) ||
    ctx?.pageId ||
    figma.currentPageId ||
    graph.getPages()[0]?.id ||
    ''

  switch (command) {
    // ── P0-A: Mode & naming CRUD ────────────────────────────────────────────
    case 'create_mode':
      return execCreateMode(graph, args)
    case 'rename_mode':
      return execRenameMode(graph, args)
    case 'delete_mode':
      return execDeleteMode(graph, args)
    case 'set_default_mode':
      return execSetDefaultMode(graph, args)
    case 'rename_variable':
      return execRenameVariable(graph, args)
    case 'rename_collection':
      return execRenameCollection(graph, args)

    // ── P0-A / P1-A: Enhanced core variable/collection tools ────────────────
    case 'create_collection':
      return execCreateCollection(graph, figma, args)
    case 'create_variable':
      return execCreateVariable(graph, figma, args)
    case 'set_variable': {
      const coreSet = CORE_BY_NAME.get('set_variable')
      return execSetVariable(graph, figma, args, (f, a) => coreSet?.execute(f, a))
    }
    case 'get_variable':
      return execGetVariable(graph, args)
    case 'list_variables':
      return execListVariables(graph, args)
    case 'bind_variable':
      return execBindVariable(graph, figma, args)

    // ── P0-B: Batch binding & auto-tokenization ─────────────────────────────
    case 'batch_bind_variables':
      return execBatchBindVariables(graph, figma, args)
    case 'bind_variables_by_value':
      return execBindVariablesByValue(graph, figma, pageId, args)
    case 'tokenize_selection': {
      const selectedIds = ctx?.selectedIds ?? []
      if (selectedIds.length === 0) {
        return {
          total: 0,
          selection_count: 0,
          skipped: [],
          would_bind: 0,
          would_unbind: 0,
          unchanged: 0,
          rejected: 0,
          by_field: {},
          rejections: [],
          ambiguous: [],
          matched_values: [],
          sample_node_ids: [],
          applied: false,
        }
      }
      const res = execBindVariablesByValue(graph, figma, pageId, args, selectedIds)
      if ('error' in res) return res
      const matchedSet = new Set(res.sample_node_ids ?? [])
      const skipped: { node_id: string; reason: string }[] = []
      for (const nodeId of selectedIds) {
        const node = graph.getNode(nodeId)
        if (!node) {
          skipped.push({ node_id: nodeId, reason: 'Node not found' })
        } else if (node.locked) {
          skipped.push({ node_id: nodeId, reason: 'Node is locked' })
        } else if (!matchedSet.has(nodeId)) {
          skipped.push({ node_id: nodeId, reason: 'No matching tokenizable values' })
        }
      }
      return {
        ...res,
        total: matchedSet.size,
        selection_count: selectedIds.length,
        skipped,
      }
    }

    // ── P1-B: Binding coverage ──────────────────────────────────────────────
    case 'list_collections':
      return execListCollections(graph)
    case 'analyze_spacing': {
      return analyzeSpacingScoped(figma, {
        ...args,
        page_id: typeof args.page_id === 'string' ? args.page_id : pageId,
      })
    }
    case 'analyze_colors':
      return computeColorsCoverage(graph, pageId, {
        limit: typeof args.limit === 'number' ? args.limit : undefined,
        show_similar: args.show_similar === true,
        threshold: typeof args.threshold === 'number' ? args.threshold : undefined,
      })

    // ── P1-C: Style CRUD ────────────────────────────────────────────────────
    case 'list_styles':
      return execListStyles(figma, args)
    case 'create_style':
      return execCreateStyle(graph, figma, args)
    case 'rename_style':
      return execRenameStyle(figma, args)
    case 'delete_style':
      return execDeleteStyle(graph, figma, args)
    case 'apply_style':
      return execApplyStyle(graph, figma, args)

    // ── P2-A: Import ergonomics ─────────────────────────────────────────────
    case 'import_design_tokens': {
      const normalized = normalizeImportFiles(args.files)
      if ('error' in normalized) return normalized
      const addMissing = args.add_missing !== false
      const styles = args.styles !== false
      const dryRun = args.dry_run === true

      if (dryRun) {
        // Run import on an isolated snapshot so the live graph is never mutated.
        const coreImport = CORE_BY_NAME.get('import_design_tokens')
        if (!coreImport) return tokenError('NOT_FOUND', 'import_design_tokens core tool not found')
        const { SceneGraph } = await import('@open-pencil/scene-graph')
        const { FigmaAPI: FigmaAPICtor } = await import('@open-pencil/core/figma-api')
        const clone = new SceneGraph()
        const beforePages = graph.getPages()
        if (beforePages[0]) {
          clone.addPage(beforePages[0].name)
        }
        // Copy live collections and variables for accurate plan counts without touching the real graph.
        for (const col of graph.getLiveCollections()) {
          clone.variableCollections.set(col.id, structuredClone(col))
        }
        for (const variable of graph.getLiveVariables()) {
          clone.variables.set(variable.id, structuredClone(variable))
        }
        const cloneFigma = new FigmaAPICtor(clone)
        const planned = (await coreImport.execute(cloneFigma, {
          files: normalized.files,
          add_missing: addMissing,
          styles,
        })) as Record<string, unknown>
        return { ...planned, applied: false }
      }

      const coreImport = CORE_BY_NAME.get('import_design_tokens')
      if (!coreImport) return tokenError('NOT_FOUND', 'import_design_tokens core tool not found')
      const result = (await coreImport.execute(figma, {
        files: normalized.files,
        add_missing: addMissing,
        styles,
      })) as Record<string, unknown>
      return { ...result, applied: true }
    }

    default:
      return tokenError('NOT_FOUND', `Unhandled token MCP tool: ${command}`)
  }
}
