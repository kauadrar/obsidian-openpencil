// P0-B: batch_bind_variables, bind_variables_by_value, and tokenize_selection.
// All-or-nothing validation before any write; single-pass value-to-variable index for O(N) scanning.
import type { FigmaAPI } from '@open-pencil/core/figma-api'
import { OpenPencilAPI } from '@open-pencil/core/openpencil-api'
import {
  isHiddenFromPublishing,
  type Effect,
  type SceneGraph,
  type SceneNode,
  type Variable,
  type VariableType,
} from '@open-pencil/scene-graph'
import { colorToHex8 } from '@open-pencil/scene-graph/color'
import type { Color } from '@open-pencil/scene-graph/primitives'
import {
  isNodeLocked,
  isTokenError,
  resolveCollection,
  tokenError,
  type TokenErrorCode,
} from './errors.ts'

export const MAX_BATCH_BIND_OPERATIONS = 10_000
const MAX_REJECTIONS_LISTED = 200
const MAX_SAMPLE_NODE_IDS = 50

const SHADOWS = new Set<Effect['type']>(['DROP_SHADOW', 'INNER_SHADOW'])

export const DEFAULT_FLOAT_BIND_FIELDS = [
  'itemSpacing',
  'counterAxisSpacing',
  'paddingLeft',
  'paddingRight',
  'paddingTop',
  'paddingBottom',
  'cornerRadius',
  'topLeftRadius',
  'topRightRadius',
  'bottomLeftRadius',
  'bottomRightRadius',
  'strokeWeight',
] as const

const COLOR_FIELD_RE = /^(fills|strokes|effects)\/\d+\/color$/
const EFFECT_FLOAT_FIELD_RE = /^effects\/\d+\/(radius|spread|offsetX|offsetY)$/
const FLOAT_FIELDS = new Set<string>([
  'opacity',
  'width',
  'height',
  'x',
  'y',
  'rotation',
  'cornerRadius',
  'topLeftRadius',
  'topRightRadius',
  'bottomLeftRadius',
  'bottomRightRadius',
  'fontSize',
  'letterSpacing',
  'lineHeight',
  'itemSpacing',
  'counterAxisSpacing',
  'paddingLeft',
  'paddingRight',
  'paddingTop',
  'paddingBottom',
  'strokeWeight',
  'borderTopWeight',
  'borderBottomWeight',
  'borderLeftWeight',
  'borderRightWeight',
  'minWidth',
  'maxWidth',
  'minHeight',
  'maxHeight',
  'gridRowGap',
  'gridColumnGap',
])

export function allowedVariableTypesForField(field: string): VariableType[] | null {
  if (COLOR_FIELD_RE.test(field)) return ['COLOR']
  if (FLOAT_FIELDS.has(field) || EFFECT_FLOAT_FIELD_RE.test(field)) return ['FLOAT']
  if (field === 'fontFamily') return ['STRING']
  if (field === 'text') return ['STRING', 'FLOAT']
  if (field === 'visible') return ['BOOLEAN', 'STRING']
  return null
}

interface FieldStats {
  bind: number
  unbind: number
  unchanged: number
  rejected: number
}

interface RejectionEntry {
  index: number
  node_id: string
  field: string
  code: TokenErrorCode
  message: string
}

interface PlannedOp {
  nodeId: string
  field: string
  variableId: string | null
  kind: 'bind' | 'unbind'
}

function getFieldStats(byField: Record<string, FieldStats>, field: string): FieldStats {
  let stats = byField[field]
  if (!stats) {
    stats = { bind: 0, unbind: 0, unchanged: 0, rejected: 0 }
    byField[field] = stats
  }
  return stats
}

function colorKey(color: Color): string {
  return colorToHex8(color).toLowerCase()
}

function isFormulaValue(raw: unknown): boolean {
  return raw !== null && typeof raw === 'object' && 'expression' in raw
}

function isAliasValue(raw: unknown): raw is { aliasId: string } {
  return raw !== null && typeof raw === 'object' && 'aliasId' in raw
}

/** Check whether a variable's default-mode value depends on a formula (directly or via alias chain). */
function variableIsFormula(graph: SceneGraph, variable: Variable, visited = new Set<string>()): boolean {
  if (visited.has(variable.id)) return false
  visited.add(variable.id)
  const col = graph.variableCollections.get(variable.collectionId)
  if (!col) return false
  const raw = variable.valuesByMode[col.defaultModeId]
  if (isFormulaValue(raw)) return true
  if (isAliasValue(raw)) {
    const target = graph.variables.get(raw.aliasId)
    if (!target || target.deleted) return false
    return variableIsFormula(graph, target, visited)
  }
  return false
}

export function execBatchBindVariables(
  graph: SceneGraph,
  figma: FigmaAPI,
  args: Record<string, unknown>,
) {
  const ops = args.operations
  if (!Array.isArray(ops)) {
    return tokenError('INVALID_VALUE', 'operations must be an array')
  }
  if (ops.length > MAX_BATCH_BIND_OPERATIONS) {
    return {
      error: `Too many operations (${ops.length}); maximum is ${MAX_BATCH_BIND_OPERATIONS} per call`,
      code: 'LIMIT_EXCEEDED' as const,
      max_operations: MAX_BATCH_BIND_OPERATIONS,
      next_index: MAX_BATCH_BIND_OPERATIONS,
      applied: false,
    }
  }

  const dryRun = args.dry_run === true
  const byField: Record<string, FieldStats> = {}
  const rejections: RejectionEntry[] = []
  let totalRejected = 0
  let wouldBind = 0
  let wouldUnbind = 0
  let unchanged = 0
  const planned: PlannedOp[] = []
  const sampleIds: string[] = []
  const sampleSet = new Set<string>()

  const pushRejection = (index: number, nodeId: string, field: string, code: TokenErrorCode, message: string) => {
    totalRejected++
    getFieldStats(byField, field).rejected++
    if (rejections.length < MAX_REJECTIONS_LISTED) {
      rejections.push({ index, node_id: nodeId, field, code, message })
    }
  }

  // Pass 1: validate every single operation before writing anything.
  for (let i = 0; i < ops.length; i++) {
    const entry = ops[i] as { node_id?: unknown; field?: unknown; variable_id?: unknown } | null
    const nodeId = typeof entry?.node_id === 'string' ? entry.node_id : ''
    const field = typeof entry?.field === 'string' ? entry.field : ''
    const variableId = entry?.variable_id === null ? null : typeof entry?.variable_id === 'string' ? entry.variable_id : undefined

    if (!nodeId || !field || variableId === undefined) {
      pushRejection(i, nodeId, field, 'INVALID_VALUE', 'Each operation requires node_id, field, and variable_id (string or null)')
      continue
    }

    const node = graph.getNode(nodeId)
    if (!node) {
      pushRejection(i, nodeId, field, 'NOT_FOUND', `Node "${nodeId}" not found`)
      continue
    }
    if (isNodeLocked(node)) {
      pushRejection(i, nodeId, field, 'READ_ONLY', `Node "${nodeId}" is locked`)
      continue
    }

    const allowedTypes = allowedVariableTypesForField(field)
    if (!allowedTypes) {
      pushRejection(i, nodeId, field, 'INVALID_VALUE', `Unsupported bind field "${field}"`)
      continue
    }

    const currentBinding = node.boundVariables[field]
    if (variableId === null) {
      if (!currentBinding) {
        unchanged++
        getFieldStats(byField, field).unchanged++
      } else {
        wouldUnbind++
        getFieldStats(byField, field).unbind++
        planned.push({ nodeId, field, variableId: null, kind: 'unbind' })
        if (!sampleSet.has(nodeId) && sampleIds.length < MAX_SAMPLE_NODE_IDS) {
          sampleSet.add(nodeId)
          sampleIds.push(nodeId)
        }
      }
      continue
    }

    const variable = graph.variables.get(variableId)
    if (!variable || variable.deleted) {
      pushRejection(i, nodeId, field, 'NOT_FOUND', `Variable "${variableId}" not found`)
      continue
    }
    if (!allowedTypes.includes(variable.type as VariableType)) {
      pushRejection(
        i,
        nodeId,
        field,
        'TYPE_MISMATCH',
        `Variable "${variable.name}" has type ${variable.type}, expected ${allowedTypes.join(' or ')} for "${field}"`,
      )
      continue
    }

    if (currentBinding === variableId) {
      unchanged++
      getFieldStats(byField, field).unchanged++
      continue
    }

    wouldBind++
    getFieldStats(byField, field).bind++
    planned.push({ nodeId, field, variableId, kind: 'bind' })
    if (!sampleSet.has(nodeId) && sampleIds.length < MAX_SAMPLE_NODE_IDS) {
      sampleSet.add(nodeId)
      sampleIds.push(nodeId)
    }
  }

  // All-or-nothing: reject the entire batch if any operation failed validation.
  if (totalRejected > 0) {
    return {
      error: `Batch rejected: ${totalRejected} of ${ops.length} operations failed validation; nothing was written`,
      code: 'BATCH_REJECTED' as const,
      total: ops.length,
      would_bind: wouldBind,
      would_unbind: wouldUnbind,
      unchanged,
      rejected: totalRejected,
      by_field: byField,
      rejections,
      sample_node_ids: sampleIds,
      applied: false,
    }
  }

  if (dryRun) {
    return {
      total: ops.length,
      would_bind: wouldBind,
      would_unbind: wouldUnbind,
      unchanged,
      rejected: 0,
      by_field: byField,
      rejections: [],
      sample_node_ids: sampleIds,
      applied: false,
    }
  }

  // Pass 2: apply all validated operations.
  const api = new OpenPencilAPI(figma)
  for (const op of planned) {
    if (op.kind === 'unbind') {
      api.unbindVariable(op.nodeId, op.field)
    } else if (op.variableId) {
      const apiVar = figma.variables.getVariableById(op.variableId)
      if (!apiVar) {
        throw new Error(`Variable "${op.variableId}" disappeared during batch_bind_variables`)
      }
      api.bindVariable(op.nodeId, op.field, apiVar)
    }
  }

  return {
    total: ops.length,
    would_bind: wouldBind,
    would_unbind: wouldUnbind,
    unchanged,
    rejected: 0,
    by_field: byField,
    rejections: [],
    sample_node_ids: sampleIds,
    applied: true,
  }
}

function collectScopedNodes(
  graph: SceneGraph,
  pageId: string,
  scopeIds: string[] | undefined,
): { nodes: SceneNode[]; missingIds: string[] } {
  const roots: SceneNode[] = []
  const missingIds: string[] = []
  if (scopeIds && scopeIds.length > 0) {
    for (const id of scopeIds) {
      const node = graph.getNode(id)
      if (!node) missingIds.push(id)
      else roots.push(node)
    }
  } else {
    const page = graph.getNode(pageId)
    if (page) {
      for (const childId of page.childIds) {
        const child = graph.getNode(childId)
        if (child) roots.push(child)
      }
    }
  }

  const visited = new Set<string>()
  const nodes: SceneNode[] = []
  const stack = [...roots].reverse()
  while (stack.length > 0) {
    const node = stack.pop()!
    if (visited.has(node.id)) continue
    visited.add(node.id)
    nodes.push(node)
    for (let i = node.childIds.length - 1; i >= 0; i--) {
      const child = graph.getNode(node.childIds[i])
      if (child) stack.push(child)
    }
  }
  return { nodes, missingIds }
}

export function execBindVariablesByValue(
  graph: SceneGraph,
  figma: FigmaAPI,
  pageId: string,
  args: Record<string, unknown>,
  overrideScopeIds?: string[],
) {
  const scope = args.scope as { ids?: string[] } | undefined
  const scopeIds = overrideScopeIds ?? (Array.isArray(scope?.ids) ? scope.ids.map(String) : undefined)

  // Restrict to one collection if specified.
  let collectionId: string | undefined
  if (args.collection !== undefined && args.collection !== null) {
    const col = resolveCollection(graph, String(args.collection))
    if (isTokenError(col)) return col
    collectionId = col.id
  }

  const rawTypes = Array.isArray(args.types) ? args.types.map(String) : ['COLOR', 'FLOAT']
  const includeColor = rawTypes.includes('COLOR')
  const includeFloat = rawTypes.includes('FLOAT')
  const fieldFilter = Array.isArray(args.fields) ? new Set(args.fields.map(String)) : null
  // Deliberately defaults to true for safety (Spec 60).
  const dryRun = args.dry_run !== false

  const { nodes, missingIds } = collectScopedNodes(graph, pageId, scopeIds)
  if (scopeIds && scopeIds.length > 0 && missingIds.length === scopeIds.length) {
    return tokenError('NOT_FOUND', `None of the requested scope.ids were found: ${missingIds.join(', ')}`)
  }

  // Build value -> candidate variable IDs index ONCE (linear scan).
  const colorIndex = new Map<string, string[]>()
  const floatIndex = new Map<number, string[]>()
  for (const variable of graph.getLiveVariables()) {
    if (collectionId && variable.collectionId !== collectionId) continue
    if (!collectionId && isHiddenFromPublishing(variable)) continue
    if (variableIsFormula(graph, variable)) continue

    const col = graph.variableCollections.get(variable.collectionId)
    if (!col) continue
    const resolved = graph.resolveVariable(variable.id, col.defaultModeId)
    if (resolved === undefined || resolved === null) continue

    if (includeColor && variable.type === 'COLOR' && typeof resolved === 'object' && 'r' in resolved) {
      const key = colorKey(resolved as Color)
      const list = colorIndex.get(key)
      if (list) list.push(variable.id)
      else colorIndex.set(key, [variable.id])
    } else if (includeFloat && variable.type === 'FLOAT' && typeof resolved === 'number' && Number.isFinite(resolved)) {
      const list = floatIndex.get(resolved)
      if (list) list.push(variable.id)
      else floatIndex.set(resolved, [variable.id])
    }
  }

  const byField: Record<string, FieldStats> = {}
  const rejections: RejectionEntry[] = []
  let totalRejected = 0
  for (let i = 0; i < missingIds.length; i++) {
    totalRejected++
    if (rejections.length < MAX_REJECTIONS_LISTED) {
      rejections.push({
        index: i,
        node_id: missingIds[i],
        field: '',
        code: 'NOT_FOUND',
        message: `Scope node "${missingIds[i]}" not found`,
      })
    }
  }

  const ambiguous: { node_id: string; field: string; value: string | number; candidate_variable_ids: string[] }[] = []
  const matchedCounts = new Map<string, { value: string | number; variable_id: string; count: number }>()
  const planned: PlannedOp[] = []
  const sampleIds: string[] = []
  const sampleSet = new Set<string>()
  let unchanged = 0
  let totalChecked = 0

  const recordMatch = (nodeId: string, field: string, value: string | number, candidates: string[] | undefined) => {
    if (!candidates || candidates.length === 0) return
    if (candidates.length > 1) {
      ambiguous.push({ node_id: nodeId, field, value, candidate_variable_ids: candidates })
      return
    }
    const variableId = candidates[0]
    getFieldStats(byField, field).bind++
    planned.push({ nodeId, field, variableId, kind: 'bind' })
    const key = `${variableId}:${String(value)}`
    const prev = matchedCounts.get(key)
    if (prev) prev.count++
    else matchedCounts.set(key, { value, variable_id: variableId, count: 1 })
    if (!sampleSet.has(nodeId) && sampleIds.length < MAX_SAMPLE_NODE_IDS) {
      sampleSet.add(nodeId)
      sampleIds.push(nodeId)
    }
  }

  const allowedFloatFields = fieldFilter
    ? [...fieldFilter].filter((f) => FLOAT_FIELDS.has(f) || EFFECT_FLOAT_FIELD_RE.test(f))
    : [...DEFAULT_FLOAT_BIND_FIELDS]

  for (const node of nodes) {
    if (isNodeLocked(node)) continue

    if (includeColor) {
      node.fills.forEach((fill, i) => {
        if (fill.type !== 'SOLID' || !fill.visible) return
        const field = `fills/${i}/color`
        if (fieldFilter && !fieldFilter.has(field)) return
        totalChecked++
        if (node.boundVariables[field]) {
          unchanged++
          getFieldStats(byField, field).unchanged++
          return
        }
        const key = colorKey(fill.color)
        recordMatch(node.id, field, key, colorIndex.get(key))
      })

      node.strokes.forEach((stroke, i) => {
        if (!stroke.visible) return
        const field = `strokes/${i}/color`
        if (fieldFilter && !fieldFilter.has(field)) return
        totalChecked++
        if (node.boundVariables[field]) {
          unchanged++
          getFieldStats(byField, field).unchanged++
          return
        }
        const key = colorKey(stroke.color)
        recordMatch(node.id, field, key, colorIndex.get(key))
      })

      node.effects.forEach((effect, i) => {
        if (!effect.visible || !SHADOWS.has(effect.type)) return
        const field = `effects/${i}/color`
        if (fieldFilter && !fieldFilter.has(field)) return
        totalChecked++
        if (node.boundVariables[field]) {
          unchanged++
          getFieldStats(byField, field).unchanged++
          return
        }
        const key = colorKey(effect.color)
        recordMatch(node.id, field, key, colorIndex.get(key))
      })
    }

    if (includeFloat) {
      for (const field of allowedFloatFields) {
        if (
          (field === 'itemSpacing' ||
            field === 'counterAxisSpacing' ||
            field === 'paddingLeft' ||
            field === 'paddingRight' ||
            field === 'paddingTop' ||
            field === 'paddingBottom') &&
          node.layoutMode === 'NONE'
        ) {
          continue
        }
        const val = (node as unknown as Record<string, unknown>)[field]
        if (typeof val !== 'number' || !Number.isFinite(val)) continue
        totalChecked++
        if (node.boundVariables[field]) {
          unchanged++
          getFieldStats(byField, field).unchanged++
          continue
        }
        recordMatch(node.id, field, val, floatIndex.get(val))
      }
    }
  }

  if (planned.length > MAX_BATCH_BIND_OPERATIONS) {
    return {
      error: `Matched ${planned.length} operations; maximum is ${MAX_BATCH_BIND_OPERATIONS} per call`,
      code: 'LIMIT_EXCEEDED' as const,
      max_operations: MAX_BATCH_BIND_OPERATIONS,
      next_index: MAX_BATCH_BIND_OPERATIONS,
      applied: false,
    }
  }

  if (!dryRun) {
    const api = new OpenPencilAPI(figma)
    for (const op of planned) {
      if (!op.variableId) continue
      const apiVar = figma.variables.getVariableById(op.variableId)
      if (!apiVar) continue
      api.bindVariable(op.nodeId, op.field, apiVar)
    }
  }

  return {
    total: totalChecked,
    would_bind: planned.length,
    would_unbind: 0,
    unchanged,
    rejected: totalRejected,
    by_field: byField,
    rejections,
    ambiguous,
    matched_values: [...matchedCounts.values()],
    sample_node_ids: sampleIds,
    applied: !dryRun,
  }
}
